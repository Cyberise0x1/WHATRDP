import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile, mkdtemp, rm, stat } from "node:fs/promises";
import { readdirSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve } from "node:path";
import { Miniflare } from "miniflare";
import { OrderRepository } from "../../src/lib/storage/repository";
import { acceptVerifiedPayment } from "../../src/lib/payments";
import { runProvisioning } from "../../src/lib/provisioning";
import { encryptSecret, decryptSecret } from "../../src/lib/crypto";
import type { SqlDatabase, SqlStatement } from "../../src/lib/storage/types";
import type { Server } from "../../src/lib/rdpmonster";
import { SCHEMA } from "../../src/lib/storage/schema";
import { exportOrders } from "../../scripts/export-orders";

// Deliberately fake values. No test reads the reseller's real credentials.
const APP_SECRET = "fixture-only-key-never-use-for-real-data";
process.env.APP_SECRET = APP_SECRET;
const providerSecret = "fixture_provider_signing";
const zenoSigningKey = "fixture-zeno-signing-key";
const zenoSecret = `whsec_${Buffer.from(zenoSigningKey).toString("base64")}`;
let mf: Miniflare;
let repo: OrderRepository;
let db: SqlDatabase;
let externalCalls: string[] = [];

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
      priceCents: { MONTHLY: 899, ANNUALLY: 8988 },
    },
  ],
};

function options(extraBindings: Record<string, unknown> = {}) {
  const buildRoot = "generated-artifacts/worker-fixture";
  const modules = [
    { type: "ESModule" as const, path: resolve(buildRoot, "worker-fixture.js") },
    ...readdirSync(buildRoot, { recursive: true })
      .map(String)
      .filter(
        (p) =>
          p !== "worker-fixture.js" &&
          /\.(mjs|cjs|js|wasm)$/.test(p) &&
          statSync(resolve(buildRoot, p)).isFile(),
      )
      .map((p) => ({
        type: p.endsWith(".wasm")
          ? ("CompiledWasm" as const)
          : p.endsWith(".cjs")
            ? ("CommonJS" as const)
            : ("ESModule" as const),
        path: resolve(buildRoot, p),
      })),
  ];
  return {
    // Run Wrangler's final bundle, including its Node-compat require shim.
    modules,
    modulesRoot: resolve(buildRoot),
    compatibilityDate: "2026-07-01",
    compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    assets: {
      directory: resolve(".open-next/assets"),
      binding: "ASSETS",
      routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
    },
    d1Databases: { DB: "disposable-fixture-db" },
    bindings: {
      APP_SECRET,
      RDPM_WEBHOOK_SECRET: providerSecret,
      ZENO_WEBHOOK_SECRET: zenoSecret,
      RDP_MONSTER_API_TOKEN: "fixture_not_a_real_token",
      PROVISIONING_ENABLED: "false",
      DEPLOYMENT_TARGET: "cloudflare-staging",
      ...extraBindings,
    },
    outboundService: async (request: Request) => {
      const url = new URL(request.url);
      externalCalls.push(`${request.method} ${url.hostname}${url.pathname}`);
      if (url.hostname === "zeno.fixture") {
        const body = (await request.json()) as {
          orderId?: string;
          priceAmount?: string;
          priceCurrency?: string;
          successRedirectUrl?: string;
        };
        return Response.json({
          id: "ch_renew_fixture",
          orderId: body.orderId,
          priceCurrency: body.priceCurrency,
          priceAmount: body.priceAmount,
          status: "OPEN",
          expiresAt: "2026-12-30T12:00:00Z",
          checkoutUrl: "https://pay.zeno.fixture/ch_renew_fixture",
          createdAt: "2026-12-30T11:00:00Z",
          successRedirectUrl: body.successRedirectUrl ?? null,
        });
      }
      if (url.hostname === "dashboard.rdp.monster") {
        if (url.pathname.endsWith("/catalog")) return Response.json({ data: catalog });
        if (url.pathname.endsWith("/servers/srv_renew/renew")) {
          const body = (await request.json()) as { dryRun?: boolean };
          assert.equal(body.dryRun, true, "renewal checkout must quote with a dry run");
          return Response.json({
            data: {
              cycle: "MONTHLY",
              priceCents: 899,
              discountCents: 135,
              resellerDiscountCents: 135,
              totalCents: 764,
              expiresAt: "2027-03-01T00:00:00.000Z",
              balanceCents: 100_000,
            },
          });
        }
        if (url.pathname.endsWith("/servers/srv_renew")) {
          return Response.json({
            data: {
              id: "srv_renew",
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
              ips: [{ id: "ip_1", address: "192.0.2.12", version: 4, primary: true }],
              cycle: "MONTHLY",
              priceCents: 899,
              autoRenew: false,
              expiresAt: "2027-03-01T00:00:00.000Z",
            },
          });
        }
        if (url.pathname.endsWith("/servers/srv_fixture/actions")) {
          assert.equal(((await request.json()) as { action: string }).action, "credentials");
          return Response.json({
            data: { user: "Administrator", password: "fixture-server-password" },
          });
        }
        if (url.pathname.endsWith("/servers/srv_power/actions")) {
          const { action } = (await request.json()) as { action: string };
          assert.ok(["start", "reboot", "shutdown", "stop"].includes(action));
          return Response.json({ data: { id: "srv_power", action, ok: true } });
        }
        if (url.pathname.endsWith("/servers/srv_power"))
          return Response.json({
            data: {
              id: "srv_power",
              status: "ACTIVE",
              power: "RUNNING",
              ips: [{ address: "192.0.2.11", primary: true }],
            },
          });
        if (url.pathname.endsWith("/servers/srv_fixture"))
          return Response.json({
            data: {
              id: "srv_fixture",
              status: "ACTIVE",
              ips: [{ address: "192.0.2.10", primary: true }],
            },
          });
        if (url.pathname.endsWith("/servers/srv_missing"))
          return Response.json(
            { error: "not_found", message: "Server not found" },
            { status: 404 },
          );
        if (url.pathname.endsWith("/servers/srv_error"))
          return Response.json(
            { error: "server_error", message: "Upstream error" },
            { status: 500 },
          );
      }
      // No test may reach a live gateway/provider or create a paid VM.
      throw new Error(
        `Unexpected external test request: ${request.method} ${url.hostname}${url.pathname}`,
      );
    },
  };
}

async function sql<T>(statement: string, values: unknown[] = [], method = "first"): Promise<T> {
  const response = await mf.dispatchFetch("https://fixture.test/__fixture/sql", {
    method: "POST",
    body: JSON.stringify({ sql: statement, values, method }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json() as Promise<T>;
}

function httpDatabase(): SqlDatabase {
  return {
    prepare(statement) {
      let values: unknown[] = [];
      const query: SqlStatement = {
        bind(...args) {
          values = args;
          return query;
        },
        first<T>() {
          return sql<T | null>(statement, values);
        },
        all<T>() {
          return sql<{ results: T[] }>(statement, values, "all");
        },
      };
      return query;
    },
  };
}

async function makeOrder() {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
  });
  return repo.update(order.id, { payment_reference: "payment_fixture" });
}

function signedProvider(body: string, timestamp = String(Math.floor(Date.now() / 1000))) {
  return {
    "x-rdpm-timestamp": timestamp,
    "x-rdpm-signature":
      "v1=" + createHmac("sha256", providerSecret).update(`${timestamp}.${body}`).digest("hex"),
  };
}

function signedZeno(body: string, id: string, timestamp = String(Math.floor(Date.now() / 1000))) {
  return {
    "svix-id": id,
    "svix-timestamp": timestamp,
    "svix-signature":
      "v1," +
      createHmac("sha256", Buffer.from(zenoSigningKey))
        .update(`${id}.${timestamp}.${body}`)
        .digest("base64"),
  };
}

before(
  async () => {
    mf = new Miniflare(options());
    await mf.ready;
    db = httpDatabase();
    repo = new OrderRepository(db);
    for (const file of readdirSync("migrations")
      .filter((p) => p.endsWith(".sql"))
      .sort()) {
      const migration = await readFile(resolve("migrations", file), "utf8");
      for (const statement of migration
        .replace(/--[^\n]*/g, "")
        .split(";")
        .filter((s) => s.trim())) {
        await sql(statement, [], "run");
      }
    }
  },
  { timeout: 45000 },
);

beforeEach(async () => {
  await sql("DELETE FROM order_renewals", [], "run");
  await sql("DELETE FROM orders", [], "run");
  await sql("DELETE FROM power_actions", [], "run");
  externalCalls = [];
});
after(async () => {
  await mf?.dispose();
});

test("real Workers runtime serves Next.js SSR and catalogue API", async () => {
  const page = await mf.dispatchFetch("https://fixture.test/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Basic/);
  const response = await mf.dispatchFetch("https://fixture.test/api/catalog");
  assert.equal(response.status, 200);
  const body = (await response.json()) as { data: { sku: string }[] };
  assert.equal(body.data[0].sku, "europe/1");
});

// The fixture binds no ZENO_API_KEY, so checkout must fail closed even though
// CHECKOUT_AVAILABLE is on: no order, no gateway call, no supplier request.
test("checkout without a configured gateway cannot create orders or provision", async () => {
  for (const body of [
    "{",
    "null",
    JSON.stringify({ sku: 12, os: [] }),
    JSON.stringify({ sku: "europe/1", os: "windows-2022", cycle: "MONTHLY" }),
  ]) {
    const bad = await mf.dispatchFetch("https://fixture.test/api/checkout", {
      method: "POST",
      body,
    });
    assert.equal(bad.status, 503);
    assert.equal(((await bad.json()) as { error: string }).error, "payments_not_configured");
  }
  assert.equal((await repo.recent()).length, 0);
  assert.deepEqual(externalCalls, []);
});

test("parallel payment delivery has exactly one durable winner", async () => {
  const order = await makeOrder();
  const payment = {
    reference: "payment_fixture",
    paid: true,
    amount: order.amount_cents,
    currency: "USD",
    orderId: order.id,
    orderToken: order.token,
  };
  const results = await Promise.all(
    Array.from({ length: 15 }, () => acceptVerifiedPayment(repo, payment)),
  );
  assert.equal(results.filter((r) => r.kind === "paid").length, 1);
  assert.equal(results.filter((r) => r.kind === "duplicate").length, 14);
});

test("internal payment seam matches amount, currency, ownership and settlement", async () => {
  const order = await makeOrder();
  const good = {
    reference: "payment_fixture",
    paid: true,
    amount: order.amount_cents,
    currency: "USD",
    orderId: order.id,
    orderToken: order.token,
  };
  for (const patch of [
    { paid: false },
    { amount: 1 },
    { currency: "EUR" },
    { orderId: 9999 },
    { orderToken: "wrong-token" },
  ]) {
    assert.equal((await acceptVerifiedPayment(repo, { ...good, ...patch })).kind, "mismatch");
    assert.equal((await repo.byId(order.id))?.status, "PENDING_PAYMENT");
  }
  assert.equal(
    (await acceptVerifiedPayment(repo, { ...good, reference: "unknown" })).kind,
    "unknown",
  );
  assert.equal((await acceptVerifiedPayment(repo, good)).kind, "paid");
  assert.equal((await acceptVerifiedPayment(repo, good)).kind, "duplicate");
  assert.equal((await repo.byId(order.id))?.status, "PAID");
  assert.ok(!externalCalls.some((c) => c.endsWith("/servers")));
});

// Checkout only writes USD, but legacy rows may carry another charged currency.
// The claim must match that currency and amount, never the USD cost basis.
test("a legacy non-USD charge is never settled by a USD payment", async () => {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "EUR",
    chargeAmountMinor: 1475,
    fxRate: "0.9224",
  });
  await repo.update(order.id, { payment_reference: "payment_legacy" });
  const base = {
    reference: "payment_legacy",
    paid: true,
    orderId: order.id,
    orderToken: order.token,
  };
  // The USD cost basis must NOT settle a differently charged row, and neither
  // may a mismatched amount.
  assert.equal(
    (await acceptVerifiedPayment(repo, { ...base, amount: 1599, currency: "USD" })).kind,
    "mismatch",
  );
  assert.equal(
    (await acceptVerifiedPayment(repo, { ...base, amount: 1475, currency: "USD" })).kind,
    "mismatch",
  );
  assert.equal(
    (await acceptVerifiedPayment(repo, { ...base, amount: 1, currency: "EUR" })).kind,
    "mismatch",
  );
  assert.equal(
    (await acceptVerifiedPayment(repo, { ...base, amount: 1475, currency: "EUR" })).kind,
    "paid",
  );

  const response = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}`);
  const body = (await response.json()) as {
    data: { currency: string; amountMinor: number; amountCents: number };
  };
  assert.equal(body.data.currency, "EUR");
  assert.equal(body.data.amountMinor, 1475);
  assert.equal(body.data.amountCents, 1599);
});

test("a ready order with credentials is served without touching email egress", async () => {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
    email: "buyer@example.test",
  });
  await repo.update(order.id, { status: "ACTIVE", primary_ip: "192.0.2.55" });
  assert.ok(
    await repo.claimCredentials(order.id, "Administrator", encryptSecret("fixture-password")),
  );

  const response = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    data: { credentials: { user: string; password: string } };
  };
  assert.equal(body.data.credentials.user, "Administrator");
  assert.equal(body.data.credentials.password, "fixture-password");
  assert.deepEqual(externalCalls, [], "no email binding exists in the fixture");
});

test("the packaged Worker exposes allowlisted power actions only for active orders", async () => {
  const order = await makeOrder();
  await repo.update(order.id, {
    status: "ACTIVE",
    service_id: "srv_power",
    primary_ip: "192.0.2.11",
    username: "Administrator",
    password_enc: encryptSecret("fixture-password"),
  });

  const unsupported = await mf.dispatchFetch(
    `https://fixture.test/api/orders/${order.token}/actions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "delete" }),
    },
  );
  assert.equal(unsupported.status, 400);
  assert.equal(
    externalCalls.some((call) => call.includes("srv_power")),
    false,
    "an unsupported action must not reach the supplier",
  );

  const refresh = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}?sync=1`);
  assert.equal(refresh.status, 200);
  const refreshed = (await refresh.json()) as { data: { power: string } };
  assert.equal(refreshed.data.power, "RUNNING");

  const supplierGets = () =>
    externalCalls.filter((call) => call === "GET dashboard.rdp.monster/api/v1/servers/srv_power")
      .length;
  const getsBeforeCachedRead = supplierGets();
  const cached = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}?sync=1`);
  assert.equal(cached.status, 200);
  const cachedBody = (await cached.json()) as { data: { power: string } };
  assert.equal(cachedBody.data.power, "RUNNING");
  assert.equal(
    supplierGets(),
    getsBeforeCachedRead,
    "a fresh panel read must use the cached power state",
  );

  const reboot = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "reboot" }),
  });
  assert.equal(reboot.status, 200);
  const payload = (await reboot.json()) as {
    data: { status: string; power: string; credentials: { user: string } | null };
  };
  assert.equal(payload.data.status, "ACTIVE");
  assert.equal(payload.data.power, "RUNNING");
  assert.equal(payload.data.credentials?.user, "Administrator");
  assert.ok(externalCalls.includes("POST dashboard.rdp.monster/api/v1/servers/srv_power/actions"));

  const audit = await sql<{ results: { action: string; outcome: string }[] }>(
    "SELECT action, outcome FROM power_actions WHERE order_id = ?",
    [order.id],
    "all",
  );
  assert.deepEqual(audit.results, [{ action: "reboot", outcome: "sent" }]);

  const supplierActionPosts = () =>
    externalCalls.filter(
      (call) => call === "POST dashboard.rdp.monster/api/v1/servers/srv_power/actions",
    ).length;
  const postsBeforeLimited = supplierActionPosts();
  const limited = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "start" }),
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "10");
  assert.equal(
    supplierActionPosts(),
    postsBeforeLimited,
    "the cooldown must stop the supplier call",
  );

  await sql(
    "UPDATE power_actions SET created_at = ? WHERE order_id = ?",
    [new Date(Date.now() - 15_000).toISOString(), order.id],
    "run",
  );
  const started = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}/actions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "start" }),
  });
  assert.equal(started.status, 200);

  const finalAudit = await sql<{ results: { action: string; outcome: string }[] }>(
    "SELECT action, outcome FROM power_actions WHERE order_id = ? ORDER BY id",
    [order.id],
    "all",
  );
  assert.deepEqual(
    finalAudit.results.map((row) => `${row.action}:${row.outcome}`),
    ["reboot:sent", "start:sent"],
  );
});

test("parallel provisioning claims make at most one supplier creation call", async () => {
  const order = await makeOrder();
  await repo.update(order.id, { status: "PAID" });
  let creates = 0;
  const create = async (payload: Record<string, unknown>) => {
    creates++;
    assert.equal(payload.label, `web-${order.token}`);
    return { data: { id: "srv_fixture" } as Server };
  };
  await Promise.all(Array.from({ length: 15 }, () => runProvisioning(repo, order.id, create)));
  assert.equal(creates, 1);
  assert.equal((await repo.byId(order.id))?.service_id, "srv_fixture");
});

test("uncertain creation is held for review and never automatically resubmitted", async () => {
  const order = await makeOrder();
  await repo.update(order.id, { status: "PAID" });
  let attempts = 0;
  const fail = async () => {
    attempts++;
    throw new TypeError("simulated response lost after upstream charge");
  };
  await runProvisioning(repo, order.id, fail);
  await runProvisioning(repo, order.id, fail);
  assert.equal(attempts, 1);
  assert.equal((await repo.byId(order.id))?.status, "REVIEW_REQUIRED");
});

test("an interrupted durable claim cannot issue another creation request", async () => {
  const order = await makeOrder();
  await repo.update(order.id, { status: "PAID" });
  await repo.claimProvision(order.id);
  let attempts = 0;
  await runProvisioning(repo, order.id, async () => {
    attempts++;
    throw new Error("must not run");
  });
  assert.equal(attempts, 0);
});

test("encrypted source payload remains decryptable inside Workers and is not cached", async () => {
  const order = await makeOrder();
  const encrypted = encryptSecret("fixture-migration-password");
  await repo.update(order.id, {
    status: "ACTIVE",
    service_id: "srv_fixture",
    username: "Administrator",
    password_enc: encrypted,
  });
  const response = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}`);
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const body = (await response.json()) as { data: { credentials: { password: string } } };
  assert.equal(body.data.credentials.password, "fixture-migration-password");
  assert.equal((await repo.byId(order.id))?.password_enc, encrypted);
});

test("provider webhook rejects tampering/replays and fetches authoritative state", async () => {
  const order = await makeOrder();
  await repo.update(order.id, { status: "PROVISIONING", service_id: "srv_fixture" });
  const body = JSON.stringify({
    event: "server.created",
    data: { serviceId: "srv_fixture", ip: "forged-event-ip" },
  });
  const stale = await mf.dispatchFetch("https://fixture.test/api/webhooks/rdpmonster", {
    method: "POST",
    body,
    headers: signedProvider(body, "100"),
  });
  assert.equal(stale.status, 401);
  const tampered = await mf.dispatchFetch("https://fixture.test/api/webhooks/rdpmonster", {
    method: "POST",
    body: body + " ",
    headers: signedProvider(body),
  });
  assert.equal(tampered.status, 401);
  const valid = await mf.dispatchFetch("https://fixture.test/api/webhooks/rdpmonster", {
    method: "POST",
    body,
    headers: signedProvider(body),
  });
  assert.equal(valid.status, 200);
  const updated = await repo.byId(order.id);
  assert.equal(updated?.primary_ip, "192.0.2.10");
  assert.equal(updated?.status, "ACTIVE");
  assert.equal(decryptSecret(updated!.password_enc!), "fixture-server-password");
});

test("a deleted provider server cancels the order and removes credentials", async () => {
  const order = await makeOrder();
  await repo.update(order.id, {
    status: "ACTIVE",
    service_id: "srv_missing",
    primary_ip: "192.0.2.99",
    username: "Administrator",
    password_enc: encryptSecret("fixture-password"),
  });
  const body = JSON.stringify({ event: "server.deleted", data: { serviceId: "srv_missing" } });
  const response = await mf.dispatchFetch("https://fixture.test/api/webhooks/rdpmonster", {
    method: "POST",
    body,
    headers: signedProvider(body),
  });
  assert.equal(response.status, 200);

  const stored = await repo.byId(order.id);
  assert.equal(stored?.status, "CANCELLED");
  assert.equal(stored?.primary_ip, null);
  assert.equal(stored?.username, null);
  assert.equal(stored?.password_enc, null);

  const page = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}`);
  assert.equal(page.status, 200);
  const payload = (await page.json()) as { data: { status: string; credentials: unknown } };
  assert.equal(payload.data.status, "CANCELLED");
  assert.equal(payload.data.credentials, null);
});

test("a transient supplier error does not cancel a live order", async () => {
  const order = await makeOrder();
  await repo.update(order.id, {
    status: "ACTIVE",
    service_id: "srv_error",
    primary_ip: "192.0.2.99",
    username: "Administrator",
    password_enc: encryptSecret("fixture-password"),
  });
  const body = JSON.stringify({ event: "server.suspended", data: { serviceId: "srv_error" } });
  const response = await mf.dispatchFetch("https://fixture.test/api/webhooks/rdpmonster", {
    method: "POST",
    body,
    headers: signedProvider(body),
  });
  assert.equal(response.status, 200);

  const stored = await repo.byId(order.id);
  assert.equal(stored?.status, "ACTIVE");
  assert.ok(stored?.password_enc);
  assert.match(stored?.error ?? "", /status check failed/i);
});

test("provider billing events are acknowledged without touching an order", async () => {
  for (const event of ["invoice.created", "invoice.paid"]) {
    const body = JSON.stringify({ event, data: {} });
    const response = await mf.dispatchFetch("https://fixture.test/api/webhooks/rdpmonster", {
      method: "POST",
      body,
      headers: signedProvider(body),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true, ignored: event });
  }

  const failed = JSON.stringify({ event: "payment.failed", data: {} });
  const response = await mf.dispatchFetch("https://fixture.test/api/webhooks/rdpmonster", {
    method: "POST",
    body: failed,
    headers: signedProvider(failed),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true });
});

test("zeno webhook settles the charged amount and dedupes deliveries", async () => {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "USD",
    chargeAmountMinor: 1599,
  });
  await repo.update(order.id, { payment_reference: "ch_fixture" });
  const body = JSON.stringify({
    type: "checkout.completed",
    data: {
      id: "ch_fixture",
      orderId: String(order.id),
      priceCurrency: "USD",
      priceAmount: "15.99",
      paidAmount: "15.99",
      status: "COMPLETED",
      expiresAt: "x",
      checkoutUrl: "x",
      createdAt: "x",
      successRedirectUrl: null,
    },
  });
  const headers = signedZeno(body, "msg_completed");
  const first = await mf.dispatchFetch("https://fixture.test/api/webhooks/zenobank", {
    method: "POST",
    body,
    headers,
  });
  assert.equal(first.status, 200);
  assert.equal((await repo.byId(order.id))?.status, "PAID");

  // Replay of the same svix-id is acknowledged without a second claim.
  const replay = await mf.dispatchFetch("https://fixture.test/api/webhooks/zenobank", {
    method: "POST",
    body,
    headers,
  });
  assert.equal(replay.status, 200);

  const tampered = await mf.dispatchFetch("https://fixture.test/api/webhooks/zenobank", {
    method: "POST",
    body: body + " ",
    headers,
  });
  assert.equal(tampered.status, 401);
  assert.deepEqual(externalCalls, []);
});

test("zeno partial payment never settles or provisions", async () => {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "USD",
    chargeAmountMinor: 1599,
  });
  await repo.update(order.id, { payment_reference: "ch_partial" });
  const body = JSON.stringify({
    type: "checkout.partially_paid",
    data: {
      id: "ch_partial",
      orderId: String(order.id),
      priceCurrency: "USD",
      priceAmount: "15.99",
      paidAmount: "5.00",
      status: "PARTIALLY_PAID",
      expiresAt: "x",
      checkoutUrl: "x",
      createdAt: "x",
      successRedirectUrl: null,
    },
  });
  const response = await mf.dispatchFetch("https://fixture.test/api/webhooks/zenobank", {
    method: "POST",
    body,
    headers: signedZeno(body, "msg_partial"),
  });
  assert.equal(response.status, 200);
  assert.equal((await repo.byId(order.id))?.status, "PENDING_PAYMENT");
  assert.deepEqual(externalCalls, []);
});

test("unknown order links return 404 without exposing other orders", async () => {
  await makeOrder();
  assert.equal(
    (await mf.dispatchFetch("https://fixture.test/api/orders/not-a-real-token")).status,
    404,
  );
});

test("offline SQLite export round-trips through D1 without changing source or ciphertext", async () => {
  const temp = await mkdtemp(join(tmpdir(), "rdpm-source-fixture-"));
  const exportDir = await mkdtemp(resolve("generated-artifacts/export-fixture-"));
  const source = join(temp, "source-copy.db");
  const output = join(exportDir, "orders.sql");
  const native = new DatabaseSync(source);
  native.exec(SCHEMA);
  const encrypted = encryptSecret("fixture-offline-password");
  native
    .prepare(
      `INSERT INTO orders (id, token, plan_sku, os, cycle, amount_cents, status, password_enc, created_at, updated_at)
     VALUES (41, ?, 'europe/1', 'windows-2022', 'MONTHLY', 1599, 'ACTIVE', ?, ?, ?)`,
    )
    .run("fixture-export-token", encrypted, "2026-01-01", "2026-01-01");
  native.close();
  try {
    const beforeExport = await readFile(source);
    assert.equal(await exportOrders(source, output), 1);
    assert.deepEqual(await readFile(source), beforeExport);
    assert.equal((await stat(output)).mode & 0o777, 0o600);
    await assert.rejects(exportOrders(source, output), /EEXIST/);
    await assert.rejects(exportOrders(source, join(temp, "unsafe.sql")), /generated-artifacts/);
    const insert = await readFile(output, "utf8");
    await sql(insert, [], "run");
    const imported = await repo.byId(41);
    assert.equal(imported?.token, "fixture-export-token");
    assert.equal(imported?.password_enc, encrypted);
    assert.equal(decryptSecret(imported!.password_enc!), "fixture-offline-password");
    const created = await repo.create({
      planSku: "europe/1",
      os: "windows-2022",
      cycle: "MONTHLY",
      amountCents: 1599,
    });
    assert.ok(created.id > 41);
  } finally {
    await rm(temp, { recursive: true, force: true });
    await rm(exportDir, { recursive: true, force: true });
  }
});

test("public catalogue UI offers checkout when the switch is on", async () => {
  const response = await mf.dispatchFetch("https://fixture.test/");
  const html = await response.text();
  assert.match(html, />Checkout</);
  assert.doesNotMatch(html, /Payments unavailable/);
});

test("the customer-account migration links orders to a verified user", async () => {
  const columns = await sql<{ results: { name: string }[] }>(
    "PRAGMA table_info(orders)",
    [],
    "all",
  );
  assert.ok(columns.results.some((column) => column.name === "user_id"));
  assert.ok(columns.results.some((column) => column.name === "expires_at"));

  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
    email: "buyer@example.test",
  });
  const claim = await repo.claimOrdersForUser("user_fixture", "buyer@example.test");
  assert.deepEqual(
    claim.results.map((row) => row.id),
    [order.id],
  );
  assert.equal((await repo.byId(order.id))?.user_id, "user_fixture");
});

test("renewal checkout route creates a pending renewal and hosted checkout", async () => {
  const renewalMf = new Miniflare(
    options({
      RENEWAL_ENABLED: "true",
      ZENO_API_KEY: "sk_fixture",
      ZENO_BASE_URL: "https://zeno.fixture",
    }),
  );
  await renewalMf.ready;
  const run = async (statement: string, values: unknown[] = [], method = "run") => {
    const response = await renewalMf.dispatchFetch("https://fixture.test/__fixture/sql", {
      method: "POST",
      body: JSON.stringify({ sql: statement, values, method }),
    });
    assert.equal(response.status, 200);
    return response.json() as Promise<{ results?: Record<string, unknown>[] }>;
  };
  try {
    for (const file of readdirSync("migrations")
      .filter((p) => p.endsWith(".sql"))
      .sort()) {
      const migration = await readFile(resolve("migrations", file), "utf8");
      for (const statement of migration
        .replace(/--[^\n]*/g, "")
        .split(";")
        .filter((s) => s.trim())) {
        await run(statement);
      }
    }

    const now = new Date().toISOString();
    await run(
      `INSERT INTO orders (token, plan_sku, os, cycle, amount_cents, status, service_id, created_at, updated_at, currency, charge_currency, charge_amount_minor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "renew-token",
        "europe/1",
        "windows-2022",
        "MONTHLY",
        1599,
        "ACTIVE",
        "srv_renew",
        now,
        now,
        "USD",
        "USD",
        1599,
      ],
    );

    const response = await renewalMf.dispatchFetch(
      "https://fixture.test/api/orders/renew-token/renewals",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cycle: "MONTHLY" }),
      },
    );
    assert.equal(response.status, 201);
    const payload = (await response.json()) as { data: { checkoutUrl: string } };
    assert.equal(payload.data.checkoutUrl, "https://pay.zeno.fixture/ch_renew_fixture");

    const rows = await run(
      "SELECT status, amount_cents, payment_reference, cycle FROM order_renewals",
      [],
      "all",
    );
    assert.equal(rows.results?.length, 1);
    assert.equal(rows.results?.[0].status, "PENDING_PAYMENT");
    assert.equal(rows.results?.[0].amount_cents, 1599);
    assert.equal(rows.results?.[0].payment_reference, "ch_renew_fixture");
    assert.equal(rows.results?.[0].cycle, "MONTHLY");
  } finally {
    await renewalMf.dispose();
  }
});

test("zeno webhook settles a renewal once and rejects a mismatched amount", async () => {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
  });
  await repo.update(order.id, { status: "ACTIVE", service_id: "srv_renew" });
  const renewal = await repo.createRenewal({
    orderId: order.id,
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "USD",
    chargeAmountMinor: 1599,
    supplierCostCents: 764,
    supplierPreviousExpiresAt: "2027-03-01T00:00:00.000Z",
  });
  assert.ok(renewal);
  await repo.updateRenewal(renewal.id, { payment_reference: "ch_renew_fixture" });

  const body = JSON.stringify({
    type: "checkout.completed",
    data: {
      id: "ch_renew_fixture",
      orderId: `renewal:${renewal.id}`,
      priceCurrency: "USD",
      priceAmount: "15.99",
      paidAmount: "15.99",
      status: "COMPLETED",
      expiresAt: "x",
      checkoutUrl: "x",
      createdAt: "x",
      successRedirectUrl: null,
    },
  });
  const headers = signedZeno(body, "msg_renew_completed");
  const first = await mf.dispatchFetch("https://fixture.test/api/webhooks/zenobank", {
    method: "POST",
    body,
    headers,
  });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { received: true, result: "paid" });
  assert.equal((await repo.renewalById(renewal.id))?.status, "PAID");

  const replay = await mf.dispatchFetch("https://fixture.test/api/webhooks/zenobank", {
    method: "POST",
    body,
    headers,
  });
  assert.equal(replay.status, 200);
  assert.equal(((await replay.json()) as { duplicate?: boolean }).duplicate, true);
  assert.equal((await repo.renewalById(renewal.id))?.status, "PAID");
  assert.deepEqual(externalCalls, []);

  const badOrder = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
  });
  await repo.update(badOrder.id, { status: "ACTIVE", service_id: "srv_renew" });
  const badRenewal = await repo.createRenewal({
    orderId: badOrder.id,
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "USD",
    chargeAmountMinor: 1599,
  });
  assert.ok(badRenewal);
  await repo.updateRenewal(badRenewal.id, { payment_reference: "ch_renew_bad" });
  const badBody = JSON.stringify({
    type: "checkout.completed",
    data: {
      id: "ch_renew_bad",
      orderId: `renewal:${badRenewal.id}`,
      priceCurrency: "USD",
      priceAmount: "20.00",
      paidAmount: "20.00",
      status: "COMPLETED",
      expiresAt: "x",
      checkoutUrl: "x",
      createdAt: "x",
      successRedirectUrl: null,
    },
  });
  const badResponse = await mf.dispatchFetch("https://fixture.test/api/webhooks/zenobank", {
    method: "POST",
    body: badBody,
    headers: signedZeno(badBody, "msg_renew_bad"),
  });
  assert.equal(badResponse.status, 200);
  assert.equal(((await badResponse.json()) as { result?: string }).result, "mismatch");
  assert.equal((await repo.renewalById(badRenewal.id))?.status, "PENDING_PAYMENT");
});

test("the account renewal route requires a customer session", async () => {
  const response = await mf.dispatchFetch("https://fixture.test/api/account/orders/1/renewals", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cycle: "MONTHLY" }),
  });
  assert.equal(response.status, 401);
  assert.equal(((await response.json()) as { error: string }).error, "unauthorized");
  assert.deepEqual(externalCalls, []);
});

test("order API exposes expiry and latest renewal state", async () => {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
  });
  await repo.update(order.id, {
    status: "ACTIVE",
    expires_at: "2027-03-01T00:00:00.000Z",
  });
  const renewal = await repo.createRenewal({
    orderId: order.id,
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "USD",
    chargeAmountMinor: 1599,
  });
  assert.ok(renewal);

  const response = await mf.dispatchFetch(`https://fixture.test/api/orders/${order.token}`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    data: { expiresAt: string | null; renewal: { status: string } | null };
  };
  assert.equal(body.data.expiresAt, "2027-03-01T00:00:00.000Z");
  assert.equal(body.data.renewal?.status, "PENDING_PAYMENT");
});
