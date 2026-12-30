import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { parse as yaml } from "yaml";
import { parse as jsonc, type ParseError } from "jsonc-parser";
import {
  FULFILMENT_ENABLED,
  RENEWAL_ENABLED,
  deploymentConfig,
  hasRequiredReviewers,
  provisioningEnabled,
  renewalEnabled,
} from "../../scripts/lib/deployment";

const ids = {
  staging: "11111111-1111-4111-8111-111111111111",
  production: "22222222-2222-4222-8222-222222222222",
};
const approved = {
  DEPLOYMENT_APPROVED: "true",
  STAGING_WORKER_NAME: "rdpmonster-staging",
  STAGING_D1_DATABASE_NAME: "orders-staging",
  STAGING_D1_DATABASE_ID: ids.staging,
  PRODUCTION_WORKER_NAME: "rdpmonster-production",
  PRODUCTION_D1_DATABASE_NAME: "orders-production",
  PRODUCTION_D1_DATABASE_ID: ids.production,
};

test("deploy configuration fails closed without approval or valid separate resources", () => {
  assert.throws(() => deploymentConfig("production", {}, {}));
  assert.throws(() => deploymentConfig("unknown", approved, {}));
  assert.throws(() =>
    deploymentConfig(
      "staging",
      { ...approved, STAGING_D1_DATABASE_ID: "00000000-0000-0000-0000-000000000008" },
      {},
    ),
  );
  assert.throws(() =>
    deploymentConfig("production", { ...approved, PRODUCTION_D1_DATABASE_ID: ids.staging }, {}),
  );
  assert.throws(() =>
    deploymentConfig(
      "production",
      { ...approved, PRODUCTION_WORKER_NAME: "rdpmonster-staging" },
      {},
    ),
  );
  assert.throws(() =>
    deploymentConfig("production", { ...approved, STAGING_D1_DATABASE_ID: undefined }, {}),
  );
});

test("deployment always overrides fixture entry points and unsafe feature flags", () => {
  const config = deploymentConfig("staging", approved, {
    main: "tests/fixtures/worker-fixture.mjs",
    vars: { PROVISIONING_ENABLED: "true" },
  });
  assert.match(config.main, /custom-worker\.ts$/);
  assert.equal(config.vars.PROVISIONING_ENABLED, provisioningEnabled("staging"));
  assert.equal(config.vars.RENEWAL_ENABLED, renewalEnabled("staging"));
  assert.equal(config.d1_databases[0].database_id, ids.staging);
  assert.equal(config.name, approved.STAGING_WORKER_NAME);
  assert.deepEqual(config.workflows, [
    {
      name: "rdpmonster-staging-provision",
      binding: "PROVISION_WORKFLOW",
      class_name: "ProvisionWorkflow",
    },
    {
      name: "rdpmonster-staging-renew",
      binding: "RENEW_WORKFLOW",
      class_name: "RenewWorkflow",
    },
  ]);
  assert.deepEqual(config.triggers, { crons: ["*/5 * * * *"] });
  assert.equal(config.ratelimits[0].name, "CHECKOUT_RATE_LIMIT");
  assert.equal(config.ratelimits[0].namespace_id, "1001");
  assert.equal(config.vars.TURNSTILE_SITE_KEY, "");
  assert.equal(config.vars.EMAIL_FROM, "");
  assert.equal(config.vars.PUBLIC_BASE_URL, "");
  assert.equal(config.vars.STAFF_EMAILS, "");
  assert.equal(config.vars.BETTER_AUTH_URL, "");
  assert.equal(config.ratelimits[0].name, "CHECKOUT_RATE_LIMIT");
  assert.equal(config.ratelimits[0].simple.period, 60);
});

test("fulfilment is per environment and enabled after reviewed verification", () => {
  assert.deepEqual(FULFILMENT_ENABLED, { staging: true, production: true });
  assert.equal(deploymentConfig("production", approved, {}).vars.PROVISIONING_ENABLED, "true");

  const stagingOnly = { staging: true, production: false };
  assert.equal(provisioningEnabled("staging", stagingOnly), "true");
  assert.equal(provisioningEnabled("production", stagingOnly), "false");

  assert.equal(
    deploymentConfig("staging", approved, {}, stagingOnly).vars.PROVISIONING_ENABLED,
    "true",
  );
  assert.equal(
    deploymentConfig("production", approved, {}, stagingOnly).vars.PROVISIONING_ENABLED,
    "false",
  );
});

test("self-service renewal is enabled in both environments after staged verification", () => {
  assert.deepEqual(RENEWAL_ENABLED, { staging: true, production: true });
  assert.equal(renewalEnabled("staging"), "true");
  assert.equal(renewalEnabled("production"), "true");
  assert.equal(deploymentConfig("staging", approved, {}).vars.RENEWAL_ENABLED, "true");
  assert.equal(deploymentConfig("production", approved, {}).vars.RENEWAL_ENABLED, "true");

  const productionOff = { staging: true, production: false };
  assert.equal(
    deploymentConfig("production", approved, {}, FULFILMENT_ENABLED, productionOff).vars
      .RENEWAL_ENABLED,
    "false",
  );
});

test("production policy requires actual nonempty required-reviewer rules", () => {
  assert.equal(hasRequiredReviewers(null), false);
  assert.equal(hasRequiredReviewers({ protection_rules: [] }), false);
  assert.equal(hasRequiredReviewers({ protection_rules: [{ type: "wait_timer" }] }), false);
  assert.equal(
    hasRequiredReviewers({ protection_rules: [{ type: "required_reviewers", reviewers: [] }] }),
    false,
  );
  assert.equal(
    hasRequiredReviewers({
      protection_rules: [{ type: "required_reviewers", reviewers: [{ type: "Team" }] }],
    }),
    true,
  );
});

test("workflow YAML is valid, actions are pinned and deployment is gated", async () => {
  for (const file of await readdir(".github/workflows")) {
    const content = await readFile(`.github/workflows/${file}`, "utf8");
    const workflow = yaml(content);
    assert.ok(workflow.name && workflow.on && workflow.jobs);
    assert.equal(workflow.permissions.contents, "read");
    assert.doesNotMatch(content, /pull_request_target|secrets:\s*inherit/);
    for (const action of content.matchAll(/uses:\s*([^\s#]+)/g)) {
      assert.ok(action[1].startsWith("./") || /@[a-f0-9]{40}$/.test(action[1]), action[1]);
    }
    if (file.includes("production")) {
      assert.ok(workflow.on.workflow_dispatch);
      assert.equal(workflow.jobs.deploy.environment, "production");
      assert.match(content, /verify-production-policy/);
      const policyStep = workflow.jobs.deploy.steps.find(
        (step: { name?: string }) => step.name === "Verify required-reviewer protection exists",
      );
      assert.equal(
        policyStep.env.PRODUCTION_POLICY_READ_TOKEN,
        "${{ secrets.PRODUCTION_POLICY_READ_TOKEN }}",
      );
      assert.equal(policyStep.env.GH_TOKEN, undefined);
      assert.match(workflow.jobs.checks.if, /ENABLE_PRODUCTION_DEPLOYMENTS/);
      assert.match(workflow.jobs.checks.if, /refs\/heads\/main/);
    }
    if (file.includes("staging")) {
      assert.match(workflow.jobs.deploy.if, /head_repository\.full_name == github.repository/);
      assert.match(workflow.jobs.deploy.if, /conclusion == 'success'/);
      assert.equal(workflow.jobs.deploy.environment, "staging");
    }
  }
});

test("wrangler bindings match what the application expects", async () => {
  const errors: ParseError[] = [];
  const config = jsonc(await readFile("wrangler.jsonc", "utf8"), errors, {
    allowTrailingComma: true,
  });
  assert.deepEqual(errors, []);
  assert.equal(config.d1_databases[0].binding, "DB");
  assert.equal(config.assets.binding, "ASSETS");
  assert.match(config.main, /custom-worker\.ts$/);
  assert.equal(config.vars.PROVISIONING_ENABLED, "false");
  assert.equal(config.vars.RENEWAL_ENABLED, "false");
  assert.equal(config.vars.DEPLOYMENT_TARGET, "cloudflare-staging");
  assert.equal(config.workflows[0].binding, "PROVISION_WORKFLOW");
  assert.equal(config.workflows[0].class_name, "ProvisionWorkflow");
  assert.equal(config.workflows[0].name, "rdpmonster-local-provision");
  assert.equal(config.workflows[1].binding, "RENEW_WORKFLOW");
  assert.equal(config.workflows[1].class_name, "RenewWorkflow");
  assert.equal(config.workflows[1].name, "rdpmonster-local-renew");
  assert.deepEqual(config.triggers, { crons: ["*/5 * * * *"] });
  assert.deepEqual(config.send_email, [{ name: "EMAIL" }]);
  assert.equal(config.vars.CF_WEB_ANALYTICS_TOKEN, "");
  assert.equal(config.vars.EMAIL_FROM, "");
  assert.equal(config.vars.PUBLIC_BASE_URL, "");
  assert.equal(config.vars.STAFF_EMAILS, "");
  assert.equal(config.vars.BETTER_AUTH_URL, "");
  assert.equal(config.compatibility_date, "2026-07-01");
  assert.ok(config.compatibility_flags.includes("nodejs_compat"));
  assert.ok(config.compatibility_flags.includes("global_fetch_strictly_public"));
});

test("a custom hostname attaches a route and disables workers.dev", () => {
  const withHost = deploymentConfig(
    "production",
    { ...approved, PRODUCTION_HOSTNAME: "shop.example.com" },
    {},
  );
  assert.equal(withHost.workers_dev, false);
  assert.deepEqual(withHost.routes, [{ pattern: "shop.example.com", custom_domain: true }]);

  assert.equal(withHost.workflows[0].name, "rdpmonster-production-provision");

  const withoutHost = deploymentConfig("staging", approved, {});
  assert.equal(withoutHost.workers_dev, true);
  assert.deepEqual(withoutHost.routes, []);
  assert.equal(withoutHost.workflows[0].name, "rdpmonster-staging-provision");

  assert.throws(() =>
    deploymentConfig(
      "production",
      { ...approved, PRODUCTION_HOSTNAME: "https://bad.example.com/path" },
      {},
    ),
  );
});

test("the public Turnstile site key is carried through and limiters stay per environment", () => {
  const staging = deploymentConfig(
    "staging",
    { ...approved, TURNSTILE_SITE_KEY: "public-site-key" },
    {},
  );
  assert.equal(staging.vars.TURNSTILE_SITE_KEY, "public-site-key");
  assert.equal(staging.ratelimits[0].namespace_id, "1001");

  const production = deploymentConfig("production", { ...approved }, {});
  assert.equal(production.vars.TURNSTILE_SITE_KEY, "");
  assert.equal(production.ratelimits[0].namespace_id, "1002");
});

test("the email sender and public base URL are per environment and validated", () => {
  const staging = deploymentConfig(
    "staging",
    {
      ...approved,
      EMAIL_FROM: " WHATRDP <orders@example.test> ",
      STAGING_PUBLIC_BASE_URL: "https://staging.example.test",
    },
    {},
  );
  assert.equal(staging.vars.EMAIL_FROM, "WHATRDP <orders@example.test>");
  assert.equal(staging.vars.PUBLIC_BASE_URL, "https://staging.example.test");

  const production = deploymentConfig(
    "production",
    { ...approved, PRODUCTION_PUBLIC_BASE_URL: "https://whatrdp.com" },
    {},
  );
  assert.equal(production.vars.PUBLIC_BASE_URL, "https://whatrdp.com");
  assert.equal(production.vars.EMAIL_FROM, "");

  for (const invalid of [
    "http://whatrdp.com",
    "https://whatrdp.com/path",
    "https://whatrdp.com/",
    "not-a-url",
  ]) {
    assert.throws(() =>
      deploymentConfig("production", { ...approved, PRODUCTION_PUBLIC_BASE_URL: invalid }, {}),
    );
  }
});

test("staff console vars are normalised and validated", () => {
  const withStaff = deploymentConfig(
    "staging",
    {
      ...approved,
      STAFF_EMAILS: " Owner@Example.test , ops@example.test ",
      STAGING_BETTER_AUTH_URL: "https://staging.example.test",
    },
    {},
  );
  assert.equal(withStaff.vars.STAFF_EMAILS, "owner@example.test,ops@example.test");
  assert.equal(withStaff.vars.BETTER_AUTH_URL, "https://staging.example.test");

  // Empty stays empty: the allowlist then admits nobody (fails closed).
  assert.equal(deploymentConfig("staging", approved, {}).vars.STAFF_EMAILS, "");

  assert.throws(() =>
    deploymentConfig("staging", { ...approved, STAFF_EMAILS: "not-an-address" }, {}),
  );
  for (const invalid of [
    "http://whatrdp.com",
    "https://whatrdp.com/path",
    "https://whatrdp.com/",
    "not-a-url",
  ]) {
    assert.throws(() =>
      deploymentConfig("staging", { ...approved, STAGING_BETTER_AUTH_URL: invalid }, {}),
    );
  }
});

test("the Better Auth URL is per environment", () => {
  const staging = deploymentConfig(
    "staging",
    { ...approved, STAGING_BETTER_AUTH_URL: "https://staging.example.test" },
    {},
  );
  assert.equal(staging.vars.BETTER_AUTH_URL, "https://staging.example.test");

  const production = deploymentConfig(
    "production",
    { ...approved, PRODUCTION_BETTER_AUTH_URL: "https://whatrdp.com" },
    {},
  );
  assert.equal(production.vars.BETTER_AUTH_URL, "https://whatrdp.com");
  assert.notEqual(production.vars.BETTER_AUTH_URL, staging.vars.BETTER_AUTH_URL);

  // A value only for the other environment must not leak across.
  const stagingNoUrl = deploymentConfig(
    "staging",
    { ...approved, PRODUCTION_BETTER_AUTH_URL: "https://whatrdp.com" },
    {},
  );
  assert.equal(stagingNoUrl.vars.BETTER_AUTH_URL, "");
});
