import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  await supabase.auth.signOut();
  // 로컬 모드에서는 지금 접속한 주소(localhost)로 돌려보낸다.
  const siteUrl =
    process.env.NEXT_PUBLIC_LOCAL_DB === "1"
      ? request.url
      : (process.env.NEXT_PUBLIC_SITE_URL ?? "https://saelab.onrender.com");
  return NextResponse.redirect(new URL("/login", siteUrl));
}
