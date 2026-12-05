import Link from "next/link";
import { recentActivity } from "@/lib/store";
import { formatWhen } from "@/lib/staff-format";

export const dynamic = "force-dynamic";

export default async function ActivityPage() {
  const rows = await recentActivity(100);

  return (
    <>
      <h1 className="staff-title">Activity</h1>
      <p className="staff-hint">
        Every server action, with the actor that requested it. Customer-driven actions originate
        from an order link and have no staff identity.
      </p>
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
          {rows.map((row) => (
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
          {rows.length === 0 && (
            <tr>
              <td colSpan={5}>No server actions recorded yet.</td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}
