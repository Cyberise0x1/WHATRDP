// Hand-maintained Cloudflare binding types.
//
// `wrangler types` output is deliberately NOT committed: it narrows
// `process.env.PROVISIONING_ENABLED` to the literal `"false"` (TS2367 in
// src/lib/orders.ts) and imports `.open-next/worker`, which does not exist when
// `npm run typecheck` runs before the build in CI. Binding drift is guarded by
// the "wrangler bindings match" test in tests/unit/deployment.test.ts.
import type { SqlDatabase } from "./src/lib/storage/types";

declare global {
  interface ProvisionWorkflowBinding {
    create(options: { id?: string; params?: unknown }): Promise<unknown>;
  }

  interface CheckoutRateLimiter {
    limit(options: { key: string }): Promise<{ success: boolean }>;
  }

  interface EmailServiceMessage {
    from: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
  }

  interface EmailServiceBinding {
    send(message: EmailServiceMessage): Promise<unknown>;
  }

  interface CloudflareEnv {
    DB: SqlDatabase;
    PROVISION_WORKFLOW: ProvisionWorkflowBinding;
    RENEW_WORKFLOW: ProvisionWorkflowBinding;
    CHECKOUT_RATE_LIMIT?: CheckoutRateLimiter;
    EMAIL?: EmailServiceBinding;
    APP_SECRET: string;
    RDP_MONSTER_API_TOKEN: string;
    RDP_MONSTER_BASE_URL?: string;
    TURNSTILE_SITE_KEY?: string;
    // Credential delivery; absent or empty means no customer email is sent.
    EMAIL_FROM?: string;
    PUBLIC_BASE_URL?: string;
    // A runtime string, never a literal, so the 503 gate cannot be constant-folded.
    PROVISIONING_ENABLED?: string;
    // Reviewed per-environment self-service renewal gate.
    RENEWAL_ENABLED?: string;
    // Used by the backup freshness check to pick staging or production.
    DEPLOYMENT_TARGET?: string;
    // Optional generic alert webhook; absent means structured logs only.
    ALERT_WEBHOOK_URL?: string;
    // Staff console (D-050). Signing in requires membership of STAFF_EMAILS and
    // the absence of a staff_revocations row. Empty STAFF_EMAILS admits nobody.
    STAFF_EMAILS?: string;
    BETTER_AUTH_URL?: string;
    // Worker secret set out of band; never a var and never in workflow YAML.
    BETTER_AUTH_SECRET?: string;
  }
}
