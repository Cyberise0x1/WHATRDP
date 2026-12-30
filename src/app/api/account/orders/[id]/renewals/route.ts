import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getCustomerSession } from "@/lib/auth/session";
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

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  let customer = null;
  try {
    customer = await getCustomerSession();
  } catch {
    customer = null;
  }
  if (!customer) {
    return NextResponse.json(
      { error: "unauthorized", message: "Sign in to renew a server from your account." },
      { status: 401, headers: NO_STORE },
    );
  }

  const { id } = await context.params;
  const orderId = Number(id);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return NextResponse.json(
      { error: "invalid_order", message: "A numeric order id is required" },
      { status: 400, headers: NO_STORE },
    );
  }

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
    const result = await createRenewalCheckout(
      { kind: "account", userId: customer.userId, orderId },
      payload,
      { origin: new URL(request.url).origin, remoteIp: remoteIp(request) },
    );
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
