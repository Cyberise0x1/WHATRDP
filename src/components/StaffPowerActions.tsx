"use client";

import { useState } from "react";

const ACTIONS = ["start", "reboot", "shutdown", "stop"] as const;

export function StaffPowerActions({ orderId }: { orderId: number }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: string) {
    setBusy(action);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch("/api/staff/actions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orderId, action }),
      });
      const body = (await response.json()) as { message?: string };
      if (!response.ok) {
        setError(body.message ?? "The action was not accepted.");
        return;
      }
      setMessage(`${action} accepted.`);
    } catch {
      setError("The action could not be sent.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="staff-actions" aria-labelledby="power-actions">
      <h2 id="power-actions" className="staff-subtitle">
        Power actions
      </h2>
      <p className="staff-hint">
        Recorded against your staff account. The cooldown applies per order, shared with the
        customer link.
      </p>
      <div className="staff-action-row">
        {ACTIONS.map((action) => (
          <button
            key={action}
            type="button"
            onClick={() => run(action)}
            disabled={busy !== null}
            className={action === "stop" ? "staff-action-danger" : undefined}
          >
            {busy === action ? `${action}…` : action}
          </button>
        ))}
      </div>
      {message && <p className="staff-login-notice">{message}</p>}
      {error && (
        <p className="staff-login-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
