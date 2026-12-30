import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { OrderRepository } from "../lib/storage/repository";
import type { SqlDatabase } from "../lib/storage/types";
import { getServer, renewServer } from "../lib/rdpmonster";
import { runRenewFlow, type RenewEnv } from "../lib/renew-flow";
import { setAlertBackgroundScheduler } from "../lib/alerts";

interface RenewWorkflowEnv extends RenewEnv {
  DB: SqlDatabase;
}

interface RenewParams {
  renewalId: number;
}

// Durable renewal fulfilment. The claim is taken before the single billable
// POST /servers/{id}/renew; uncertain outcomes are never retried automatically.
export class RenewWorkflow extends WorkflowEntrypoint<RenewWorkflowEnv, RenewParams> {
  async run(event: WorkflowEvent<RenewParams>, step: WorkflowStep) {
    const ctx = this.ctx as { waitUntil?(promise: Promise<unknown>): void } | undefined;
    if (ctx?.waitUntil) {
      setAlertBackgroundScheduler((task) => ctx.waitUntil?.(task));
    }
    return runRenewFlow(this.env, event.payload.renewalId, {
      repo: new OrderRepository(this.env.DB),
      renew: renewServer,
      getServer,
      step,
    });
  }
}
