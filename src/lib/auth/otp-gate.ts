import { NextResponse } from "next/server";
import { clientKey } from "@/lib/abuse";
import { verifyTurnstile } from "@/lib/turnstile";

const OTP_SEND_PATH = "/email-otp/send-verification-otp";

function blocked(error: string, message: string) {
  return NextResponse.json(
    { error, message },
    { status: 403, headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function gateOtpSend(
  request: Request,
  turnstileSecret: string | undefined,
): Promise<Response | null> {
  if (request.method !== "POST") return null;
  if (!new URL(request.url).pathname.endsWith(OTP_SEND_PATH)) return null;

  const secret = turnstileSecret?.trim();
  if (!secret) return null;

  const token = request.headers.get("x-turnstile-token");
  if (!token) return blocked("turnstile_required", "Complete the human verification challenge.");

  const key = clientKey(request);
  const result = await verifyTurnstile(token, key === "unknown" ? null : key, secret);
  if (!result.success) return blocked("turnstile_failed", "Human verification failed. Try again.");
  return null;
}
