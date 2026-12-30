import { resolve } from "node:path";

export type Environment = "staging" | "production";
type Variables = Record<string, string | undefined>;

// The only place fulfilment is enabled. Staging was verified with one real order
// (2026-11-02); production is enabled in the same reviewed change that removed
// the D-024 checkout guard (D-032). Changing an entry is a reviewed code change,
// never configuration (D-019/D-026).
export const FULFILMENT_ENABLED: Record<Environment, boolean> = {
  staging: true,
  production: true,
};

// Self-service renewal is a separate reviewed switch. Staging led the rollout;
// production was enabled in a later reviewed change after staging verification.
export const RENEWAL_ENABLED: Record<Environment, boolean> = {
  staging: true,
  production: true,
};

export function provisioningEnabled(
  environment: Environment,
  flags: Record<Environment, boolean> = FULFILMENT_ENABLED,
): "true" | "false" {
  return flags[environment] ? "true" : "false";
}

export function renewalEnabled(
  environment: Environment,
  flags: Record<Environment, boolean> = RENEWAL_ENABLED,
): "true" | "false" {
  return flags[environment] ? "true" : "false";
}

export function deploymentConfig(
  target: string,
  vars: Variables,
  base: Record<string, unknown>,
  fulfilment: Record<Environment, boolean> = FULFILMENT_ENABLED,
  renewals: Record<Environment, boolean> = RENEWAL_ENABLED,
) {
  if (target !== "staging" && target !== "production")
    throw new Error("Unknown deployment environment");
  if (vars.DEPLOYMENT_APPROVED !== "true") throw new Error("Deployment is not approved");
  const environment: Environment = target;
  const prefix = environment.toUpperCase();
  const name = vars[`${prefix}_WORKER_NAME`] ?? "";
  const id = vars[`${prefix}_D1_DATABASE_ID`] ?? "";
  const databaseName = vars[`${prefix}_D1_DATABASE_NAME`] ?? "";
  if (
    !new RegExp(`^[a-z0-9-]+-${environment}$`).test(name) ||
    !new RegExp(`^[a-z0-9-]+-${environment}$`).test(databaseName)
  ) {
    throw new Error("Worker and database names must identify the chosen environment");
  }
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) || id.startsWith("00000000-")) {
    throw new Error("An approved, non-placeholder D1 database ID is required");
  }
  const other = vars[`${environment === "staging" ? "PRODUCTION" : "STAGING"}_D1_DATABASE_ID`];
  if (other === id || (environment === "production" && !other)) {
    throw new Error("Staging and production require different databases");
  }
  const hostname = vars[`${prefix}_HOSTNAME`]?.trim();
  if (
    hostname &&
    !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(hostname)
  ) {
    throw new Error("An approved custom hostname must be a bare DNS name");
  }
  const publicBaseUrl = vars[`${prefix}_PUBLIC_BASE_URL`]?.trim() ?? "";
  if (publicBaseUrl) {
    let parsed: URL;
    try {
      parsed = new URL(publicBaseUrl);
    } catch {
      throw new Error("An approved public base URL must be a bare https:// origin");
    }
    if (parsed.protocol !== "https:" || parsed.origin !== publicBaseUrl) {
      throw new Error("An approved public base URL must be a bare https:// origin");
    }
  }
  const betterAuthUrl = vars[`${prefix}_BETTER_AUTH_URL`]?.trim() ?? "";
  if (betterAuthUrl) {
    let parsed: URL;
    try {
      parsed = new URL(betterAuthUrl);
    } catch {
      throw new Error("BETTER_AUTH_URL must be a bare https:// origin");
    }
    if (parsed.protocol !== "https:" || parsed.origin !== betterAuthUrl) {
      throw new Error("BETTER_AUTH_URL must be a bare https:// origin");
    }
  }
  // Fail closed: an entry that is not an address must not silently grant access,
  // and an unparseable list would be worse than an empty one.
  const staffEmails = (vars.STAFF_EMAILS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  const invalidStaff = staffEmails.filter((email) => !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email));
  if (invalidStaff.length) throw new Error("STAFF_EMAILS must contain bare email addresses");
  return {
    ...base,
    name,
    // The custom entry re-exports the generated fetch handler and adds the
    // provisioning Workflow class.
    main: resolve("custom-worker.ts"),
    assets: { directory: resolve(".open-next/assets"), binding: "ASSETS" },
    d1_databases: [
      {
        binding: "DB",
        database_name: databaseName,
        database_id: id,
        migrations_dir: resolve("migrations"),
      },
    ],
    // Per-IP checkout limiter; environment-specific namespaces so one environment
    // cannot consume the other's budget.
    ratelimits: [
      {
        name: "CHECKOUT_RATE_LIMIT",
        namespace_id: environment === "staging" ? "1001" : "1002",
        simple: { limit: 5, period: 60 },
      },
    ],
    // Bounded reconciliation of stuck PAID/PROVISIONING orders every five minutes.
    triggers: { crons: ["*/5 * * * *"] },
    // Per-environment Workflows; the classes are exported from custom-worker.ts.
    workflows: [
      {
        name: `${name}-provision`,
        binding: "PROVISION_WORKFLOW",
        class_name: "ProvisionWorkflow",
      },
      {
        name: `${name}-renew`,
        binding: "RENEW_WORKFLOW",
        class_name: "RenewWorkflow",
      },
    ],
    vars: {
      PROVISIONING_ENABLED: provisioningEnabled(environment, fulfilment),
      RENEWAL_ENABLED: renewalEnabled(environment, renewals),
      DEPLOYMENT_TARGET: `cloudflare-${environment}`,
      // Public site key; the secret is a Worker secret set out of band.
      TURNSTILE_SITE_KEY: vars.TURNSTILE_SITE_KEY?.trim() ?? "",
      // Public Cloudflare Web Analytics site token; empty disables the beacon.
      CF_WEB_ANALYTICS_TOKEN: vars.CF_WEB_ANALYTICS_TOKEN?.trim() ?? "",
      // Cloudflare Email Service sender and the origin used in order links.
      EMAIL_FROM: vars.EMAIL_FROM?.trim() ?? "",
      PUBLIC_BASE_URL: publicBaseUrl,
      // Staff console. Grants are deploy-time; revocations are database rows.
      STAFF_EMAILS: staffEmails.join(","),
      BETTER_AUTH_URL: betterAuthUrl,
    },
    // A configured hostname becomes a custom domain and the public
    // *.workers.dev route is disabled. Without one, the Worker stays on
    // workers.dev only (preview) — production should always set a hostname.
    workers_dev: !hostname,
    routes: hostname ? [{ pattern: hostname, custom_domain: true }] : [],
  };
}

export function hasRequiredReviewers(environment: unknown): boolean {
  if (!environment || typeof environment !== "object") return false;
  const rules = (environment as { protection_rules?: unknown }).protection_rules;
  return (
    Array.isArray(rules) &&
    rules.some(
      (rule) =>
        rule?.type === "required_reviewers" &&
        Array.isArray(rule.reviewers) &&
        rule.reviewers.length > 0,
    )
  );
}
