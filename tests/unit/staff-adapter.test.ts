import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { staffAdapter } from "../../src/lib/auth/adapter";
import { AUTH_SCHEMA_OPTIONS } from "../../src/lib/auth/schema";
import type { SqlDatabase, SqlStatement } from "../../src/lib/storage/types";

const AUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  role TEXT NOT NULL DEFAULT 'staff',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS verification (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

// An isolated in-memory database per test: src/lib/database.ts memoises its
// singleton, so sharing it across tests would leak rows between cases.
function memoryDatabase(): SqlDatabase {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(AUTH_SCHEMA);
  return {
    prepare(sql: string): SqlStatement {
      const statement = sqlite.prepare(sql);
      let values: (string | number | null)[] = [];
      const wrapper: SqlStatement = {
        bind(...args) {
          values = args;
          return wrapper;
        },
        async first<T>() {
          return (statement.get(...values) as T | undefined) ?? null;
        },
        async all<T>() {
          return { results: statement.all(...values) as T[] };
        },
      };
      return wrapper;
    },
  };
}

function fixture(): { adapter: ReturnType<ReturnType<typeof staffAdapter>>; db: SqlDatabase } {
  const db = memoryDatabase();
  // Better Auth calls the factory once per auth instance.
  const adapter = staffAdapter(db)(AUTH_SCHEMA_OPTIONS as never);
  return { adapter, db };
}

test("the adapter inserts and reads back a row", async () => {
  const { adapter } = fixture();
  const created = await adapter.create({
    model: "user",
    data: {
      id: "u1",
      name: "Owner",
      email: "owner@example.test",
      emailVerified: 0,
      role: "staff",
      createdAt: new Date("2026-12-02T10:00:00.000Z"),
      updatedAt: new Date("2026-12-02T10:00:00.000Z"),
    },
    forceAllowId: true,
  });
  assert.equal(created.email, "owner@example.test");

  const found = await adapter.findOne<{ id: string; email: string }>({
    model: "user",
    where: [{ field: "email", value: "owner@example.test" }],
  });
  assert.equal(found?.id, "u1");
});

test("the adapter translates operators and connectors", async () => {
  const { adapter } = fixture();
  const base = {
    name: "N",
    emailVerified: 0,
    role: "staff",
    createdAt: new Date("2026-12-02T10:00:00.000Z"),
    updatedAt: new Date("2026-12-02T10:00:00.000Z"),
  };
  await adapter.create({
    model: "user",
    data: { ...base, id: "u1", email: "a@example.test" },
    forceAllowId: true,
  });
  await adapter.create({
    model: "user",
    data: { ...base, id: "u2", email: "b@example.test" },
    forceAllowId: true,
  });

  const inSet = await adapter.findMany<{ id: string }>({
    model: "user",
    where: [{ field: "email", operator: "in", value: ["a@example.test", "b@example.test"] }],
    limit: 10,
    sortBy: { field: "id", direction: "asc" },
  });
  assert.deepEqual(
    inSet.map((row: { id: string }) => row.id),
    ["u1", "u2"],
  );

  const contains = await adapter.findMany<{ id: string }>({
    model: "user",
    where: [{ field: "email", operator: "contains", value: "b@" }],
    limit: 10,
  });
  assert.deepEqual(
    contains.map((row: { id: string }) => row.id),
    ["u2"],
  );

  const notIn = await adapter.findMany<{ id: string }>({
    model: "user",
    where: [{ field: "email", operator: "not_in", value: ["a@example.test"] }],
    limit: 10,
  });
  assert.deepEqual(
    notIn.map((row: { id: string }) => row.id),
    ["u2"],
  );
});

test("an empty IN list matches nothing rather than everything", async () => {
  const { adapter } = fixture();
  await adapter.create({
    model: "user",
    data: {
      id: "u1",
      name: "N",
      email: "a@example.test",
      emailVerified: 0,
      role: "staff",
      createdAt: new Date("2026-12-02T10:00:00.000Z"),
      updatedAt: new Date("2026-12-02T10:00:00.000Z"),
    },
    forceAllowId: true,
  });
  const rows = await adapter.findMany({
    model: "user",
    where: [{ field: "email", operator: "in", value: [] }],
    limit: 10,
  });
  assert.equal(rows.length, 0);
});

test("count, update, updateMany and delete operate on the right rows", async () => {
  const { adapter } = fixture();
  const base = {
    name: "N",
    emailVerified: 0,
    role: "staff",
    createdAt: new Date("2026-12-02T10:00:00.000Z"),
    updatedAt: new Date("2026-12-02T10:00:00.000Z"),
  };
  await adapter.create({
    model: "user",
    data: { ...base, id: "u1", email: "a@example.test" },
    forceAllowId: true,
  });
  await adapter.create({
    model: "user",
    data: { ...base, id: "u2", email: "b@example.test" },
    forceAllowId: true,
  });

  assert.equal(await adapter.count({ model: "user" }), 2);
  assert.equal(await adapter.count({ model: "user", where: [{ field: "id", value: "u1" }] }), 1);

  const updated = await adapter.update<{ role: string }>({
    model: "user",
    where: [{ field: "id", value: "u1" }],
    update: { role: "admin" },
  });
  assert.equal(updated?.role, "admin");

  const touched = await adapter.updateMany({
    model: "user",
    where: [],
    update: { name: "Renamed" },
  });
  assert.equal(touched, 2);

  const removed = await adapter.deleteMany({
    model: "user",
    where: [{ field: "id", value: "u2" }],
  });
  assert.equal(removed, 1);
  assert.equal(await adapter.count({ model: "user" }), 1);

  await adapter.delete({ model: "user", where: [{ field: "id", value: "u1" }] });
  assert.equal(await adapter.count({ model: "user" }), 0);
});

test("findMany maps sortBy schema fields to physical columns", async () => {
  const { adapter } = fixture();
  for (const [id, createdAt] of [
    ["v1", "2026-12-04T10:00:00.000Z"],
    ["v2", "2026-12-04T11:00:00.000Z"],
  ] as const) {
    await adapter.create({
      model: "verification",
      data: {
        id,
        identifier: "sign-in-otp-buyer@example.test",
        value: `${id}:0`,
        expiresAt: new Date("2026-12-04T12:00:00.000Z"),
        createdAt: new Date(createdAt),
        updatedAt: new Date(createdAt),
      },
      forceAllowId: true,
    });
  }

  const rows = await adapter.findMany<{ id: string }>({
    model: "verification",
    where: [{ field: "identifier", value: "sign-in-otp-buyer@example.test" }],
    sortBy: { field: "createdAt", direction: "desc" },
    limit: 1,
  });

  assert.deepEqual(
    rows.map((row) => row.id),
    ["v2"],
  );
});

test("a null comparison uses IS NULL, not = NULL", async () => {
  const { adapter } = fixture();
  await adapter.create({
    model: "user",
    data: {
      id: "u1",
      name: "N",
      email: "a@example.test",
      emailVerified: 0,
      image: null,
      role: "staff",
      createdAt: new Date("2026-12-02T10:00:00.000Z"),
      updatedAt: new Date("2026-12-02T10:00:00.000Z"),
    },
    forceAllowId: true,
  });
  const found = await adapter.findOne<{ id: string }>({
    model: "user",
    where: [{ field: "image", value: null }],
  });
  assert.equal(found?.id, "u1");
});
