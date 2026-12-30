import { getDatabase } from "@/lib/database";
import { OrderRepository } from "./storage/repository";
export type { Order, OrderStatus } from "./storage/types";

async function store() {
  return new OrderRepository(await getDatabase());
}
export { store as orderRepository };

export async function createOrder(input: Parameters<OrderRepository["create"]>[0]) {
  return (await store()).create(input);
}
export async function getOrderById(id: number) {
  return (await store()).byId(id);
}
export async function getOrderByToken(token: string) {
  return (await store()).byToken(token);
}
export async function getOrderByServiceId(id: string) {
  return (await store()).byService(id);
}
export async function getOrderByPaymentReference(id: string) {
  return (await store()).byPaymentReference(id);
}
export async function updateOrder(id: number, patch: Parameters<OrderRepository["update"]>[1]) {
  return (await store()).update(id, patch);
}
export async function updateOrderStatus(
  id: number,
  expected: Parameters<OrderRepository["updateStatus"]>[1],
  patch: Parameters<OrderRepository["updateStatus"]>[2],
) {
  return (await store()).updateStatus(id, expected, patch);
}
export async function cancelOrder(id: number, error: string) {
  return (await store()).cancel(id, error);
}
export async function recentOrders(limit = 50) {
  return (await store()).recent(limit);
}
export async function claimProvision(id: number) {
  return (await store()).claimProvision(id);
}
export async function claimPowerAction(orderId: number, action: string, cooldownMs?: number) {
  return (await store()).claimPowerAction(orderId, action, cooldownMs);
}
export async function finishPowerAction(id: number, outcome: string) {
  return (await store()).finishPowerAction(id, outcome);
}
export async function claimCredentials(id: number, username: string, passwordEnc: string) {
  return (await store()).claimCredentials(id, username, passwordEnc);
}
export async function claimPayment(
  id: number,
  reference: string,
  amount: number,
  currency = "USD",
) {
  return (await store()).claimPayment(id, reference, amount, currency);
}

export async function orderStatusCounts() {
  return (await store()).statusCounts();
}
export async function powerHistoryForOrder(orderId: number, limit = 25) {
  return (await store()).powerHistoryForOrder(orderId, limit);
}
export async function recentActivity(limit = 100) {
  return (await store()).recentActivity(limit);
}
export async function claimPowerActionForActor(
  orderId: number,
  action: string,
  actorId: string | null,
  cooldownMs?: number,
) {
  return (await store()).claimPowerActionForActor(orderId, action, actorId, cooldownMs);
}

export async function claimOrdersForUser(userId: string, email: string) {
  return (await store()).claimOrdersForUser(userId, email);
}
export async function ordersForUser(userId: string, limit?: number) {
  return (await store()).ordersForUser(userId, limit);
}

export async function createRenewal(input: Parameters<OrderRepository["createRenewal"]>[0]) {
  return (await store()).createRenewal(input);
}
export async function getRenewalById(id: number) {
  return (await store()).renewalById(id);
}
export async function getRenewalByPaymentReference(reference: string) {
  return (await store()).renewalByPaymentReference(reference);
}
export async function activeRenewalForOrder(orderId: number) {
  return (await store()).activeRenewalForOrder(orderId);
}
export async function latestRenewalForOrder(orderId: number) {
  return (await store()).latestRenewalForOrder(orderId);
}
export async function renewalsForOrder(orderId: number, limit?: number) {
  return (await store()).renewalsForOrder(orderId, limit);
}
export async function updateRenewal(
  id: number,
  patch: Parameters<OrderRepository["updateRenewal"]>[1],
) {
  return (await store()).updateRenewal(id, patch);
}
export async function expireStaleRenewals(orderId: number, cutoffIso: string) {
  return (await store()).expireStaleRenewals(orderId, cutoffIso);
}
export async function claimRenewalPayment(
  id: number,
  reference: string,
  amount: number,
  currency = "USD",
) {
  return (await store()).claimRenewalPayment(id, reference, amount, currency);
}
export async function claimRenewal(id: number) {
  return (await store()).claimRenewal(id);
}
export async function finishRenewal(
  id: number,
  expectedStatus: Parameters<OrderRepository["finishRenewal"]>[1],
  patch: Parameters<OrderRepository["finishRenewal"]>[2],
) {
  return (await store()).finishRenewal(id, expectedStatus, patch);
}
export async function staleRenewals(
  cutoff: string,
  limit?: number,
  statuses?: Parameters<OrderRepository["staleRenewals"]>[2],
) {
  return (await store()).staleRenewals(cutoff, limit, statuses);
}
export async function stalePendingRenewals(cutoff: string, limit?: number) {
  return (await store()).stalePendingRenewals(cutoff, limit);
}
