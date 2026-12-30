import { OrderRepository } from "./storage/repository";
import type { Order, OrderStatus, SqlDatabase } from "./storage/types";
import type { Server } from "./rdpmonster";
import { getCredentials, getServer, isMissingServerError } from "./rdpmonster";
import { encryptSecret } from "./crypto";
import {
  canTransition,
  mapServerStatus,
  SERVER_GONE_MESSAGE,
  syncErrorMessage,
} from "./order-status";
import { raiseAlert } from "./alerts";
import { deliverCredentialsEmail, type DeliveryOutcome, type EmailBinding } from "./email";

export interface WorkflowCreator {
  create(options: { id?: string; params?: unknown }): Promise<unknown>;
}

export interface ReconcileEnv {
  DB: SqlDatabase;
  PROVISION_WORKFLOW?: WorkflowCreator;
  RENEW_WORKFLOW?: WorkflowCreator;
  PROVISIONING_ENABLED?: string;
  RENEWAL_ENABLED?: string;
  APP_SECRET: string;
  RDP_MONSTER_API_TOKEN: string;
  RDP_MONSTER_BASE_URL?: string;
  EMAIL?: EmailBinding;
  EMAIL_FROM?: string;
  PUBLIC_BASE_URL?: string;
}

export interface ReconcileDeps {
  repo?: OrderRepository;
  getServer?: (id: string, auth: { token: string; baseUrl?: string }) => Promise<Server>;
  getCredentials?: (
    id: string,
    auth: { token: string; baseUrl?: string },
  ) => Promise<{ user: string; password: string }>;
  encrypt?: (plain: string, secret?: string) => string;
  deliverCredentials?: (order: Order) => Promise<DeliveryOutcome> | DeliveryOutcome;
  now?: () => Date;
  limit?: number;
  staleAfterMs?: number;
}

export interface ReconcileResult {
  scanned: number;
  dispatched: number;
  synced: number;
  reviewed: number;
  emailed: number;
  renewalsExpired: number;
  renewalsDispatched: number;
  renewalsConfirmed: number;
  renewalsReviewed: number;
}

const STALE_AFTER_MS = 10 * 60 * 1000;
const EMAIL_RETRY_AFTER_MS = 15 * 60 * 1000;
const EMAIL_BUCKET = 5;
const DEFAULT_LIMIT = 25;

/**
 * Bounded reconciliation run, scheduled every five minutes.
 *
 * - `PAID` past the cutoff: ask the Workflow to fulfil (only when provisioning
 *   is enabled). Duplicate dispatch is harmless because the instance id is
 *   deterministic.
 * - `PROVISIONING` with a service: sync the authoritative supplier status.
 * - `PROVISIONING` without a service past the cutoff: an interrupted claim. Mark
 *   it for review; never create again automatically.
 *
 * The query is limited per run so a backlog cannot exceed one invocation's budget.
 */
export async function reconcileOrders(
  env: ReconcileEnv,
  deps: ReconcileDeps = {},
): Promise<ReconcileResult> {
  const repo = deps.repo ?? new OrderRepository(env.DB);
  const fetchServer = deps.getServer ?? getServer;
  const fetchCredentials = deps.getCredentials ?? getCredentials;
  const encrypt = deps.encrypt ?? encryptSecret;
  const nowDate = deps.now?.() ?? new Date();
  const limit = deps.limit ?? DEFAULT_LIMIT;
  const cutoff = new Date(nowDate.getTime() - (deps.staleAfterMs ?? STALE_AFTER_MS)).toISOString();
  const auth = { token: env.RDP_MONSTER_API_TOKEN, baseUrl: env.RDP_MONSTER_BASE_URL };

  const deliver =
    deps.deliverCredentials ??
    ((order: Order) => deliverCredentialsEmail(env, repo, order, { now: deps.now }));

  const result: ReconcileResult = {
    scanned: 0,
    dispatched: 0,
    synced: 0,
    reviewed: 0,
    emailed: 0,
    renewalsExpired: 0,
    renewalsDispatched: 0,
    renewalsConfirmed: 0,
    renewalsReviewed: 0,
  };
  const workflow = env.PROVISION_WORKFLOW;
  const provisioningEnabled = env.PROVISIONING_ENABLED === "true" && Boolean(workflow);
  // Only query work this run can act on. Skipped PAID rows never move their
  // updated_at, so including them would let them occupy the bounded window and
  // starve PROVISIONING syncs indefinitely.
  const statuses: OrderStatus[] = provisioningEnabled ? ["PAID", "PROVISIONING"] : ["PROVISIONING"];
  const stale = await repo.stale(cutoff, limit, statuses);

  for (const order of stale) {
    result.scanned += 1;

    if (order.status === "PAID") {
      if (!provisioningEnabled || !workflow) continue;
      try {
        await workflow.create({
          id: `order-${order.id}`,
          params: { orderId: order.id },
        });
        result.dispatched += 1;
      } catch (error) {
        if (/already exists|duplicate/i.test(String(error))) {
          result.dispatched += 1;
        } else {
          raiseAlert({
            code: "provision_dispatch_failed",
            severity: "critical",
            message: "The provisioning Workflow could not be dispatched for a paid order",
            context: { orderId: order.id },
          });
        }
      }
      continue;
    }

    if (!order.service_id) {
      const reviewed = await repo.updateStatus(order.id, order.status, {
        status: "REVIEW_REQUIRED",
        error:
          "Provisioning intent has no linked service. Support must reconcile before any retry.",
      });
      if (reviewed) {
        raiseAlert({
          code: "provisioning_review_required",
          severity: "critical",
          message: "Provisioning was interrupted before a service was linked",
          context: { orderId: order.id },
        });
        result.reviewed += 1;
      }
      continue;
    }

    try {
      const server = await fetchServer(order.service_id, auth);
      const ip =
        server.ips?.find((entry) => entry.primary)?.address ?? server.ips?.[0]?.address ?? null;
      const mapped = mapServerStatus(server.status, order.status);
      const nextStatus = canTransition(order.status, mapped) ? mapped : order.status;
      const updated = await repo.updateStatus(order.id, order.status, {
        status: nextStatus,
        primary_ip: ip,
        expires_at: server.expiresAt ?? null,
        error: syncErrorMessage(server.status, nextStatus),
      });
      let current = updated ?? (await repo.byId(order.id)) ?? order;
      if (updated && nextStatus === "FAILED") {
        raiseAlert({
          code: "provisioning_failed",
          severity: "critical",
          message: "The supplier reported a failed server during reconciliation",
          context: { orderId: order.id, supplierStatus: server.status },
        });
      }
      if (server.status === "ACTIVE" && !current.password_enc) {
        const credentials = await fetchCredentials(order.service_id, auth);
        const stored = await repo.claimCredentials(
          order.id,
          credentials.user,
          encrypt(credentials.password, env.APP_SECRET),
        );
        if (stored) {
          current = stored;
          await deliver(stored);
        } else {
          current = (await repo.byId(order.id)) ?? current;
        }
      }
      result.synced += 1;
    } catch (error) {
      if (isMissingServerError(error)) {
        await repo.cancel(order.id, SERVER_GONE_MESSAGE);
        result.synced += 1;
        continue;
      }
      // Read retries already ran inside the client; leave it for the next run,
      // but make a persistent failure visible without alerting every five
      // minutes.
      raiseAlert({
        code: "reconcile_sync_failed",
        severity: "warning",
        message: "A provisioning order could not be re-synced",
        context: { orderId: order.id },
        cooldownMs: 60 * 60 * 1000,
      });
    }
  }

  await reconcileRenewals(env, repo, result, {
    auth,
    fetchServer,
    cutoff,
    now: nowDate,
    limit,
  });

  // Credentials can be stored by the request path, which cannot reach the
  // Email binding. Sweep those orders here with the same bounded retry rule.
  const emailCutoff = new Date(nowDate.getTime() - EMAIL_RETRY_AFTER_MS).toISOString();
  const pending = await repo.pendingCredentialEmails(emailCutoff, EMAIL_BUCKET);
  for (const order of pending) {
    if ((await deliver(order)) === "sent") result.emailed += 1;
  }

  return result;
}

const RENEWAL_REVIEW_ERROR =
  "Payment received. The renewal needs support review; we will contact you.";

async function reconcileRenewals(
  env: ReconcileEnv,
  repo: OrderRepository,
  result: ReconcileResult,
  options: {
    auth: { token: string; baseUrl?: string };
    fetchServer: (id: string, auth: { token: string; baseUrl?: string }) => Promise<Server>;
    cutoff: string;
    now: Date;
    limit: number;
  },
): Promise<void> {
  const { auth, fetchServer, cutoff, now, limit } = options;

  const pendingRenewals = await repo.stalePendingRenewals(now.toISOString(), limit);
  for (const renewal of pendingRenewals) {
    const expired = await repo.finishRenewal(renewal.id, "PENDING_PAYMENT", {
      status: "EXPIRED",
      error: renewal.error ?? "Checkout expired before payment.",
    });
    if (expired) result.renewalsExpired += 1;
  }

  const workflow = env.RENEW_WORKFLOW;
  if (env.RENEWAL_ENABLED === "true" && workflow) {
    const paid = await repo.staleRenewals(cutoff, limit, ["PAID"]);
    for (const renewal of paid) {
      try {
        await workflow.create({
          id: `renewal-${renewal.id}`,
          params: { renewalId: renewal.id },
        });
        result.renewalsDispatched += 1;
      } catch (error) {
        if (/already exists|duplicate/i.test(String(error))) {
          result.renewalsDispatched += 1;
        } else {
          raiseAlert({
            code: "renewal_dispatch_failed",
            severity: "critical",
            message: "The renewal Workflow could not be dispatched for a paid renewal",
            context: { renewalId: renewal.id },
          });
        }
      }
    }
  }

  // Give an in-flight Workflow a wider window than the PAID dispatch cutoff.
  const renewingCutoff = new Date(now.getTime() - 30 * 60 * 1000).toISOString();
  const renewing = await repo.staleRenewals(renewingCutoff, limit, ["RENEWING"]);
  for (const renewal of renewing) {
    const order = await repo.byId(renewal.order_id);
    if (!order?.service_id) {
      const reviewed = await repo.finishRenewal(renewal.id, "RENEWING", {
        status: "REVIEW_REQUIRED",
        error: RENEWAL_REVIEW_ERROR,
      });
      if (reviewed) {
        result.renewalsReviewed += 1;
        raiseAlert({
          code: "renewal_review_required",
          severity: "critical",
          message: "A paid renewal has no linked supplier service and needs review",
          context: { renewalId: renewal.id, orderId: renewal.order_id },
        });
      }
      continue;
    }

    try {
      const server = await fetchServer(order.service_id, auth);
      const previous = renewal.supplier_previous_expires_at ?? order.expires_at;
      const confirmed =
        server.expiresAt && previous ? Date.parse(server.expiresAt) > Date.parse(previous) : false;
      if (confirmed) {
        const updated = await repo.finishRenewal(renewal.id, "RENEWING", {
          status: "RENEWED",
          supplier_new_expires_at: server.expiresAt ?? null,
          completed_at: now.toISOString(),
          error: null,
        });
        if (updated) {
          result.renewalsConfirmed += 1;
          await repo.update(order.id, {
            expires_at: server.expiresAt ?? order.expires_at,
            error: null,
          });
        }
      } else {
        const reviewed = await repo.finishRenewal(renewal.id, "RENEWING", {
          status: "REVIEW_REQUIRED",
          error: RENEWAL_REVIEW_ERROR,
        });
        if (reviewed) {
          result.renewalsReviewed += 1;
          raiseAlert({
            code: "renewal_review_required",
            severity: "warning",
            message: "A renewal could not be confirmed during reconciliation",
            context: { renewalId: renewal.id, orderId: order.id },
          });
        }
      }
    } catch {
      raiseAlert({
        code: "reconcile_renewal_sync_failed",
        severity: "warning",
        message: "A renewal could not be re-synced",
        context: { renewalId: renewal.id, orderId: order.id },
        cooldownMs: 60 * 60 * 1000,
      });
    }
  }
}
