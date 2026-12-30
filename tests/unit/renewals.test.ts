import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRenewalCheckout, RenewalError } from "../../src/lib/renewals";
import { acceptVerifiedRenewalPayment } from "../../src/lib/payments";
import { OrderRepository } from "../../src/lib/storage/repository";
import { getDatabase } from "../../src/lib/database";

process.env.RDP_MONSTER_API_TOKEN = "fixture_not_a_real_token";
process.env.ZENO_API_KEY = "sk_fixture";
process.env.ZENO_BASE_URL = "https://zeno.fixture";

const catalog = {
  products: [{ slug: "windows-rdp", name: "Windows", family: "WINDOWS" }],
  regions: [{ slug: "europe", name: "Europe" }],
  resellerTier: { discountPercent: 15 },
  resellerProducts: [],
  os: [{ slug: "windows-2022", name: "Windows Server 2022", family: "WINDOWS" }],
  plans: [
    {
      sku: "europe/1",
      name: "Basic",
      product: "windows-rdp",
      region: "europe",
      tier: "CLASSIC",
      cpuCores: 2,
      ramMb: 6144,
      diskGb: 40,
      ipv4Count: 1,
      priceCents: { MONTHLY: 899, QUARTERLY: 2697 },
    },
  ],
};

let directory: string;
let repo: OrderRepository;
let zenoCalls: { body: Record<string, unknown> }[] = [];
let quoteCalls: { body: Record<string, unknown> }[] = [];
let originalFetch: typeof fetch;

function stubGateway(
  options: {
    quoteStatus?: number;
    quoteBody?: unknown;
    balanceCents?: number | null;
    totalCents?: number;
    zenoFail?: boolean;
    requireBalanceLookup?: boolean;
  } = {},
) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/account")) {
      return Response.json({
        data: {
          email: "fixture@example.com",
          balanceCents: options.balanceCents ?? 100_000,
          activeServices: 1,
          unpaidInvoices: 0,
          unpaidCents: 0,
          reseller: { tier: "bronze", discountPercent: 15, turnover30dCents: 0 },
          rateLimitPerMinute: 120,
        },
      });
    }
    if (url.includes("dashboard.rdp.monster") && method === "GET" && url.endsWith("/catalog")) {
      return Response.json({ data: catalog });
    }
    if (url.includes("dashboard.rdp.monster") && url.endsWith("/servers/srv_1/renew")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      quoteCalls.push({ body });
      if ((options.quoteStatus ?? 200) >= 400) {
        return Response.json(options.quoteBody ?? { error: "not_renewable" }, {
          status: options.quoteStatus,
        });
      }
      return Response.json({
        data: {
          cycle: body.cycle,
          priceCents: 899,
          discountCents: 899 - (options.totalCents ?? 764),
          resellerDiscountCents: 899 - (options.totalCents ?? 764),
          totalCents: options.totalCents ?? 764,
          expiresAt: "2027-01-14T11:59:30.410Z",
          ...(options.balanceCents !== null
            ? { balanceCents: options.balanceCents ?? 27_214 }
            : {}),
        },
      });
    }
    if (url.includes("zeno.fixture")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      zenoCalls.push({ body });
      if (options.zenoFail) return new Response("upstream error", { status: 500 });
      return Response.json({
        id: `ch_${zenoCalls.length}`,
        orderId: String(body.orderId),
        priceCurrency: body.priceCurrency,
        priceAmount: body.priceAmount,
        status: "OPEN",
        expiresAt: "2027-01-01T00:00:00Z",
        checkoutUrl: `https://pay.zeno.fixture/ch_${zenoCalls.length}`,
        createdAt: "2026-12-30T11:00:00Z",
        successRedirectUrl: body.successRedirectUrl ?? null,
      });
    }
    throw new Error(`Unexpected external request: ${method} ${url}`);
  }) as typeof fetch;
  void options.requireBalanceLookup;
}

async function makeActiveOrder(options: { userId?: string | null } = {}) {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
  });
  const updated = await repo.update(order.id, {
    status: "ACTIVE",
    service_id: "srv_1",
    expires_at: "2026-12-30T00:00:00Z",
  });
  if (options.userId) {
    const db = await getDatabase();
    await db
      .prepare("UPDATE orders SET user_id = ? WHERE id = ?")
      .bind(options.userId, order.id)
      .all();
    return { ...updated, user_id: options.userId };
  }
  return updated;
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "rdpm-renewals-"));
  process.env.DATABASE_PATH = join(directory, "fixture.db");
  repo = new OrderRepository(await getDatabase());
  originalFetch = globalThis.fetch;
});

beforeEach(async () => {
  zenoCalls = [];
  quoteCalls = [];
  process.env.RENEWAL_ENABLED = "true";
  delete process.env.TURNSTILE_SECRET_KEY;
  const db = await getDatabase();
  await db.prepare("DELETE FROM order_renewals").all();
  await db.prepare("DELETE FROM orders").all();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete process.env.RENEWAL_ENABLED;
});

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("renewal checkout is disabled unless the reviewed flag is on", async () => {
  delete process.env.RENEWAL_ENABLED;
  stubGateway();
  const order = await makeActiveOrder();
  await assert.rejects(
    createRenewalCheckout({ kind: "token", token: order.token }, {}),
    (error: unknown) =>
      error instanceof RenewalError &&
      error.code === "renewals_unavailable" &&
      error.status === 503,
  );
  assert.equal(zenoCalls.length, 0);
});

test("renewal requires an ACTIVE order with a linked service", async () => {
  stubGateway();
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
  });
  await assert.rejects(
    createRenewalCheckout({ kind: "token", token: order.token }, {}),
    (error: unknown) =>
      error instanceof RenewalError && error.code === "not_active" && error.status === 409,
  );
  assert.equal(quoteCalls.length, 0);
});

test("renewal creates a verified Zeno checkout for the selected term", async () => {
  stubGateway();
  const order = await makeActiveOrder();
  const result = await createRenewalCheckout(
    { kind: "token", token: order.token },
    { cycle: "QUARTERLY" },
    { origin: "https://whatrdp.test" },
  );
  assert.equal(result.existing, false);
  assert.equal(result.checkoutUrl, "https://pay.zeno.fixture/ch_1");
  assert.deepEqual(quoteCalls[0].body, { cycle: "QUARTERLY", dryRun: true });
  assert.equal(zenoCalls.length, 1);
  assert.deepEqual(zenoCalls[0].body, {
    orderId: `renewal:${result.renewalId}`,
    priceAmount: "45.99",
    priceCurrency: "USD",
    successRedirectUrl: `https://whatrdp.test/order/${order.token}?renewal=${result.renewalId}`,
  });

  const renewal = await repo.renewalById(result.renewalId);
  assert.equal(renewal?.status, "PENDING_PAYMENT");
  assert.equal(renewal?.cycle, "QUARTERLY");
  assert.equal(renewal?.amount_cents, 4599);
  assert.equal(renewal?.supplier_cost_cents, 764);
  assert.equal(renewal?.supplier_previous_expires_at, "2027-01-14T11:59:30.410Z");
  assert.equal((await repo.byId(order.id))?.expires_at, "2027-01-14T11:59:30.410Z");
});

test("a pending renewal checkout is reused without creating a second one", async () => {
  stubGateway();
  const order = await makeActiveOrder();
  const first = await createRenewalCheckout({ kind: "token", token: order.token }, {});
  const second = await createRenewalCheckout({ kind: "token", token: order.token }, {});
  assert.equal(second.existing, true);
  assert.equal(second.renewalId, first.renewalId);
  assert.equal(second.checkoutUrl, first.checkoutUrl);
  assert.equal(zenoCalls.length, 1);
});

test("a stale pending checkout is expired before a new one is created", async () => {
  stubGateway();
  const order = await makeActiveOrder();
  const first = await createRenewalCheckout({ kind: "token", token: order.token }, {});
  const db = await getDatabase();
  await db
    .prepare("UPDATE order_renewals SET checkout_expires_at = ?, updated_at = ? WHERE id = ?")
    .bind("2020-01-01T00:00:00Z", "2020-01-01T00:00:00Z", first.renewalId)
    .all();

  const second = await createRenewalCheckout({ kind: "token", token: order.token }, {});
  assert.equal(second.existing, false);
  assert.notEqual(second.renewalId, first.renewalId);
  assert.equal((await repo.renewalById(first.renewalId))?.status, "EXPIRED");
  assert.equal(zenoCalls.length, 2);
});

test("invalid cycle and unavailable plan are rejected before any quote", async () => {
  stubGateway();
  const order = await makeActiveOrder();
  await assert.rejects(
    createRenewalCheckout({ kind: "token", token: order.token }, { cycle: "WEEKLY" }),
    (error: unknown) => error instanceof RenewalError && error.code === "invalid_cycle",
  );
  assert.equal(quoteCalls.length, 0);
});

test("supplier quote failures are mapped and never create a renewal row", async () => {
  stubGateway({
    quoteStatus: 409,
    quoteBody: { error: "not_renewable", message: "not renewable" },
  });
  const order = await makeActiveOrder();
  await assert.rejects(
    createRenewalCheckout({ kind: "token", token: order.token }, {}),
    (error: unknown) =>
      error instanceof RenewalError && error.code === "not_renewable" && error.status === 409,
  );
  assert.equal((await repo.latestRenewalForOrder(order.id)) ?? null, null);
  assert.equal(zenoCalls.length, 0);
});

test("a missing supplier server cancels the order and refuses renewal", async () => {
  stubGateway({ quoteStatus: 404, quoteBody: { error: "not_found" } });
  const order = await makeActiveOrder();
  await assert.rejects(
    createRenewalCheckout({ kind: "token", token: order.token }, {}),
    (error: unknown) =>
      error instanceof RenewalError && error.code === "server_missing" && error.status === 409,
  );
  assert.equal((await repo.byId(order.id))?.status, "CANCELLED");
  assert.equal(zenoCalls.length, 0);
});

test("low supplier balance and below-cost pricing fail closed", async () => {
  stubGateway({ balanceCents: 100 });
  const order = await makeActiveOrder();
  await assert.rejects(
    createRenewalCheckout({ kind: "token", token: order.token }, {}),
    (error: unknown) =>
      error instanceof RenewalError &&
      error.code === "insufficient_supplier_balance" &&
      error.status === 503,
  );
  assert.equal(zenoCalls.length, 0);
  assert.equal((await repo.latestRenewalForOrder(order.id)) ?? null, null);

  stubGateway({ totalCents: 2000 });
  await assert.rejects(
    createRenewalCheckout({ kind: "token", token: order.token }, {}),
    (error: unknown) =>
      error instanceof RenewalError && error.code === "pricing_unavailable" && error.status === 503,
  );
  assert.equal(zenoCalls.length, 0);
});

test("the supplier balance falls back to the account endpoint when absent from the quote", async () => {
  stubGateway({ balanceCents: null });
  const order = await makeActiveOrder();
  const result = await createRenewalCheckout({ kind: "token", token: order.token }, {});
  assert.equal(result.existing, false);
});

test("an account subject can only renew an order owned by that user", async () => {
  stubGateway();
  const order = await makeActiveOrder({ userId: "user_1" });
  await assert.rejects(
    createRenewalCheckout({ kind: "account", userId: "user_2", orderId: order.id }, {}),
    (error: unknown) => error instanceof RenewalError && error.code === "not_found",
  );
  const result = await createRenewalCheckout(
    { kind: "account", userId: "user_1", orderId: order.id },
    {},
  );
  assert.equal(result.existing, false);
});

test("a gateway failure expires the pending renewal without taking payment", async () => {
  stubGateway({ zenoFail: true });
  const order = await makeActiveOrder();
  await assert.rejects(
    createRenewalCheckout({ kind: "token", token: order.token }, {}),
    (error: unknown) =>
      error instanceof RenewalError && error.code === "gateway_unavailable" && error.status === 502,
  );
  const latest = await repo.latestRenewalForOrder(order.id);
  assert.equal(latest?.status, "EXPIRED");
});

test("renewal payments validate amount, currency and checkout id and claim once", async () => {
  stubGateway();
  const order = await makeActiveOrder();
  const result = await createRenewalCheckout({ kind: "token", token: order.token }, {});
  const renewal = await repo.renewalById(result.renewalId);
  assert.ok(renewal);

  const mismatch = await acceptVerifiedRenewalPayment(repo, {
    reference: renewal.payment_reference as string,
    renewalId: renewal.id,
    orderId: `renewal:${renewal.id}`,
    amount: 100,
    currency: "USD",
    paid: true,
  });
  assert.equal(mismatch.kind, "mismatch");
  assert.equal((await repo.renewalById(renewal.id))?.status, "PENDING_PAYMENT");

  const wrongCheckout = await acceptVerifiedRenewalPayment(repo, {
    reference: renewal.payment_reference as string,
    renewalId: renewal.id,
    orderId: "1",
    amount: 1599,
    currency: "USD",
    paid: true,
  });
  assert.equal(wrongCheckout.kind, "mismatch");

  const paid = await acceptVerifiedRenewalPayment(repo, {
    reference: renewal.payment_reference as string,
    renewalId: renewal.id,
    orderId: `renewal:${renewal.id}`,
    amount: 1599,
    currency: "USD",
    paid: true,
  });
  assert.equal(paid.kind, "paid");
  assert.equal((await repo.renewalById(renewal.id))?.status, "PAID");

  const duplicate = await acceptVerifiedRenewalPayment(repo, {
    reference: renewal.payment_reference as string,
    renewalId: renewal.id,
    orderId: `renewal:${renewal.id}`,
    amount: 1599,
    currency: "USD",
    paid: true,
  });
  assert.equal(duplicate.kind, "duplicate");
});

test("a late payment for an expired renewal checkout is still claimed", async () => {
  stubGateway();
  const order = await makeActiveOrder();
  const result = await createRenewalCheckout({ kind: "token", token: order.token }, {});
  const renewal = await repo.renewalById(result.renewalId);
  assert.ok(renewal);
  await repo.updateRenewal(renewal.id, { status: "EXPIRED" });

  const paid = await acceptVerifiedRenewalPayment(repo, {
    reference: renewal.payment_reference as string,
    renewalId: renewal.id,
    orderId: `renewal:${renewal.id}`,
    amount: 1599,
    currency: "USD",
    paid: true,
  });
  assert.equal(paid.kind, "paid");
  assert.equal((await repo.renewalById(renewal.id))?.status, "PAID");
});

test("a late payment that collides with a newer active renewal goes to review", async () => {
  stubGateway();
  const order = await makeActiveOrder();
  const first = await createRenewalCheckout({ kind: "token", token: order.token }, {});
  const oldRenewal = await repo.renewalById(first.renewalId);
  assert.ok(oldRenewal);
  const db = await getDatabase();
  await db
    .prepare("UPDATE order_renewals SET checkout_expires_at = ?, updated_at = ? WHERE id = ?")
    .bind("2020-01-01T00:00:00Z", "2020-01-01T00:00:00Z", oldRenewal.id)
    .all();
  const second = await createRenewalCheckout({ kind: "token", token: order.token }, {});
  assert.notEqual(second.renewalId, oldRenewal.id);

  const paid = await acceptVerifiedRenewalPayment(repo, {
    reference: oldRenewal.payment_reference as string,
    renewalId: oldRenewal.id,
    orderId: `renewal:${oldRenewal.id}`,
    amount: 1599,
    currency: "USD",
    paid: true,
  });
  assert.equal(paid.kind, "paid");
  const stored = await repo.renewalById(oldRenewal.id);
  assert.equal(stored?.status, "REVIEW_REQUIRED");
  assert.match(stored?.error ?? "", /support review/i);
  assert.equal((await repo.renewalById(second.renewalId))?.status, "PENDING_PAYMENT");
});
