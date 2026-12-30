import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { WorkflowStep } from "cloudflare:workers";
import { runRenewFlow, RENEWAL_REVIEW_MESSAGE, type RenewEnv } from "../../src/lib/renew-flow";
import { OrderRepository } from "../../src/lib/storage/repository";
import { getDatabase } from "../../src/lib/database";
import { ApiError, type Server } from "../../src/lib/rdpmonster";
import { resetAlertThrottle } from "../../src/lib/alerts";

let directory: string;
let repo: OrderRepository;
const env: RenewEnv = {
  RENEWAL_ENABLED: "true",
  RDP_MONSTER_API_TOKEN: "fixture_not_a_real_token",
};

function immediateStep(): WorkflowStep {
  return {
    async do(...args: unknown[]) {
      const callback = args.find((arg) => typeof arg === "function") as () => Promise<unknown>;
      return callback();
    },
    async sleep() {},
    async sleepUntil() {},
  } as unknown as WorkflowStep;
}

function server(expiresAt: string | null): Server {
  return {
    id: "srv_1",
    label: "web-fixture",
    status: "ACTIVE",
    power: "RUNNING",
    product: null,
    plan: null,
    resellerProduct: null,
    region: null,
    tier: null,
    os: null,
    resources: { cpuCores: 2, ramMb: 6144, diskGb: 40, ipv4Count: 1 },
    ips: [{ id: "ip_1", address: "203.0.113.10", version: 4, primary: true }],
    cycle: "MONTHLY",
    priceCents: 899,
    autoRenew: false,
    expiresAt,
  };
}

async function makePaidRenewal(options: { withService?: boolean } = {}) {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
  });
  await repo.update(order.id, {
    status: "ACTIVE",
    service_id: options.withService === false ? null : "srv_1",
    expires_at: "2027-01-14T11:59:30.410Z",
  });
  const renewal = await repo.createRenewal({
    orderId: order.id,
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "USD",
    chargeAmountMinor: 1599,
    supplierCostCents: 764,
    supplierPreviousExpiresAt: "2027-01-14T11:59:30.410Z",
  });
  assert.ok(renewal);
  const reference = `ch_fixture_${renewal.id}`;
  await repo.updateRenewal(renewal.id, { payment_reference: reference });
  const paid = await repo.claimRenewalPayment(renewal.id, reference, 1599, "USD");
  assert.ok(paid);
  const current = await repo.byId(order.id);
  assert.ok(current);
  return { order: current, renewal: paid };
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "rdpm-renew-flow-"));
  process.env.DATABASE_PATH = join(directory, "fixture.db");
  repo = new OrderRepository(await getDatabase());
});

beforeEach(async () => {
  resetAlertThrottle();
  const db = await getDatabase();
  await db.prepare("DELETE FROM order_renewals").all();
  await db.prepare("DELETE FROM orders").all();
});

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("the renewal flow is inert while the reviewed flag is off", async () => {
  const { renewal } = await makePaidRenewal();
  let calls = 0;
  const result = await runRenewFlow({ ...env, RENEWAL_ENABLED: "false" }, renewal.id, {
    repo,
    renew: async () => {
      calls += 1;
      throw new Error("must not call");
    },
    getServer: async () => server(null),
    step: immediateStep(),
  });
  assert.equal(result, "disabled");
  assert.equal(calls, 0);
  assert.equal((await repo.renewalById(renewal.id))?.status, "PAID");
});

test("intent is claimed before the billable renew call and success stores the new expiry", async () => {
  const { order, renewal } = await makePaidRenewal();
  let statusAtCall = "";
  const result = await runRenewFlow(env, renewal.id, {
    repo,
    renew: async () => {
      statusAtCall = (await repo.renewalById(renewal.id))?.status ?? "";
      return {
        cycle: "MONTHLY",
        priceCents: 899,
        discountCents: 135,
        resellerDiscountCents: 135,
        totalCents: 764,
        expiresAt: "2027-02-14T11:59:30.410Z",
        balanceCents: 27_214,
      };
    },
    getServer: async () => server("2027-02-14T11:59:30.410Z"),
    step: immediateStep(),
  });

  assert.equal(statusAtCall, "RENEWING", "intent must be claimed before the billable call");
  assert.equal(result, "renewed");
  const stored = await repo.renewalById(renewal.id);
  assert.equal(stored?.status, "RENEWED");
  assert.equal(stored?.supplier_new_expires_at, "2027-02-14T11:59:30.410Z");
  assert.equal(stored?.supplier_total_cents, 764);
  assert.ok(stored?.completed_at);
  assert.equal((await repo.byId(order.id))?.expires_at, "2027-02-14T11:59:30.410Z");
});

test("a 409 renewal_in_progress is confirmed read-only and never renews twice", async () => {
  const { order, renewal } = await makePaidRenewal();
  let renewCalls = 0;
  let serverCalls = 0;
  const result = await runRenewFlow(env, renewal.id, {
    repo,
    renew: async () => {
      renewCalls += 1;
      throw new ApiError("Renewal in progress", 409, "renewal_in_progress");
    },
    getServer: async () => {
      serverCalls += 1;
      return server("2027-02-14T11:59:30.410Z");
    },
    step: immediateStep(),
    confirmAttempts: 2,
    confirmDelay: "0 seconds",
  });
  assert.equal(result, "renewed");
  assert.equal(renewCalls, 1);
  assert.equal(serverCalls, 1);
  assert.equal((await repo.renewalById(renewal.id))?.status, "RENEWED");
  assert.equal((await repo.byId(order.id))?.expires_at, "2027-02-14T11:59:30.410Z");
});

test("a 409 renewal_in_progress that never advances becomes review-required", async () => {
  const { renewal } = await makePaidRenewal();
  let renewCalls = 0;
  const result = await runRenewFlow(env, renewal.id, {
    repo,
    renew: async () => {
      renewCalls += 1;
      throw new ApiError("Renewal in progress", 409, "renewal_in_progress");
    },
    getServer: async () => server("2027-01-14T11:59:30.410Z"),
    step: immediateStep(),
    confirmAttempts: 2,
    confirmDelay: "0 seconds",
  });
  assert.equal(result, "review_required");
  assert.equal(renewCalls, 1);
  const stored = await repo.renewalById(renewal.id);
  assert.equal(stored?.status, "REVIEW_REQUIRED");
  assert.equal(stored?.error, RENEWAL_REVIEW_MESSAGE);
});

test("unfunded, rejected and uncertain outcomes become review-required with one call", async () => {
  const cases: { error: () => Error; expected: string }[] = [
    {
      error: () => new ApiError("insufficient balance", 402, "insufficient_balance"),
      expected: "review_required",
    },
    {
      error: () => new ApiError("not renewable", 409, "not_renewable"),
      expected: "review_required",
    },
    { error: () => new ApiError("server gone", 404, "not_found"), expected: "review_required" },
    {
      error: () => new ApiError("upstream error", 500, "server_error"),
      expected: "review_required",
    },
    { error: () => new Error("network timeout"), expected: "review_required" },
  ];

  for (const item of cases) {
    const { renewal } = await makePaidRenewal();
    let calls = 0;
    const result = await runRenewFlow(env, renewal.id, {
      repo,
      renew: async () => {
        calls += 1;
        throw item.error();
      },
      getServer: async () => server(null),
      step: immediateStep(),
    });
    assert.equal(result, item.expected);
    assert.equal(calls, 1);
    const stored = await repo.renewalById(renewal.id);
    assert.equal(stored?.status, "REVIEW_REQUIRED");
    assert.equal(stored?.error, RENEWAL_REVIEW_MESSAGE);
  }
});

test("a paid renewal whose order has no service goes to review without a supplier call", async () => {
  const { renewal } = await makePaidRenewal({ withService: false });
  let calls = 0;
  const result = await runRenewFlow(env, renewal.id, {
    repo,
    renew: async () => {
      calls += 1;
      throw new Error("must not call");
    },
    getServer: async () => server(null),
    step: immediateStep(),
  });
  assert.equal(result, "review_required");
  assert.equal(calls, 0);
  assert.equal((await repo.renewalById(renewal.id))?.status, "REVIEW_REQUIRED");
});

test("the renewal claim is conditional and cannot be won twice", async () => {
  const { renewal } = await makePaidRenewal();
  assert.ok(await repo.claimRenewal(renewal.id));
  assert.equal(await repo.claimRenewal(renewal.id), null);
});

test("every renewal Workflow step config is accepted by the engine", async () => {
  const { renewal } = await makePaidRenewal();
  const configs: { name: string; config: unknown }[] = [];
  const capturingStep = {
    async do(...args: unknown[]) {
      const callback = args.find((arg) => typeof arg === "function") as () => Promise<unknown>;
      if (args[1] && typeof args[1] === "object") {
        configs.push({ name: String(args[0]), config: args[1] });
      }
      return callback();
    },
    async sleep() {},
    async sleepUntil() {},
  } as unknown as WorkflowStep;

  await runRenewFlow(env, renewal.id, {
    repo,
    renew: async () => ({
      cycle: "MONTHLY",
      priceCents: 899,
      totalCents: 764,
      expiresAt: "2027-02-14T11:59:30.410Z",
    }),
    getServer: async () => server("2027-02-14T11:59:30.410Z"),
    step: capturingStep,
  });

  assert.ok(configs.length > 0, "the flow must configure its steps");
  for (const { name, config } of configs) {
    const retries = (config as { retries?: Record<string, unknown> }).retries;
    if (!retries) continue;
    assert.ok(Number(retries.limit) >= 1, `${name}: retries.limit must be >= 1`);
    assert.notEqual(retries.delay, undefined, `${name}: retries.delay is required`);
    assert.ok(
      ["constant", "linear", "exponential"].includes(String(retries.backoff)),
      `${name}: retries.backoff must be a valid backoff`,
    );
  }
});
