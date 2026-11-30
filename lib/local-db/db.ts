// 로컬 개발용 SQLite DB (Node 내장 node:sqlite).
// NEXT_PUBLIC_LOCAL_DB=1 일 때 Supabase 대신 이 DB와 .local-data/storage 를 쓴다.
// node:sqlite 는 로컬 모드에서 DB를 열 때만 불러온다(배포 환경 Node 버전에 영향이 없도록).
import type { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const LOCAL_DATA_DIR = path.join(/*turbopackIgnore: true*/ process.cwd(), ".local-data");
export const LOCAL_STORAGE_DIR = path.join(LOCAL_DATA_DIR, "storage");
const DB_FILE = path.join(LOCAL_DATA_DIR, "replay.db");

// 처음 DB를 만들 때 넣어 두는 기본 계정.
const SEED_USERS = [{ email: "4040y", password: "1234" }];

export function isLocalDb(): boolean {
  return process.env.NEXT_PUBLIC_LOCAL_DB === "1";
}

const globalForDb = globalThis as unknown as { __localDb?: DatabaseSync };

export function getDb(): DatabaseSync {
  if (globalForDb.__localDb) return globalForDb.__localDb;
  fs.mkdirSync(LOCAL_STORAGE_DIR, { recursive: true });
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new sqlite.DatabaseSync(DB_FILE);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      memory_inputs TEXT NOT NULL DEFAULT '',
      memory_generated TEXT NOT NULL DEFAULT '',
      image_draft TEXT,
      image_target_count INTEGER,
      image_scenes TEXT,
      image_style TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS folders_user_id_idx ON folders(user_id);
  `);

  for (const u of SEED_USERS) {
    const exists = db.prepare("SELECT 1 FROM users WHERE email = ?").get(u.email);
    if (!exists) {
      db.prepare(
        "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
      ).run(randomUUID(), u.email, hashPassword(u.password), new Date().toISOString());
    }
  }

  globalForDb.__localDb = db;
  return db;
}

// 테이블별 기본값과 JSON 컬럼 정보 (supabase/postgres 동작 흉내).
export const TABLES: Record<
  string,
  { jsonColumns: string[]; defaults: () => Record<string, unknown> }
> = {
  folders: {
    jsonColumns: ["image_scenes"],
    defaults: () => {
      const now = new Date().toISOString();
      return { id: randomUUID(), created_at: now, updated_at: now };
    },
  },
};

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(expected, actual);
}
