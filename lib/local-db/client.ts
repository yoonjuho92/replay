// Supabase 클라이언트 중 이 앱이 쓰는 부분(auth / from() 쿼리 / storage)만
// 같은 모양으로 흉내 낸 로컬 구현. 호출부 코드를 그대로 두기 위함이다.
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SQLInputValue } from "node:sqlite";
import {
  LOCAL_STORAGE_DIR,
  TABLES,
  getDb,
  hashPassword,
  verifyPassword,
} from "./db";

export const LOCAL_SESSION_COOKIE = "local-session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30일

export type CookieAdapter = {
  get(name: string): string | undefined;
  set(
    name: string,
    value: string,
    options: { httpOnly?: boolean; sameSite?: "lax"; path?: string; maxAge?: number },
  ): void;
};

type LocalError = { message: string; code?: string };
type Result<T> = { data: T; error: LocalError | null };

type UserRow = { id: string; email: string; created_at: string };

function toUser(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    created_at: row.created_at,
    aud: "authenticated",
    role: "authenticated",
    app_metadata: {},
    user_metadata: {},
    identities: [{ id: row.id, provider: "email" }],
  };
}

export function getUserBySessionToken(token: string | undefined): UserRow | null {
  if (!token) return null;
  const row = getDb()
    .prepare(
      `SELECT u.id, u.email, u.created_at FROM sessions s
       JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    )
    .get(token) as UserRow | undefined;
  return row ?? null;
}

// ---------------------------------------------------------------- auth

function createAuth(cookies: CookieAdapter) {
  const startSession = (userId: string) => {
    const token = randomBytes(32).toString("hex");
    getDb()
      .prepare("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)")
      .run(token, userId, new Date().toISOString());
    cookies.set(LOCAL_SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_MAX_AGE,
    });
    return { access_token: token };
  };

  const currentUser = () => getUserBySessionToken(cookies.get(LOCAL_SESSION_COOKIE));

  const unsupported = async (what: string) => ({
    data: { user: null, session: null },
    error: { message: `로컬 모드에서는 ${what}을(를) 지원하지 않아요.`, code: "local_unsupported" },
  });

  return {
    async getUser() {
      const row = currentUser();
      return row
        ? { data: { user: toUser(row) }, error: null }
        : { data: { user: null }, error: { message: "Auth session missing!" } };
    },
    async getClaims() {
      const row = currentUser();
      return {
        data: row ? { claims: { sub: row.id, email: row.email, role: "authenticated" } } : null,
        error: null,
      };
    },
    async signInWithPassword({ email, password }: { email: string; password: string }) {
      const row = getDb()
        .prepare("SELECT id, email, created_at, password_hash FROM users WHERE email = ?")
        .get(email) as (UserRow & { password_hash: string }) | undefined;
      if (!row || !verifyPassword(password, row.password_hash)) {
        return {
          data: { user: null, session: null },
          error: { message: "Invalid login credentials", code: "invalid_credentials" },
        };
      }
      const session = startSession(row.id);
      return { data: { user: toUser(row), session }, error: null };
    },
    async signUp({ email, password }: { email: string; password: string; options?: unknown }) {
      const db = getDb();
      const existing = db.prepare("SELECT 1 FROM users WHERE email = ?").get(email);
      if (existing) {
        // Supabase 는 이미 가입된 이메일이면 identities 가 빈 user 를 돌려준다.
        return { data: { user: { identities: [] as unknown[] }, session: null }, error: null };
      }
      const row: UserRow = { id: randomUUID(), email, created_at: new Date().toISOString() };
      db.prepare(
        "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)",
      ).run(row.id, row.email, hashPassword(password), row.created_at);
      const session = startSession(row.id);
      return { data: { user: toUser(row), session }, error: null };
    },
    async signOut() {
      const token = cookies.get(LOCAL_SESSION_COOKIE);
      if (token) getDb().prepare("DELETE FROM sessions WHERE token = ?").run(token);
      cookies.set(LOCAL_SESSION_COOKIE, "", { path: "/", maxAge: 0 });
      return { error: null };
    },
    async updateUser({ password }: { password?: string }) {
      const row = currentUser();
      if (!row) return { data: { user: null }, error: { message: "Auth session missing!" } };
      if (password) {
        getDb()
          .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
          .run(hashPassword(password), row.id);
      }
      return { data: { user: toUser(row) }, error: null };
    },
    resetPasswordForEmail: () => unsupported("비밀번호 재설정 메일"),
    verifyOtp: () => unsupported("이메일 인증"),
  };
}

// ---------------------------------------------------------------- query

const IDENT = /^[a-z_][a-z0-9_]*$/;
function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`잘못된 컬럼/테이블 이름: ${name}`);
  return `"${name}"`;
}

type Filter = { sql: string; params: SQLInputValue[] };

// supabase-js 의 타입 없는 클라이언트처럼 행(row)은 any 로 둔다.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
class LocalQuery<T = any> implements PromiseLike<Result<T>> {
  private op: "select" | "insert" | "update" | "delete" = "select";
  private columns: string | null = null;
  private returning = false;
  private payload: Record<string, unknown>[] = [];
  private filters: Filter[] = [];
  private orders: string[] = [];
  private limitN: number | null = null;
  private mode: "many" | "single" | "maybeSingle" = "many";

  constructor(private table: string) {
    ident(table);
  }

  select(columns = "*") {
    if (this.op === "select") this.columns = columns;
    else {
      this.returning = true;
      this.columns = columns;
    }
    return this;
  }
  insert(values: Record<string, unknown> | Record<string, unknown>[]) {
    this.op = "insert";
    this.payload = Array.isArray(values) ? values : [values];
    return this;
  }
  update(values: Record<string, unknown>) {
    this.op = "update";
    this.payload = [values];
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }

  private where(col: string, sqlOp: string, value: unknown) {
    this.filters.push({ sql: `${ident(col)} ${sqlOp} ?`, params: [this.encode(col, value)] });
    return this;
  }
  eq(col: string, value: unknown) { return this.where(col, "=", value); }
  neq(col: string, value: unknown) { return this.where(col, "!=", value); }
  gt(col: string, value: unknown) { return this.where(col, ">", value); }
  gte(col: string, value: unknown) { return this.where(col, ">=", value); }
  lt(col: string, value: unknown) { return this.where(col, "<", value); }
  lte(col: string, value: unknown) { return this.where(col, "<=", value); }
  in(col: string, values: unknown[]) {
    if (values.length === 0) {
      this.filters.push({ sql: "0", params: [] });
    } else {
      this.filters.push({
        sql: `${ident(col)} IN (${values.map(() => "?").join(", ")})`,
        params: values.map((v) => this.encode(col, v)),
      });
    }
    return this;
  }
  is(col: string, value: null | boolean) {
    this.filters.push({
      sql: value === null ? `${ident(col)} IS NULL` : `${ident(col)} = ?`,
      params: value === null ? [] : [value ? 1 : 0],
    });
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }) {
    this.orders.push(`${ident(col)} ${opts?.ascending === false ? "DESC" : "ASC"}`);
    return this;
  }
  limit(n: number) {
    this.limitN = n;
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybeSingle";
    return this;
  }

  then<R1 = Result<T>, R2 = never>(
    onfulfilled?: ((value: Result<T>) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return Promise.resolve()
      .then(() => this.execute())
      .then(onfulfilled, onrejected);
  }

  private get jsonColumns() {
    return TABLES[this.table]?.jsonColumns ?? [];
  }

  private encode(col: string, value: unknown): SQLInputValue {
    if (value === undefined || value === null) return null;
    if (this.jsonColumns.includes(col)) return JSON.stringify(value);
    if (typeof value === "boolean") return value ? 1 : 0;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "object") return JSON.stringify(value);
    return value as SQLInputValue;
  }

  private decode(row: Record<string, unknown>) {
    for (const col of this.jsonColumns) {
      if (typeof row[col] === "string") {
        try {
          row[col] = JSON.parse(row[col] as string);
        } catch {
          /* 그대로 둔다 */
        }
      }
    }
    return row;
  }

  private columnList(): string {
    const cols = (this.columns ?? "*").split(",").map((c) => c.trim()).filter(Boolean);
    if (cols.length === 0 || cols.includes("*")) return "*";
    return cols.map(ident).join(", ");
  }

  private whereClause(): { sql: string; params: SQLInputValue[] } {
    if (this.filters.length === 0) return { sql: "", params: [] };
    return {
      sql: ` WHERE ${this.filters.map((f) => f.sql).join(" AND ")}`,
      params: this.filters.flatMap((f) => f.params),
    };
  }

  private execute(): Result<T> {
    try {
      const rows = this.run();
      if (this.op !== "select" && !this.returning) return { data: null as T, error: null };
      if (this.mode === "many") return { data: rows as T, error: null };
      if (rows.length > 1) {
        return { data: null as T, error: { message: "Multiple rows returned", code: "PGRST116" } };
      }
      if (rows.length === 0 && this.mode === "single") {
        return { data: null as T, error: { message: "No rows returned", code: "PGRST116" } };
      }
      return { data: (rows[0] ?? null) as T, error: null };
    } catch (e) {
      return { data: null as T, error: { message: e instanceof Error ? e.message : String(e) } };
    }
  }

  private run(): Record<string, unknown>[] {
    const db = getDb();
    const table = ident(this.table);
    const cols = this.columnList();
    const where = this.whereClause();
    const decode = (rows: unknown[]) =>
      (rows as Record<string, unknown>[]).map((r) => this.decode({ ...r }));

    if (this.op === "select") {
      let sql = `SELECT ${cols} FROM ${table}${where.sql}`;
      if (this.orders.length) sql += ` ORDER BY ${this.orders.join(", ")}`;
      if (this.limitN != null) sql += ` LIMIT ${Math.floor(this.limitN)}`;
      return decode(db.prepare(sql).all(...where.params));
    }

    if (this.op === "insert") {
      const defaults = TABLES[this.table]?.defaults ?? (() => ({}));
      const out: Record<string, unknown>[] = [];
      for (const values of this.payload) {
        const row = { ...defaults(), ...values };
        const keys = Object.keys(row).filter((k) => row[k] !== undefined);
        const sql = `INSERT INTO ${table} (${keys.map(ident).join(", ")}) VALUES (${keys
          .map(() => "?")
          .join(", ")}) RETURNING ${cols}`;
        out.push(...decode(db.prepare(sql).all(...keys.map((k) => this.encode(k, row[k])))));
      }
      return out;
    }

    if (this.op === "update") {
      const values = this.payload[0] ?? {};
      const keys = Object.keys(values).filter((k) => values[k] !== undefined);
      if (keys.length === 0) return [];
      const sql = `UPDATE ${table} SET ${keys.map((k) => `${ident(k)} = ?`).join(", ")}${
        where.sql
      } RETURNING ${cols}`;
      return decode(
        db.prepare(sql).all(...keys.map((k) => this.encode(k, values[k])), ...where.params),
      );
    }

    const sql = `DELETE FROM ${table}${where.sql} RETURNING ${cols}`;
    return decode(db.prepare(sql).all(...where.params));
  }
}

// ---------------------------------------------------------------- storage

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

export function mimeForPath(p: string): string {
  return MIME_BY_EXT[p.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

/** bucket/objectPath 를 디스크 경로로 바꾼다. 저장소 밖으로 나가는 경로는 막는다. */
export function resolveStoragePath(bucket: string, objectPath: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(bucket)) return null;
  const root = path.join(LOCAL_STORAGE_DIR, bucket);
  const full = path.resolve(root, objectPath);
  if (full !== root && !full.startsWith(root + path.sep)) return null;
  return full;
}

function createBucket(bucket: string) {
  const bad = { data: null, error: { message: "Invalid path" } };
  return {
    async upload(
      objectPath: string,
      body: Buffer | ArrayBuffer | Uint8Array | Blob,
      opts?: { upsert?: boolean; contentType?: string },
    ) {
      const full = resolveStoragePath(bucket, objectPath);
      if (!full) return bad;
      if (!opts?.upsert && fs.existsSync(full)) {
        return { data: null, error: { message: "The resource already exists" } };
      }
      const bytes =
        body instanceof Blob ? Buffer.from(await body.arrayBuffer()) : Buffer.from(body as Uint8Array);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, bytes);
      return { data: { path: objectPath, fullPath: `${bucket}/${objectPath}` }, error: null };
    },
    async list(prefix = "", _opts?: { limit?: number }) {
      const dir = resolveStoragePath(bucket, prefix);
      if (!dir || !fs.existsSync(dir)) return { data: [], error: null };
      const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile());
      const limit = _opts?.limit ?? 100;
      const data = entries.slice(0, limit).map((e) => {
        const st = fs.statSync(path.join(dir, e.name));
        return {
          name: e.name,
          id: `${prefix}/${e.name}`,
          created_at: st.birthtime.toISOString(),
          updated_at: st.mtime.toISOString(),
          metadata: { size: st.size, mimetype: mimeForPath(e.name) },
        };
      });
      return { data, error: null };
    },
    async remove(paths: string[]) {
      const removed: { name: string }[] = [];
      for (const p of paths) {
        const full = resolveStoragePath(bucket, p);
        if (full && fs.existsSync(full)) {
          fs.unlinkSync(full);
          removed.push({ name: p });
        }
      }
      return { data: removed, error: null };
    },
    async download(objectPath: string) {
      const full = resolveStoragePath(bucket, objectPath);
      if (!full || !fs.existsSync(full)) {
        return { data: null, error: { message: "Object not found" } };
      }
      const blob = new Blob([fs.readFileSync(full)], { type: mimeForPath(full) });
      return { data: blob, error: null };
    },
    getPublicUrl(objectPath: string) {
      return { data: { publicUrl: `/local-storage/${bucket}/${objectPath}` } };
    },
  };
}

// ---------------------------------------------------------------- client

export function createLocalClient(cookies: CookieAdapter) {
  return {
    auth: createAuth(cookies),
    from: (table: string) => new LocalQuery(table),
    storage: { from: (bucket: string) => createBucket(bucket) },
  };
}
