import Link from "next/link";
import { recentOrders } from "@/lib/store";
import { formatWhen } from "@/lib/staff-format";

export const dynamic = "force-dynamic";

export default async function OrdersPage() {
  const orders = await recentOrders(100);

  return (
    <>
      <h1 className="staff-title">Orders</h1>
      <p className="staff-hint">
        Customer email addresses are shown because support needs them to respond. Do not copy them
        into alerts or shared documents.
      </p>
      <table className="staff-table">
        <thead>
          <tr>
            <th scope="col">#</th>
            <th scope="col">Plan</th>
            <th scope="col">OS</th>
            <th scope="col">Status</th>
            <th scope="col">Power</th>
            <th scope="col">Email</th>
            <th scope="col">Created</th>
            <th scope="col">Updated</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id}>
              <td>
                <Link href={`/staff/orders/${order.id}`}>{order.id}</Link>
              </td>
              <td>{order.plan_sku}</td>
              <td>{order.os}</td>
              <td>{order.status.replaceAll("_", " ")}</td>
              <td>{order.power_state ?? "—"}</td>
              <td>{order.email ?? "—"}</td>
              <td>{formatWhen(order.created_at)}</td>
              <td>{formatWhen(order.updated_at)}</td>
            </tr>
          ))}
          {orders.length === 0 && (
            <tr>
              <td colSpan={8}>No orders yet.</td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}
