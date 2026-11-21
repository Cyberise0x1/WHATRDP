import type { OrderStatus } from "./storage/types";

// Kept separate from orders.ts so the Workflow bundle never reaches the
// Node/D1 database selector or any other request-context module.

/** A linked supplier service that returns 404 is authoritative deletion. */
export const SERVER_GONE_MESSAGE =
  "This server is no longer available. It was cancelled or removed.";

/** Automated transitions may not leave these states. */
export const TERMINAL_STATUSES: readonly OrderStatus[] = ["FAILED", "CANCELLED"];

/** Automated transitions may not leave this state either; support resolves it. */
export const PARKED_STATUSES: readonly OrderStatus[] = ["REVIEW_REQUIRED"];

/**
 * The only status changes any automated writer is allowed to make.
 *
 * Self-transitions are allowed so idempotent writes can refresh sibling columns.
 * `claimPayment` and `claimProvision` enforce their own conditional UPDATEs; this
 * table is the shared contract for supplier-driven writes.
 */
const ALLOWED_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING_PAYMENT: ["PAID", "CANCELLED"],
  PAID: ["PROVISIONING", "CANCELLED", "REVIEW_REQUIRED"],
  PROVISIONING: ["ACTIVE", "FAILED", "CANCELLED", "REVIEW_REQUIRED"],
  ACTIVE: ["FAILED", "CANCELLED"],
  FAILED: [],
  CANCELLED: [],
  REVIEW_REQUIRED: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return from === to || ALLOWED_TRANSITIONS[from].includes(to);
}

export function isTerminal(status: OrderStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export function isAutomationTerminal(status: OrderStatus): boolean {
  return isTerminal(status) || PARKED_STATUSES.includes(status);
}

/**
 * Supplier server states. Local payment states are deliberately absent: a
 * supplier response of `PAID` or `REVIEW_REQUIRED` must never be written into
 * the order status. Unknown states keep the caller's current status.
 */
const SUPPLIER_STATUS: Record<string, OrderStatus> = {
  ACTIVE: "ACTIVE",
  EXPIRING_SOON: "ACTIVE",
  PROVISIONING: "PROVISIONING",
  PENDING: "PROVISIONING",
  INSTALLING: "PROVISIONING",
  REINSTALLING: "PROVISIONING",
  TERMINATED: "CANCELLED",
  DELETED: "CANCELLED",
  CANCELLED: "CANCELLED",
  EXPIRED: "FAILED",
  SUSPENDED: "FAILED",
  FAILED: "FAILED",
};

export function mapServerStatus(
  remote: string,
  fallback: OrderStatus = "PROVISIONING",
): OrderStatus {
  return SUPPLIER_STATUS[remote.trim().toUpperCase()] ?? fallback;
}

/** Status-correlated notice written alongside a successful supplier sync. */
export function syncErrorMessage(remote: string, next: OrderStatus): string | null {
  if (remote.trim().toUpperCase() === "EXPIRING_SOON") return "Service is expiring soon";
  if (next === "CANCELLED") return SERVER_GONE_MESSAGE;
  if (next === "FAILED") return "The supplier reports this server is unavailable.";
  return null;
}
