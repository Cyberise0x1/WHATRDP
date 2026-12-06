import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth/minimal";
import { createAuthOptions } from "../../src/lib/auth";
import type { SqlDatabase, SqlStatement } from "../../src/lib/storage/types";

// The auth tables exactly as migrations/0008_staff_auth.sql create them. The
// columns are snake_case; the instance must map Better Auth's camelCase fields
// onto them, so this schema is what catches a broken mapping.
const SCHEMA = `
CREATE TABLE user (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0, image TEXT,
  role TEXT NOT NULL DEFAULT 'customer',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE session (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL, ip_address TEXT, user_agent TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE account (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL, access_token TEXT, refresh_token TEXT,
  access_token_expires_at TEXT, refresh_token_expires_at TEXT, scope TEXT,
  id_token TEXT, password TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE verification (
  id TEXT PRIMARY KEY, identifier TEXT NOT NULL, value TEXT NOT NULL,
  expires_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE staff_revocations (email TEXT PRIMARY KEY, reason TEXT, revoked_at TEXT NOT NULL);
`;

function memoryDatabase(): SqlDatabase & { raw: DatabaseSync } {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA);
  const db: SqlDatabase = {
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
  return Object.assign(db, { raw: sqlite });
}

function instance(staffEmails: string) {
  const db = memoryDatabase();
  // No EMAIL binding: the OTP send is a no-op, but the code is still stored
  // (storeOTP defaults to plain), so the test reads it straight from the table.
  const auth = betterAuth(
    createAuthOptions(db, {
      BETTER_AUTH_SECRET: "test-secret-0123456789-0123456789-abcdef",
      BETTER_AUTH_URL: "http://localhost:3000",
      STAFF_EMAILS: staffEmails,
    }),
  );
  return { auth, db };
}

function storedOtp(db: SqlDatabase & { raw: DatabaseSync }, email: string): string | null {
  const row = db.raw
    .prepare("SELECT value FROM verification WHERE identifier = ?")
    .get(`sign-in-otp-${email}`) as { value: string } | undefined;
  return row ? row.value.split(":")[0] : null;
}

test("sign-in with an emailed code creates a session in the snake_case tables", async () => {
  const { auth, db } = instance("hello@whatrdp.com");
  const email = "hello@whatrdp.com";

  const sent = await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
  assert.deepEqual(sent, { success: true });

  const code = storedOtp(db, email);
  assert.ok(code && /^\d{6}$/.test(code), "a six-digit code is stored");

  // The regression: this used to throw "table session has no column named
  // expiresAt" because the session options replaced the column mapping.
  const result = await auth.api.signInEmailOTP({ body: { email, otp: code } });
  assert.ok(result.token, "a session token is issued");

  const sessions = db.raw.prepare("SELECT user_id, expires_at FROM session").all() as {
    user_id: string;
    expires_at: string;
  }[];
  assert.equal(sessions.length, 1);
  assert.ok(sessions[0].expires_at, "expires_at is populated");

  // The staff allowlist drives the role on first create.
  const users = db.raw.prepare("SELECT email, role FROM user").all() as {
    email: string;
    role: string;
  }[];
  assert.equal(users.length, 1);
  assert.equal(users[0].email, email);
  assert.equal(users[0].role, "staff");
});

test("a wrong code is rejected and does not create a session", async () => {
  const { auth, db } = instance("hello@whatrdp.com");
  const email = "hello@whatrdp.com";

  await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
  const code = storedOtp(db, email);
  const wrong = code === "000000" ? "111111" : "000000";

  await assert.rejects(() => auth.api.signInEmailOTP({ body: { email, otp: wrong } }));
  const sessions = db.raw.prepare("SELECT id FROM session").all() as { id: string }[];
  assert.equal(sessions.length, 0);
});
