import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isLocalDb } from "@/lib/local-db/db";
import {
  LOCAL_SESSION_COOKIE,
  getUserBySessionToken,
} from "@/lib/local-db/client";

const PUBLIC_PATHS = [
  "/login",
  "/signup",
  "/auth",
  "/forgot-password",
  "/reset-password",
];

function redirectIfAnonymous(request: NextRequest, loggedIn: boolean) {
  const pathname = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p));
  if (!loggedIn && !isPublic && pathname !== "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }
  return null;
}

export async function updateSession(request: NextRequest) {
  if (isLocalDb()) {
    const user = getUserBySessionToken(
      request.cookies.get(LOCAL_SESSION_COOKIE)?.value,
    );
    return redirectIfAnonymous(request, Boolean(user)) ?? NextResponse.next();
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Do not run code between createServerClient and getClaims().
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims;

  return redirectIfAnonymous(request, Boolean(user)) ?? supabaseResponse;
}
