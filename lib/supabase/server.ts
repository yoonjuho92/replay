import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { isLocalDb } from "@/lib/local-db/db";
import { createLocalClient } from "@/lib/local-db/client";

type CookieStore = Awaited<ReturnType<typeof cookies>>;

function createSupabaseClient(cookieStore: CookieStore) {
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options),
            );
          } catch {
            // Called from a Server Component — ignored because the proxy
            // refreshes session cookies on every request.
          }
        },
      },
    },
  );
}

export async function createClient() {
  const cookieStore = await cookies();

  // 로컬 모드: Supabase 대신 SQLite + 로컬 파일 저장소를 쓴다.
  // 호출부가 같은 타입을 쓰도록 Supabase 클라이언트 타입으로 맞춘다.
  if (isLocalDb()) {
    return createLocalClient({
      get: (name) => cookieStore.get(name)?.value,
      set: (name, value, options) => {
        try {
          cookieStore.set(name, value, options);
        } catch {
          // Server Component 에서는 쿠키를 쓸 수 없다 — 무시.
        }
      },
    }) as unknown as ReturnType<typeof createSupabaseClient>;
  }

  return createSupabaseClient(cookieStore);
}
