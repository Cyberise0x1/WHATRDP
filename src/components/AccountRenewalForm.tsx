"use client";

import { useState } from "react";
import { RenewalForm } from "./RenewalForm";
import { formatWhen } from "@/lib/staff-format";

interface RenewalOrder {
  id: number;
  plan_sku: string;
  cycle: string;
  expires_at: string | null;
}

export function AccountRenewalForm({
  orders,
  turnstileSiteKey,
}: {
  orders: RenewalOrder[];
  turnstileSiteKey?: string;
}) {
  const [selectedId, setSelectedId] = useState<number>(orders[0]?.id ?? 0);
  const selected = orders.find((order) => order.id === selectedId) ?? orders[0];
  if (!selected) return null;

  return (
    <div>
      {orders.length > 1 ? (
        <div className="renewal-orders" role="group" aria-label="Server to renew">
          {orders.map((order) => (
            <button
              key={order.id}
              type="button"
              className={order.id === selected.id ? "segment active" : "segment"}
              aria-pressed={order.id === selected.id}
              onClick={() => setSelectedId(order.id)}
            >
              #{order.id} — {order.plan_sku} ({order.cycle})
              {order.expires_at ? ` · expires ${formatWhen(order.expires_at)}` : ""}
            </button>
          ))}
        </div>
      ) : null}

      <RenewalForm
        submitUrl={`/api/account/orders/${selected.id}/renewals`}
        planSku={selected.plan_sku}
        defaultCycle={selected.cycle}
        expiresAt={selected.expires_at}
        turnstileSiteKey={turnstileSiteKey}
      />
    </div>
  );
}
