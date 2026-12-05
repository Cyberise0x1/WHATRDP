// Staff power actions. Separate from the customer route so the two authorisation
// models never share a code path: this one requires a session and records the actor.
import { NextResponse } from "next/server";
import { performPowerAction } from "@/lib/order-actions";
import { NotStaffError, requireStaff } from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function POST(request: Request) {
  let staff;
  try {
    staff = await requireStaff();
  } catch (error) {
    if (error instanceof NotStaffError) {
      return NextResponse.json(
        { error: "unauthorized", message: "Sign in to the operator console first." },
        { status: 401, headers: NO_STORE },
      );
    }
    throw error;
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "A JSON body is required" },
      { status: 400, headers: NO_STORE },
    );
  }

  const orderId = (payload as { orderId?: unknown } | null)?.orderId;
  if (typeof orderId !== "number" || !Number.isInteger(orderId)) {
    return NextResponse.json(
      { error: "invalid_order", message: "A numeric orderId is required" },
      { status: 400, headers: NO_STORE },
    );
  }

  const result = await performPowerAction(
    { kind: "staff", orderId, actorId: staff.userId },
    payload,
  );
  if (!result.ok) {
    const headers = result.retryAfter
      ? { ...NO_STORE, "Retry-After": String(result.retryAfter) }
      : NO_STORE;
    return NextResponse.json(
      { error: result.error, message: result.message },
      { status: result.status, headers },
    );
  }

  return NextResponse.json(
    { data: { id: result.order.id, power: result.power } },
    { headers: NO_STORE },
  );
}
