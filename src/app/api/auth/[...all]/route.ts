// Better Auth's endpoint surface (sign-in, session, sign-out).
//
// Customer and staff sign-in both use emailed OTPs, so a configured Turnstile
// secret is enforced on every OTP send.
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getAuth } from "@/lib/auth";
import { gateOtpSend } from "@/lib/auth/otp-gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function turnstileSecret() {
  let secret = process.env.TURNSTILE_SECRET_KEY;
  try {
    const { env } = await getCloudflareContext({ async: true });
    secret = (env as { TURNSTILE_SECRET_KEY?: string }).TURNSTILE_SECRET_KEY ?? secret;
  } catch {
    // Node dev / tests: fall back to process.env.
  }
  return secret?.trim();
}

async function handle(request: Request) {
  const denied = await gateOtpSend(request, await turnstileSecret());
  if (denied) return denied;
  const auth = await getAuth();
  return auth.handler(request);
}

export { handle as GET, handle as POST };
