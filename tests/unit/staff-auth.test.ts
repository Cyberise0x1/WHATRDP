import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDatabase } from "../../src/lib/database";
import {
  canStaffSignIn,
  isStaffAllowed,
  isStaffRevoked,
  parseStaffEmails,
} from "../../src/lib/auth/staff";
import { toSqlValue } from "../../src/lib/auth/adapter";
import type { SqlDatabase } from "../../src/lib/storage/types";

const STAFF_SCHEMA = `
CREATE TABLE IF NOT EXISTS staff_revocations (
  email TEXT PRIMARY KEY,
  reason TEXT,
  revoked_at TEXT NOT NULL
);
`;

test("an unset or empty allowlist admits nobody", () => {
  assert.equal(isStaffAllowed("owner@example.test", undefined), false);
  assert.equal(isStaffAllowed("owner@example.test", ""), false);
  assert.equal(isStaffAllowed("owner@example.test", "   ,  "), false);
  assert.deepEqual(parseStaffEmails(""), []);
});

test("the allowlist normalises case and whitespace", () => {
  assert.deepEqual(parseStaffEmails(" Owner@Example.test , ops@example.test "), [
    "owner@example.test",
    "ops@example.test",
  ]);
  assert.equal(isStaffAllowed("OWNER@example.test", "owner@example.test"), true);
  assert.equal(isStaffAllowed("owner@example.test", "OWNER@EXAMPLE.TEST"), true);
  assert.equal(isStaffAllowed("stranger@example.test", "owner@example.test"), false);
  assert.equal(isStaffAllowed(undefined, "owner@example.test"), false);
  assert.equal(isStaffAllowed(null, "owner@example.test"), false);
});

test("a substring of an allowed address is not allowed", () => {
  assert.equal(isStaffAllowed("owner@example", "owner@example.test"), false);
  assert.equal(isStaffAllowed("n@example.test", "owner@example.test"), false);
});

test("values are coerced into what SqlStatement.bind accepts", () => {
  assert.equal(toSqlValue(true), 1);
  assert.equal(toSqlValue(false), 0);
  assert.equal(toSqlValue(undefined), null);
  assert.equal(toSqlValue(null), null);
  assert.equal(toSqlValue("text"), "text");
  assert.equal(toSqlValue(42), 42);
  const when = new Date("2026-12-02T10:00:00.000Z");
  assert.equal(toSqlValue(when), "2026-12-02T10:00:00.000Z");
  assert.equal(toSqlValue({ role: "staff" }), '{"role":"staff"}');
});

test("revocation is read from the database and fails closed on a missing row", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rdpm-staff-"));
  process.env.DATABASE_PATH = join(directory, "fixture.db");
  const db: SqlDatabase = await getDatabase();
  await db.prepare(STAFF_SCHEMA).all();
  await db.prepare("DELETE FROM staff_revocations").all();

  assert.equal(await isStaffRevoked(db, "owner@example.test"), false);
  await db
    .prepare("INSERT INTO staff_revocations (email, reason, revoked_at) VALUES (?, ?, ?)")
    .bind("owner@example.test", "offboarded", new Date().toISOString())
    .all();
  assert.equal(await isStaffRevoked(db, "OWNER@example.test"), true);
  assert.equal(await isStaffRevoked(db, undefined), false);
});

test("sign-in requires the allowlist and the absence of a revocation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rdpm-staff-"));
  process.env.DATABASE_PATH = join(directory, "fixture.db");
  const db: SqlDatabase = await getDatabase();
  await db.prepare(STAFF_SCHEMA).all();
  await db.prepare("DELETE FROM staff_revocations").all();

  const list = "owner@example.test,ops@example.test";
  assert.equal(await canStaffSignIn(db, "owner@example.test", list), true);
  assert.equal(await canStaffSignIn(db, "stranger@example.test", list), false);

  await db
    .prepare("INSERT INTO staff_revocations (email, reason, revoked_at) VALUES (?, ?, ?)")
    .bind("ops@example.test", "left the team", new Date().toISOString())
    .all();
  assert.equal(await canStaffSignIn(db, "ops@example.test", list), false);
  assert.equal(await canStaffSignIn(db, "owner@example.test", list), true);
});
