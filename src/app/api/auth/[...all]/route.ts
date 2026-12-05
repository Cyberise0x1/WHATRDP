// Better Auth's endpoint surface (sign-in, session, sign-out).
//
// Customer sign-up makes the OTP endpoint reachable for any address, so a
// configured Turnstile secret is enforced there. Staff addresses are exempt:
// they are already allowlisted and the console login has no widget.
import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getAuth } from "@/lib/auth";
import { isStaffAllowed } from "@/lib/auth/staff";
import { clientKey } from "@/lib/abuse";
import { verifyTurnstile } from "@/lib/turnstile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OTP_SEND_PATH = "/email-otp/send-verification-otp";

function blocked(error: string, message: string) {
  return NextResponse.json(
    { error, message },
    { status: 403, headers: { "Cache-Control": "private, no-store" } },
  );
}

async function otpGateEnv() {
  let staffEmails = process.env.STAFF_EMAILS;
  let turnstileSecret = process.env.TURNSTILE_SECRET_KEY;
  try {
    const { env } = await getCloudflareContext({ async: true });
    staffEmails = env.STAFF_EMAILS ?? staffEmails;
    turnstileSecret =
      (env as { TURNSTILE_SECRET_KEY?: string }).TURNSTILE_SECRET_KEY ?? turnstileSecret;
  } catch {
    // Node dev / tests: fall back to process.env.
  }
  return { staffEmails, turnstileSecret: turnstileSecret?.trim() };
}

async function gateOtpSend(request: Request): Promise<Response | null> {
  if (request.method !== "POST") return null;
  if (!new URL(request.url).pathname.endsWith(OTP_SEND_PATH)) return null;

  const { staffEmails, turnstileSecret } = await otpGateEnv();
  if (!turnstileSecret) return null;

  let email = "";
  try {
    const body = (await request.clone().json()) as { email?: unknown };
    email = typeof body.email === "string" ? body.email : "";
  } catch {
    return null; // Let Better Auth produce its own invalid-body response.
  }

  // An empty allowlist exempts nobody, so customer sign-in is always gated.
  if (isStaffAllowed(email, staffEmails)) return null;

  const token = request.headers.get("x-turnstile-token");
  if (!token) return blocked("turnstile_required", "Complete the human verification challenge.");

  const key = clientKey(request);
  const result = await verifyTurnstile(token, key === "unknown" ? null : key, turnstileSecret);
  if (!result.success) return blocked("turnstile_failed", "Human verification failed. Try again.");
  return null;
}

async function handle(request: Request) {
  const denied = await gateOtpSend(request);
  if (denied) return denied;
  const auth = await getAuth();
  return auth.handler(request);
}

export { handle as GET, handle as POST };
