// 로컬 모드(NEXT_PUBLIC_LOCAL_DB=1)에서 .local-data/storage 의 파일을 내려준다.
// Supabase Storage 의 public 버킷 URL 을 대신한다.
import fs from "node:fs/promises";
import { isLocalDb } from "@/lib/local-db/db";
import { mimeForPath, resolveStoragePath } from "@/lib/local-db/client";

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ bucket: string; path: string[] }> },
) {
  if (!isLocalDb()) return new Response("Not found", { status: 404 });
  const { bucket, path } = await ctx.params;
  const full = resolveStoragePath(bucket, path.join("/"));
  if (!full) return new Response("Bad path", { status: 400 });
  try {
    const bytes = await fs.readFile(full);
    return new Response(bytes, {
      headers: { "Content-Type": mimeForPath(full), "Cache-Control": "no-cache" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
