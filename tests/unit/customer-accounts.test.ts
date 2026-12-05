import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { OrderRepository } from "../../src/lib/storage/repository";
import { getDatabase } from "../../src/lib/database";

let directory: string;
let repo: OrderRepository;

async function create(email: string | null) {
  return repo.create({
    planSku: "europe/1",
    os: "windows-2022",
    cycle: "MONTHLY",
    amountCents: 1599,
    email,
  });
}

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "rdpm-accounts-"));
  process.env.DATABASE_PATH = join(directory, "fixture.db");
  repo = new OrderRepository(await getDatabase());
});

beforeEach(async () => {
  await (await getDatabase()).prepare("DELETE FROM orders").all();
});

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("claiming links only unlinked orders with the verified email", async () => {
  const mine = await create("Buyer@Example.test");
  const other = await create("other@example.test");

  const claimed = await repo.claimOrdersForUser("user_1", "buyer@example.test");

  assert.deepEqual(
    claimed.results.map((row) => row.id),
    [mine.id],
  );
  assert.equal((await repo.byId(mine.id))?.user_id, "user_1");
  assert.equal((await repo.byId(other.id))?.user_id, null);
});

test("claiming is idempotent and never reassigns an order", async () => {
  const order = await create("buyer@example.test");

  await repo.claimOrdersForUser("user_1", "buyer@example.test");
  const second = await repo.claimOrdersForUser("user_2", "buyer@example.test");

  assert.deepEqual(second.results, []);
  assert.equal((await repo.byId(order.id))?.user_id, "user_1");
});

test("listing returns only that user's orders, newest first, bounded", async () => {
  const first = await create("buyer@example.test");
  const second = await create("buyer@example.test");
  const third = await create("buyer@example.test");
  await create("other@example.test");
  await repo.claimOrdersForUser("user_1", "buyer@example.test");

  const all = await repo.ordersForUser("user_1");
  assert.deepEqual(
    all.map((row) => row.id),
    [third.id, second.id, first.id],
  );
  assert.deepEqual(await repo.ordersForUser("user_2"), []);

  const limited = await repo.ordersForUser("user_1", 2);
  assert.deepEqual(
    limited.map((row) => row.id),
    [third.id, second.id],
  );
});
