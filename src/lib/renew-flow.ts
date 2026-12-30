import type { WorkflowStep } from "cloudflare:workers";
import type { OrderRepository } from "./storage/repository";
import type { Order, OrderRenewal } from "./storage/types";
import { ApiError, type RenewServerResult, type Server, type SupplierAuth } from "./rdpmonster";
import { raiseAlert } from "./alerts";

export const RENEWAL_REVIEW_MESSAGE =
  "Payment received. The renewal needs support review; we will contact you.";

export interface RenewEnv {
  RENEWAL_ENABLED?: string;
  RDP_MONSTER_API_TOKEN: string;
  RDP_MONSTER_BASE_URL?: string;
}

export interface RenewDeps {
  repo: OrderRepository;
  renew: (id: string, cycle: string, auth?: SupplierAuth) => Promise<RenewServerResult>;
  getServer: (id: string, auth?: SupplierAuth) => Promise<Server>;
  step: WorkflowStep;
  confirmAttempts?: number;
  confirmDelay?: string;
}

const SAFE_RETRY = {
  retries: { limit: 1, delay: "1 second", backoff: "constant" as const },
};
const READ_RETRY = {
  retries: { limit: 2, delay: "2 seconds", backoff: "exponential" as const },
};

type CallOutcome =
  | { ok: true; result: RenewServerResult }
  | {
      ok: false;
      kind: "in_progress" | "unfunded" | "missing" | "rejected" | "uncertain";
      supplierStatus: number;
      supplierCode: string;
    };

async function callSupplier(
  serviceId: string,
  cycle: string,
  auth: SupplierAuth,
  renew: RenewDeps["renew"],
): Promise<CallOutcome> {
  try {
    return { ok: true, result: await renew(serviceId, cycle, auth) };
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 0;
    const code = error instanceof ApiError ? error.code || "unknown" : "unreachable";
    if (status === 409 && code === "renewal_in_progress") {
      return { ok: false, kind: "in_progress", supplierStatus: status, supplierCode: code };
    }
    if (status === 402 || code === "insufficient_balance") {
      return { ok: false, kind: "unfunded", supplierStatus: status, supplierCode: code };
    }
    if (status === 404) {
      return { ok: false, kind: "missing", supplierStatus: status, supplierCode: code };
    }
    if (status === 400 || status === 409) {
      return { ok: false, kind: "rejected", supplierStatus: status, supplierCode: code };
    }
    return { ok: false, kind: "uncertain", supplierStatus: status, supplierCode: code };
  }
}

function renewedAfter(
  next: string | null | undefined,
  previous: string | null | undefined,
): boolean {
  if (!next || !previous) return false;
  const nextMs = Date.parse(next);
  const previousMs = Date.parse(previous);
  return Number.isFinite(nextMs) && Number.isFinite(previousMs) && nextMs > previousMs;
}

async function markRenewed(
  repo: OrderRepository,
  renewal: OrderRenewal,
  order: Order,
  expiresAt: string | null,
  supplierTotalCents: number | null,
  step: WorkflowStep,
): Promise<void> {
  await step.do("record renewal renewed", SAFE_RETRY, () =>
    repo.finishRenewal(renewal.id, "RENEWING", {
      status: "RENEWED",
      supplier_new_expires_at: expiresAt,
      supplier_total_cents: supplierTotalCents,
      completed_at: new Date().toISOString(),
      error: null,
    }),
  );
  await step.do("record order expiry", SAFE_RETRY, () =>
    repo.update(order.id, {
      expires_at: expiresAt ?? order.expires_at,
      error: null,
    }),
  );
}

async function markReview(
  repo: OrderRepository,
  renewal: OrderRenewal,
  order: Order | null,
  step: WorkflowStep,
  alert: {
    code: string;
    severity: "warning" | "critical";
    message: string;
    context: Record<string, string | number | boolean | null>;
  },
): Promise<string> {
  await step.do("record renewal review", SAFE_RETRY, () =>
    repo.finishRenewal(renewal.id, "RENEWING", {
      status: "REVIEW_REQUIRED",
      error: RENEWAL_REVIEW_MESSAGE,
    }),
  );
  raiseAlert({
    code: alert.code,
    severity: alert.severity,
    message: alert.message,
    context: {
      renewalId: renewal.id,
      orderId: renewal.order_id,
      ...(order ? { orderStatus: order.status } : {}),
      ...alert.context,
    },
  });
  return "review_required";
}

/**
 * Durable renewal fulfilment. Intent is claimed before the single billable
 * `POST /servers/{id}/renew` call; any ambiguous or failed outcome goes to
 * operator review and is never retried automatically.
 */
export async function runRenewFlow(
  env: RenewEnv,
  renewalId: number,
  deps: RenewDeps,
): Promise<string> {
  if (env.RENEWAL_ENABLED !== "true") return "disabled";

  const { repo, step } = deps;
  const auth: SupplierAuth = {
    token: env.RDP_MONSTER_API_TOKEN,
    baseUrl: env.RDP_MONSTER_BASE_URL,
  };

  const renewal = await step.do("load renewal", () => repo.renewalById(renewalId));
  if (!renewal) return "missing";
  if (renewal.status !== "PAID") return "skipped";

  const claimed = await step.do("claim renewal", SAFE_RETRY, () => repo.claimRenewal(renewal.id));
  if (!claimed) return "claimed_elsewhere";

  const order = await step.do("load order", () => repo.byId(claimed.order_id));
  if (!order || !order.service_id) {
    return markReview(repo, claimed, order, step, {
      code: "renewal_review_required",
      severity: "critical",
      message: "A paid renewal has no linked active supplier service and needs review",
      context: { reason: "missing_service" },
    });
  }

  const outcome = await step.do("renew server", SAFE_RETRY, () =>
    callSupplier(order.service_id as string, claimed.cycle, auth, deps.renew),
  );

  if (outcome.ok) {
    await markRenewed(
      repo,
      claimed,
      order,
      outcome.result.expiresAt ?? null,
      Number.isInteger(outcome.result.totalCents) ? outcome.result.totalCents : null,
      step,
    );
    return "renewed";
  }

  if (outcome.kind === "in_progress") {
    const previous = claimed.supplier_previous_expires_at ?? order.expires_at;
    const attempts = deps.confirmAttempts ?? 6;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await step.sleep(
        `wait for renewal confirmation ${attempt}`,
        deps.confirmDelay ?? "10 seconds",
      );
      const snapshot = await step.do(`fetch server ${attempt}`, READ_RETRY, async () => {
        const server = await deps.getServer(order.service_id as string, auth);
        return { expiresAt: server.expiresAt ?? null };
      });
      if (renewedAfter(snapshot.expiresAt, previous)) {
        await markRenewed(repo, claimed, order, snapshot.expiresAt, null, step);
        return "renewed";
      }
    }
    return markReview(repo, claimed, order, step, {
      code: "renewal_review_required",
      severity: "warning",
      message: "A renewal still reports in progress after waiting for confirmation",
      context: {
        kind: "in_progress",
        supplierStatus: outcome.supplierStatus,
        supplierCode: outcome.supplierCode,
      },
    });
  }

  const alertMessage =
    outcome.kind === "unfunded"
      ? "A paid renewal could not be applied: platform credit is insufficient"
      : outcome.kind === "uncertain"
        ? "A renewal outcome is uncertain and needs review"
        : outcome.kind === "missing"
          ? "A paid renewal referenced a supplier server that no longer exists"
          : "A paid renewal was rejected by the supplier and needs review";

  return markReview(repo, claimed, order, step, {
    code: outcome.kind === "uncertain" ? "renewal_uncertain" : "renewal_review_required",
    severity: "critical",
    message: alertMessage,
    context: {
      kind: outcome.kind,
      supplierStatus: outcome.supplierStatus,
      supplierCode: outcome.supplierCode,
    },
  });
}
