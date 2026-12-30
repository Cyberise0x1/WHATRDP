import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { reconcileOrders, type ReconcileEnv } from "../../src/lib/reconcile";
import { decryptSecret, encryptSecret } from "../../src/lib/crypto";
import { OrderRepository } from "../../src/lib/storage/repository";
import { ApiError, type Server } from "../../src/lib/rdpmonster";
import type { Order, OrderStatus } from "../../src/lib/storage/types";
import { getDatabase } from "../../src/lib/database";

const SECRET = "fixture_app_secret_at_least_16";

let directory: string;
let repo: OrderRepository;
let env: ReconcileEnv;
let dispatched: string[];

function server(status: string, expiresAt: string | null = null): Server {
  return {
    id: "srv_1",
    label: "web-fixture",
    status,
    power: "on",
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

async function backdate(id: number, minutes = 60) {
  const db = await getDatabase();
  await db
    .prepare("UPDATE orders SET updated_at = ? WHERE id = ?")
    .bind(new Date(Date.now() - minutes * 60_000).toISOString(), id)
    .all();
}

async function makeOrder(status: OrderStatus, serviceId?: string): Promise<Order> {
  const order = await repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "USD",
    chargeAmountMinor: 1599,
  });
  return repo.update(order.id, {
    status,
    ...(serviceId ? { service_id: serviceId } : {}),
  });
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "rdpm-reconcile-"));
  process.env.DATABASE_PATH = join(directory, "fixture.db");
  process.env.APP_SECRET = SECRET;
  const db = await getDatabase();
  repo = new OrderRepository(db);
  env = {
    DB: db,
    PROVISIONING_ENABLED: "true",
    APP_SECRET: SECRET,
    RDP_MONSTER_API_TOKEN: "fixture_not_a_real_token",
    PROVISION_WORKFLOW: {
      create: async ({ id }: { id?: string }) => {
        dispatched.push(String(id));
      },
    },
  };
});

beforeEach(async () => {
  const db = await getDatabase();
  await db.prepare("DELETE FROM order_renewals").all();
  await db.prepare("DELETE FROM orders").all();
  dispatched = [];
});

async function backdateRenewal(id: number, minutes = 60) {
  const db = await getDatabase();
  await db
    .prepare("UPDATE order_renewals SET updated_at = ? WHERE id = ?")
    .bind(new Date(Date.now() - minutes * 60_000).toISOString(), id)
    .all();
}

async function makePaidRenewal(order: Order) {
  const renewal = await repo.createRenewal({
    orderId: order.id,
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "USD",
    chargeAmountMinor: 1599,
    supplierCostCents: 764,
    supplierPreviousExpiresAt: "2027-01-14T00:00:00.000Z",
  });
  assert.ok(renewal);
  await repo.updateRenewal(renewal.id, { payment_reference: "ch_reconcile" });
  const paid = await repo.claimRenewalPayment(renewal.id, "ch_reconcile", 1599, "USD");
  assert.ok(paid);
  return paid;
}

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("only settled work older than the cutoff is scanned", async () => {
  await makeOrder("PAID"); // fresh
  const stale = await makeOrder("PAID");
  await backdate(stale.id);

  const result = await reconcileOrders(env, { repo });
  assert.equal(result.scanned, 1);
  assert.deepEqual(dispatched, [`order-${stale.id}`]);
});

test("PAID orders are not dispatched while provisioning is disabled", async () => {
  const stale = await makeOrder("PAID");
  await backdate(stale.id);

  const result = await reconcileOrders({ ...env, PROVISIONING_ENABLED: "false" }, { repo });
  assert.equal(result.scanned, 0);
  assert.equal(result.dispatched, 0);
  assert.deepEqual(dispatched, []);
  assert.equal((await repo.byId(stale.id))?.status, "PAID");
});

test("a duplicate deterministic instance counts as dispatched", async () => {
  const stale = await makeOrder("PAID");
  await backdate(stale.id);

  const result = await reconcileOrders(
    {
      ...env,
      PROVISION_WORKFLOW: {
        create: async () => {
          throw new Error("instance already exists");
        },
      },
    },
    { repo },
  );
  assert.equal(result.dispatched, 1);
});

test("an interrupted claim without a service is marked for review, never retried", async () => {
  const stale = await makeOrder("PROVISIONING");
  await backdate(stale.id);

  const result = await reconcileOrders(env, { repo });
  assert.equal(result.reviewed, 1);
  const stored = await repo.byId(stale.id);
  assert.equal(stored?.status, "REVIEW_REQUIRED");
  assert.match(stored?.error ?? "", /reconcile/i);
});

test("a provisioning order with a service is synced, and credentials are stored once ACTIVE", async () => {
  const stale = await makeOrder("PROVISIONING", "srv_1");
  await backdate(stale.id);

  const result = await reconcileOrders(env, {
    repo,
    getServer: async () => server("ACTIVE"),
    getCredentials: async () => ({ user: "Administrator", password: "s3cret" }),
    encrypt: encryptSecret,
    deliverCredentials: () => "skipped",
  });
  assert.equal(result.synced, 1);
  const stored = await repo.byId(stale.id);
  assert.equal(stored?.status, "ACTIVE");
  assert.equal(stored?.primary_ip, "203.0.113.10");
  assert.equal(decryptSecret(stored?.password_enc ?? "", SECRET), "s3cret");
});

test("a supplier read failure leaves the order for the next run", async () => {
  const stale = await makeOrder("PROVISIONING", "srv_1");
  await backdate(stale.id);

  const result = await reconcileOrders(env, {
    repo,
    getServer: async () => {
      throw new Error("upstream unavailable");
    },
  });
  assert.equal(result.scanned, 1);
  assert.equal(result.synced, 0);
  assert.equal((await repo.byId(stale.id))?.status, "PROVISIONING");
});

test("a missing supplier service is cancelled and clears stored credentials", async () => {
  const stale = await makeOrder("PROVISIONING", "srv_missing");
  await repo.update(stale.id, {
    primary_ip: "203.0.113.10",
    username: "Administrator",
    password_enc: encryptSecret("s3cret", SECRET),
  });
  await backdate(stale.id);

  const result = await reconcileOrders(env, {
    repo,
    getServer: async () => {
      throw new ApiError("Server not found", 404, "not_found");
    },
  });
  assert.equal(result.scanned, 1);
  assert.equal(result.synced, 1);
  const stored = await repo.byId(stale.id);
  assert.equal(stored?.status, "CANCELLED");
  assert.equal(stored?.primary_ip, null);
  assert.equal(stored?.username, null);
  assert.equal(stored?.password_enc, null);
  assert.match(stored?.error ?? "", /no longer available/i);
});

test("each run is bounded by the limit", async () => {
  for (let index = 0; index < 3; index += 1) {
    const order = await makeOrder("PAID");
    await backdate(order.id, 60 + index);
  }

  const result = await reconcileOrders(env, { repo, limit: 2 });
  assert.equal(result.scanned, 2);
  assert.equal(dispatched.length, 2);
});

test("a ready order is swept for its credentials email and marked sent", async () => {
  const order = await makeOrder("ACTIVE");
  await repo.update(order.id, { email: "buyer@example.test", primary_ip: "203.0.113.10" });
  assert.ok(
    await repo.claimCredentials(order.id, "Administrator", encryptSecret("s3cret", SECRET)),
  );

  const sent: { to: string; text: string }[] = [];
  const mailEnv = {
    ...env,
    EMAIL: {
      send: async (message: { to: string; text: string }) => {
        sent.push(message);
        return {};
      },
    },
    EMAIL_FROM: "orders@example.test",
    PUBLIC_BASE_URL: "https://whatrdp.example",
  };

  const result = await reconcileOrders(mailEnv, { repo });
  assert.equal(result.emailed, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "buyer@example.test");
  assert.match(sent[0].text, /203\.0\.113\.10/);
  assert.ok((await repo.byId(order.id))?.credentials_emailed_at);

  const again = await reconcileOrders(mailEnv, { repo });
  assert.equal(again.emailed, 0);
  assert.equal(sent.length, 1);
});

test("the email sweep is inert without Email Service configuration", async () => {
  const order = await makeOrder("ACTIVE");
  await repo.update(order.id, { email: "buyer@example.test" });
  assert.ok(
    await repo.claimCredentials(order.id, "Administrator", encryptSecret("s3cret", SECRET)),
  );

  const result = await reconcileOrders(env, { repo });
  assert.equal(result.emailed, 0);
  assert.equal((await repo.byId(order.id))?.credentials_email_attempts, 0);
});

test("a provisioning sync persists the supplier expiry", async () => {
  const stale = await makeOrder("PROVISIONING", "srv_1");
  await backdate(stale.id);
  await reconcileOrders(env, {
    repo,
    getServer: async () => server("ACTIVE", "2027-02-01T00:00:00.000Z"),
    getCredentials: async () => ({ user: "Administrator", password: "s3cret" }),
    encrypt: encryptSecret,
    deliverCredentials: () => "skipped",
  });
  assert.equal((await repo.byId(stale.id))?.expires_at, "2027-02-01T00:00:00.000Z");
});

test("stale PAID renewals are dispatched only when renewal is enabled", async () => {
  const order = await makeOrder("ACTIVE", "srv_1");
  const renewal = await makePaidRenewal(order);
  await backdateRenewal(renewal.id);

  const renewDispatched: string[] = [];
  const renewEnv = {
    ...env,
    RENEWAL_ENABLED: "true",
    RENEW_WORKFLOW: {
      create: async ({ id }: { id?: string }) => {
        renewDispatched.push(String(id));
      },
    },
  };
  const result = await reconcileOrders(renewEnv, { repo });
  assert.equal(result.renewalsDispatched, 1);
  assert.deepEqual(renewDispatched, [`renewal-${renewal.id}`]);

  const disabled = await reconcileOrders(env, { repo });
  assert.equal(disabled.renewalsDispatched, 0);
});

test("stale RENEWING rows are confirmed read-only when the expiry advanced", async () => {
  const order = await makeOrder("ACTIVE", "srv_1");
  const renewal = await makePaidRenewal(order);
  assert.ok(await repo.claimRenewal(renewal.id));
  await backdateRenewal(renewal.id);

  const result = await reconcileOrders(env, {
    repo,
    getServer: async () => server("ACTIVE", "2027-02-14T00:00:00.000Z"),
  });
  assert.equal(result.renewalsConfirmed, 1);
  assert.equal((await repo.renewalById(renewal.id))?.status, "RENEWED");
  assert.equal((await repo.byId(order.id))?.expires_at, "2027-02-14T00:00:00.000Z");
});

test("a stale RENEWING row that did not advance is marked for review", async () => {
  const order = await makeOrder("ACTIVE", "srv_1");
  const renewal = await makePaidRenewal(order);
  assert.ok(await repo.claimRenewal(renewal.id));
  await backdateRenewal(renewal.id);

  const result = await reconcileOrders(env, {
    repo,
    getServer: async () => server("ACTIVE", "2027-01-14T00:00:00.000Z"),
  });
  assert.equal(result.renewalsReviewed, 1);
  const stored = await repo.renewalById(renewal.id);
  assert.equal(stored?.status, "REVIEW_REQUIRED");
  assert.match(stored?.error ?? "", /support review/i);
});

test("stale pending renewal checkouts are expired", async () => {
  const order = await makeOrder("ACTIVE", "srv_1");
  const renewal = await repo.createRenewal({
    orderId: order.id,
    cycle: "MONTHLY",
    amountCents: 1599,
    chargeCurrency: "USD",
    chargeAmountMinor: 1599,
  });
  assert.ok(renewal);
  const db = await getDatabase();
  await db
    .prepare("UPDATE order_renewals SET checkout_expires_at = ?, updated_at = ? WHERE id = ?")
    .bind("2020-01-01T00:00:00.000Z", "2020-01-01T00:00:00.000Z", renewal.id)
    .all();

  const result = await reconcileOrders(env, { repo });
  assert.equal(result.renewalsExpired, 1);
  assert.equal((await repo.renewalById(renewal.id))?.status, "EXPIRED");
});
