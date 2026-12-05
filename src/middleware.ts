// Cookie-presence gate for the staff console. Cheap on purpose: middleware runs
// before every matched request, so it never queries D1. The authoritative session
// check happens in the staff layout via requireStaff().
import { NextResponse, type NextRequest } from "next/server";

// Better Auth prefixes its cookies with the host-independent prefix.
const SESSION_COOKIES = ["better-auth.session_token", "__Secure-better-auth.session_token"];

export function middleware(request: NextRequest) {
  const isLogin = request.nextUrl.pathname.startsWith("/staff/login");
  const hasSession = SESSION_COOKIES.some((name) => request.cookies.has(name));
  if (hasSession || isLogin) return NextResponse.next();

  const login = request.nextUrl.clone();
  login.pathname = "/staff/login";
  login.search = "";
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/staff/:path*"],
};
