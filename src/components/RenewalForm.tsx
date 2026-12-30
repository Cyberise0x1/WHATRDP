"use client";

import { useEffect, useMemo, useState } from "react";
import { CYCLES, formatUsd, type Cycle } from "@/lib/pricing";
import { formatWhen } from "@/lib/staff-format";
import { loadTurnstileScript, turnstileApi } from "@/lib/turnstile-client";

interface Props {
  submitUrl: string;
  planSku: string;
  defaultCycle: string;
  expiresAt?: string | null;
  turnstileSiteKey?: string;
  disabled?: boolean;
}

function isCycle(value: string): value is Cycle {
  return (CYCLES as readonly string[]).includes(value);
}

function cycleLabel(cycle: Cycle): string {
  if (cycle === "MONTHLY") return "1 month";
  if (cycle === "QUARTERLY") return "3 months";
  if (cycle === "SEMIANNUALLY") return "6 months";
  return "12 months";
}

export function RenewalForm({
  submitUrl,
  planSku,
  defaultCycle,
  expiresAt,
  turnstileSiteKey,
  disabled = false,
}: Props) {
  const [retail, setRetail] = useState<Record<string, number> | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [cycle, setCycle] = useState<Cycle | null>(isCycle(defaultCycle) ? defaultCycle : null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (turnstileSiteKey) loadTurnstileScript();
  }, [turnstileSiteKey]);

  useEffect(() => {
    let active = true;
    setRetail(null);
    setCatalogError(false);
    fetch("/api/catalog", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("catalog unavailable");
        const payload = (await response.json()) as {
          data?: { sku?: string; retail?: Record<string, number> }[];
        };
        const plan = payload.data?.find((entry) => entry.sku === planSku);
        if (!plan?.retail) throw new Error("plan unavailable");
        if (!active) return;
        setRetail(plan.retail);
        setCycle((previous) =>
          previous && typeof plan.retail?.[previous] === "number"
            ? previous
            : (CYCLES.find((option) => typeof plan.retail?.[option] === "number") ?? null),
        );
      })
      .catch(() => {
        if (active) setCatalogError(true);
      });
    return () => {
      active = false;
    };
  }, [planSku]);

  const options = useMemo(
    () => CYCLES.filter((option) => retail && typeof retail[option] === "number"),
    [retail],
  );

  async function startRenewal() {
    if (!cycle || busy || disabled) return;
    setBusy(true);
    setMessage(null);

    const turnstileToken = turnstileSiteKey ? turnstileApi()?.getResponse() : undefined;
    if (turnstileSiteKey && !turnstileToken) {
      setMessage("Complete the human verification challenge, then try again.");
      setBusy(false);
      return;
    }

    try {
      const response = await fetch(submitUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cycle, ...(turnstileToken ? { turnstileToken } : {}) }),
      });
      const payload = (await response.json().catch(() => null)) as {
        data?: { checkoutUrl?: string };
        message?: string;
      } | null;
      const checkoutUrl = payload?.data?.checkoutUrl;
      if (!response.ok || !checkoutUrl) {
        turnstileApi()?.reset();
        throw new Error(payload?.message ?? "Renewal could not be started.");
      }
      window.location.assign(checkoutUrl);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Renewal could not be started.");
      setBusy(false);
    }
  }

  return (
    <div className="renewal-form">
      {expiresAt ? <p className="power-hint">Current expiry: {formatWhen(expiresAt)}</p> : null}

      {catalogError ? (
        <p className="power-message error" role="alert">
          Renewal pricing is unavailable right now. Try again shortly.
        </p>
      ) : !retail ? (
        <p className="power-hint">Loading renewal prices…</p>
      ) : options.length === 0 ? (
        <p className="power-message error" role="alert">
          No renewal term is available for this plan. Contact support.
        </p>
      ) : (
        <>
          <div className="renewal-terms" role="group" aria-label="Renewal term">
            {options.map((option) => (
              <button
                key={option}
                type="button"
                className={option === cycle ? "segment active" : "segment"}
                aria-pressed={option === cycle}
                disabled={busy || disabled}
                onClick={() => setCycle(option)}
              >
                {cycleLabel(option)} — {formatUsd(retail[option])}
              </button>
            ))}
          </div>

          {turnstileSiteKey ? (
            <div className="cf-turnstile" data-sitekey={turnstileSiteKey} data-theme="dark" />
          ) : null}

          <div className="power-actions">
            <button
              type="button"
              className="button primary small"
              onClick={() => void startRenewal()}
              disabled={busy || disabled || !cycle}
            >
              {busy ? "STARTING…" : "RENEW"}
            </button>
          </div>

          <p className="power-hint">
            Renews this server for the selected term. No automatic renewal; you pay each time.
          </p>
        </>
      )}

      {message ? (
        <p className="power-message error" role="alert">
          {message}
        </p>
      ) : null}
    </div>
  );
}
