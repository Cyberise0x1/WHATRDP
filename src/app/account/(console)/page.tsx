import Link from "next/link";
import { requireCustomerPage } from "@/lib/auth/session";
import { claimOrdersForUser, ordersForUser } from "@/lib/store";
import { formatWhen } from "@/lib/staff-format";

export const dynamic = "force-dynamic";

export default async function AccountOrdersPage() {
  const customer = await requireCustomerPage();
  await claimOrdersForUser(customer.userId, customer.email);
  const orders = await ordersForUser(customer.userId, 100);

  return (
    <>
      <h1 className="staff-title">Your orders</h1>
      <p className="staff-hint">
        Orders paid with {customer.email} appear here. The order link remains the credential: anyone
        who has it can view the server details, so keep it private.
      </p>
      <table className="staff-table">
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Plan</th>
            <th scope="col">OS</th>
            <th scope="col">Term</th>
            <th scope="col">Status</th>
            <th scope="col">Created</th>
            <th scope="col">Open</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id}>
              <td>#{order.id}</td>
              <td>{order.plan_sku}</td>
              <td>{order.os}</td>
              <td>{order.cycle}</td>
              <td>{order.status.replaceAll("_", " ")}</td>
              <td>{formatWhen(order.created_at)}</td>
              <td>
                <Link href={`/order/${order.token}`}>Open order</Link>
              </td>
            </tr>
          ))}
          {orders.length === 0 && (
            <tr>
              <td colSpan={7}>
                No orders paid with this email yet. <Link href="/#catalogue">Browse plans</Link>.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="staff-hint">
        No password is needed. Sign in again with a fresh email code whenever this session expires.
      </p>
    </>
  );
}
