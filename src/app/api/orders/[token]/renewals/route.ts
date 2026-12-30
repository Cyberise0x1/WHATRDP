import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { allowCheckout, type RateLimiterBinding } from "@/lib/abuse";
import { createRenewalCheckout, RenewalError } from "@/lib/renewals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

async function rateLimiter(): Promise<RateLimiterBinding | undefined> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    return (env as { CHECKOUT_RATE_LIMIT?: RateLimiterBinding }).CHECKOUT_RATE_LIMIT;
  } catch {
    return undefined;
  }
}

function remoteIp(request: Request): string | null {
  const header = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for");
  return header?.split(",")[0]?.trim() || null;
}

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;

  if (!(await allowCheckout(request, await rateLimiter()))) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many renewal attempts. Please try again shortly." },
      { status: 429, headers: { ...NO_STORE, "Retry-After": "60" } },
    );
  }

  let payload: unknown = {};
  const raw = await request.text();
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      return NextResponse.json(
        { error: "invalid_json", message: "A JSON body is required" },
        { status: 400, headers: NO_STORE },
      );
    }
  }

  try {
    const result = await createRenewalCheckout({ kind: "token", token }, payload, {
      origin: new URL(request.url).origin,
      remoteIp: remoteIp(request),
    });
    return NextResponse.json(
      { data: { checkoutUrl: result.checkoutUrl } },
      { status: result.existing ? 200 : 201, headers: NO_STORE },
    );
  } catch (error) {
    if (error instanceof RenewalError) {
      return NextResponse.json(
        { error: error.code, message: error.message },
        { status: error.status, headers: NO_STORE },
      );
    }
    return NextResponse.json(
      { error: "renewal_failed", message: "Renewal could not be started. No payment was taken." },
      { status: 502, headers: NO_STORE },
    );
  }
}
