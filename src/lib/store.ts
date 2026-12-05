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
