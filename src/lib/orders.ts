import { getCredentials, getServer, isMissingServerError } from "./rdpmonster";
import { decryptSecret, encryptSecret } from "./crypto";
import { POWER_REFRESH_INTERVAL_MS } from "./power-actions";
import {
  cancelOrder,
  claimCredentials,
  getOrderById,
  getOrderByToken,
  updateOrderStatus,
  type Order,
} from "./store";
import {
  canTransition,
  isAutomationTerminal,
  mapServerStatus,
  SERVER_GONE_MESSAGE,
  syncErrorMessage,
} from "./order-status";
import { raiseAlert } from "./alerts";
import type { OrderRenewal } from "./storage/types";

export { SERVER_GONE_MESSAGE } from "./order-status";

export function orderLabel(order: Order): string {
  return `web-${order.token}`;
}

export interface RefreshedOrder {
  order: Order;
  power: string | null;
}

export function cancelMissingOrder(orderId: number): Promise<Order> {
  return cancelOrder(orderId, SERVER_GONE_MESSAGE);
}

export function powerStateIsFresh(order: Order, now = Date.now()): boolean {
  if (!order.power_checked_at) return false;
  const checked = Date.parse(order.power_checked_at);
  return Number.isFinite(checked) && now - checked < POWER_REFRESH_INTERVAL_MS;
}

export async function refreshOrderState(
  order: Order,
  force = false,
  options: { recordError?: boolean } = {},
): Promise<RefreshedOrder> {
  if (!order.service_id) return { order, power: order.power_state };
  if (isAutomationTerminal(order.status)) {
    return { order, power: order.power_state };
  }
  if (!force && order.status === "ACTIVE" && order.password_enc) {
    return { order, power: order.power_state };
  }

  let current = order;

  try {
    const server = await getServer(order.service_id);
    const ip =
      server.ips?.find((entry) => entry.primary)?.address ?? server.ips?.[0]?.address ?? null;
    const mapped = mapServerStatus(server.status, order.status);
    const nextStatus = canTransition(order.status, mapped) ? mapped : order.status;

    if (server.autoRenew === true) {
      raiseAlert({
        code: "supplier_auto_renew_enabled",
        severity: "warning",
        message:
          "A linked supplier server reports autoRenew enabled while self-service renewal exists",
        context: { orderId: order.id },
        cooldownMs: 60 * 60 * 1000,
      });
    }

    const updated = await updateOrderStatus(order.id, order.status, {
      status: nextStatus,
      primary_ip: ip,
      power_state: server.power ?? null,
      power_checked_at: new Date().toISOString(),
      expires_at: server.expiresAt ?? null,
      error: syncErrorMessage(server.status, nextStatus),
    });

    // A concurrent writer moved the order. Keep its newer state instead of
    // replaying an older supplier observation.
    if (!updated) {
      const raced = (await getOrderById(order.id)) ?? order;
      return { order: raced, power: raced.power_state };
    }
    current = updated;

    if (server.status === "ACTIVE" && !current.password_enc) {
      const credentials = await getCredentials(order.service_id);
      current =
        (await claimCredentials(order.id, credentials.user, encryptSecret(credentials.password))) ??
        (await getOrderById(order.id)) ??
        current;
    }

    return { order: current, power: server.power ?? null };
  } catch (error) {
    if (isMissingServerError(error)) {
      return { order: await cancelMissingOrder(order.id), power: null };
    }
    // An optional power refresh on a live order keeps its cached or partially
    // updated state instead of surfacing a transient supplier failure.
    if (order.status === "ACTIVE" && options.recordError === false) {
      return { order: current, power: current.power_state };
    }
    const message = "Status check failed. Contact support if this persists.";
    const updated = await updateOrderStatus(order.id, current.status, { error: message });
    return {
      order: updated ?? (await getOrderById(order.id)) ?? current,
      power: current.power_state,
    };
  }
}

export async function syncOrder(order: Order, force = false): Promise<Order> {
  return (await refreshOrderState(order, force)).order;
}

export function publicOrder(
  order: Order,
  power: string | null = order.power_state,
  renewal: OrderRenewal | null = null,
) {
  const ready = order.status === "ACTIVE" && order.password_enc;
  return {
    id: order.id,
    token: order.token,
    plan: order.plan_sku,
    os: order.os,
    cycle: order.cycle,
    amountCents: order.amount_cents,
    amountMinor: order.charge_amount_minor ?? order.amount_cents,
    currency: order.charge_currency ?? order.currency,
    status: order.status,
    ip: order.primary_ip,
    power,
    error: order.error,
    expiresAt: order.expires_at,
    renewal: renewal
      ? {
          status: renewal.status,
          cycle: renewal.cycle,
          amountCents: renewal.amount_cents,
          currency: renewal.charge_currency ?? renewal.currency,
          newExpiresAt: renewal.supplier_new_expires_at,
          error: renewal.error,
        }
      : null,
    createdAt: order.created_at,
    credentials: ready
      ? {
          user: order.username ?? "Administrator",
          password: decryptSecret(order.password_enc as string),
        }
      : null,
  };
}

export async function refreshByToken(token: string): Promise<Order | null> {
  const found = await getOrderByToken(token);
  if (!found) return null;
  return syncOrder(found);
}
