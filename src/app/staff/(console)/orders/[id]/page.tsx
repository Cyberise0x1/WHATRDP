import { notFound } from "next/navigation";
import { getOrderById, powerHistoryForOrder } from "@/lib/store";
import { formatWhen } from "@/lib/staff-format";
import { StaffPowerActions } from "@/components/StaffPowerActions";

export const dynamic = "force-dynamic";

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const orderId = Number(id);
  if (!Number.isInteger(orderId)) notFound();

  const order = await getOrderById(orderId);
  if (!order) notFound();
  const history = await powerHistoryForOrder(orderId);

  return (
    <>
      <h1 className="staff-title">Order #{order.id}</h1>

      <dl className="staff-detail">
        <dt>Status</dt>
        <dd>{order.status.replaceAll("_", " ")}</dd>
        <dt>Plan</dt>
        <dd>{order.plan_sku}</dd>
        <dt>Operating system</dt>
        <dd>{order.os}</dd>
        <dt>Term</dt>
        <dd>{order.cycle}</dd>
        <dt>Email</dt>
        <dd>{order.email ?? "—"}</dd>
        <dt>Service ID</dt>
        <dd>{order.service_id ?? "—"}</dd>
        <dt>IP address</dt>
        <dd>{order.primary_ip ?? "—"}</dd>
        <dt>Power state</dt>
        <dd>{order.power_state ?? "—"}</dd>
        <dt>Username</dt>
        <dd>{order.username ?? "—"}</dd>
        <dt>Password</dt>
        {/* Deliberately never rendered: server passwords stay in RDP. */}
        <dd>{order.password_enc ? "set (not shown)" : "—"}</dd>
        <dt>Payment reference</dt>
        <dd>{order.payment_reference ?? "—"}</dd>
        <dt>Error</dt>
        <dd>{order.error ?? "—"}</dd>
        <dt>Created</dt>
        <dd>{formatWhen(order.created_at)}</dd>
        <dt>Updated</dt>
        <dd>{formatWhen(order.updated_at)}</dd>
      </dl>

      {order.status === "ACTIVE" && order.service_id ? (
        <StaffPowerActions orderId={order.id} />
      ) : (
        <p className="staff-hint">Power actions are available once the server is active.</p>
      )}

      <h2 className="staff-subtitle">Power action history</h2>
      <table className="staff-table">
        <thead>
          <tr>
            <th scope="col">Action</th>
            <th scope="col">Outcome</th>
            <th scope="col">By</th>
            <th scope="col">When</th>
          </tr>
        </thead>
        <tbody>
          {history.map((row) => (
            <tr key={row.id}>
              <td>{row.action}</td>
              <td>{row.outcome}</td>
              <td>{row.actor_id ? `staff ${row.actor_id.slice(0, 8)}` : "customer"}</td>
              <td>{formatWhen(row.created_at)}</td>
            </tr>
          ))}
          {history.length === 0 && (
            <tr>
              <td colSpan={4}>No power actions yet.</td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}
