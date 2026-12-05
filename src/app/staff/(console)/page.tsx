import Link from "next/link";
import { orderStatusCounts, recentActivity, recentOrders } from "@/lib/store";
import { formatWhen } from "@/lib/staff-format";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const [counts, recent, activity] = await Promise.all([
    orderStatusCounts(),
    recentOrders(8),
    recentActivity(8),
  ]);
  const total = counts.reduce((sum, row) => sum + Number(row.count), 0);

  return (
    <>
      <h1 className="staff-title">Overview</h1>
      <section className="staff-cards" aria-label="Order counts">
        <div className="staff-card">
          <span className="staff-card-label">Orders</span>
          <span className="staff-card-value">{total}</span>
        </div>
        {counts.map((row) => (
          <div className="staff-card" key={row.status}>
            <span className="staff-card-label">{row.status.replaceAll("_", " ")}</span>
            <span className="staff-card-value">{row.count}</span>
          </div>
        ))}
      </section>

      <section aria-labelledby="recent-orders">
        <h2 id="recent-orders" className="staff-subtitle">
          Latest orders
        </h2>
        <table className="staff-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Plan</th>
              <th scope="col">Status</th>
              <th scope="col">Created</th>
            </tr>
          </thead>
          <tbody>
            {recent.map((order) => (
              <tr key={order.id}>
                <td>
                  <Link href={`/staff/orders/${order.id}`}>{order.id}</Link>
                </td>
                <td>{order.plan_sku}</td>
                <td>{order.status.replaceAll("_", " ")}</td>
                <td>{formatWhen(order.created_at)}</td>
              </tr>
            ))}
            {recent.length === 0 && (
              <tr>
                <td colSpan={4}>No orders yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      <section aria-labelledby="recent-activity">
        <h2 id="recent-activity" className="staff-subtitle">
          Latest server actions
        </h2>
        <table className="staff-table">
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Action</th>
              <th scope="col">Outcome</th>
              <th scope="col">By</th>
              <th scope="col">When</th>
            </tr>
          </thead>
          <tbody>
            {activity.map((row) => (
              <tr key={row.id}>
                <td>
                  <Link href={`/staff/orders/${row.order_id}`}>{row.order_id}</Link>
                </td>
                <td>{row.action}</td>
                <td>{row.outcome}</td>
                <td>{row.actor_id ? `staff ${row.actor_id.slice(0, 8)}` : "customer"}</td>
                <td>{formatWhen(row.created_at)}</td>
              </tr>
            ))}
            {activity.length === 0 && (
              <tr>
                <td colSpan={5}>No server actions recorded yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </>
  );
}
