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
  role TEXT NOT NULL DEFAULT 'staff',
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

interface SentMessage {
  to?: string;
  subject?: string;
  text?: string;
}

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
  const sent: SentMessage[] = [];
  const auth = betterAuth(
    createAuthOptions(db, {
      BETTER_AUTH_SECRET: "test-secret-0123456789-0123456789-abcdef",
      BETTER_AUTH_URL: "http://localhost:3000",
      STAFF_EMAILS: staffEmails,
      EMAIL_FROM: "WHATRDP <noreply@example.test>",
      EMAIL: {
        async send(message) {
          sent.push({ to: message.to, subject: message.subject, text: message.text });
          return undefined;
        },
      },
    }),
  );
  return { auth, db, sent };
}

function sentOtp(messages: SentMessage[]): string {
  const message = messages.at(-1);
  const match = message?.text ? /\b(\d{6})\b/.exec(message.text) : null;
  assert.ok(match, "a six-digit code is emailed");
  return match[1];
}

function storedVerificationValue(
  db: SqlDatabase & { raw: DatabaseSync },
  email: string,
): string | null {
  const row = db.raw
    .prepare("SELECT value FROM verification WHERE identifier = ?")
    .get(`sign-in-otp-${email}`) as { value: string } | undefined;
  return row ? row.value : null;
}

test("sign-in with an emailed code creates a session in the snake_case tables", async () => {
  const { auth, db, sent } = instance("hello@whatrdp.com");
  const email = "hello@whatrdp.com";

  const result = await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
  assert.deepEqual(result, { success: true });

  const code = sentOtp(sent);
  assert.match(code, /^\d{6}$/);

  const stored = storedVerificationValue(db, email);
  assert.ok(stored, "a verification row is stored");
  assert.equal(stored.includes(code), false, "the plaintext code is not stored");

  // The regression: this used to throw "table session has no column named
  // expiresAt" because the session options replaced the column mapping.
  const sessionResult = await auth.api.signInEmailOTP({ body: { email, otp: code } });
  assert.ok(sessionResult.token, "a session token is issued");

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
  const { auth, db, sent } = instance("hello@whatrdp.com");
  const email = "hello@whatrdp.com";

  await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
  const code = sentOtp(sent);
  const wrong = code === "000000" ? "111111" : "000000";

  await assert.rejects(() => auth.api.signInEmailOTP({ body: { email, otp: wrong } }));
  const sessions = db.raw.prepare("SELECT id FROM session").all() as { id: string }[];
  assert.equal(sessions.length, 0);
});

test("OTP sends are rate-limited by the Cloudflare client IP", async () => {
  const { auth } = instance("hello@whatrdp.com");
  const statuses: number[] = [];

  for (let index = 0; index < 4; index++) {
    const response = await auth.handler(
      new Request("http://localhost:3000/api/auth/email-otp/send-verification-otp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          "cf-connecting-ip": "203.0.113.42",
          "x-forwarded-for": `198.51.100.${index + 1}`,
        },
        body: JSON.stringify({ email: "buyer@example.test", type: "sign-in" }),
      }),
    );
    statuses.push(response.status);
    await response.text();
  }

  assert.deepEqual(statuses, [200, 200, 200, 429]);
});

test("unused emailOTP endpoints are disabled over HTTP", async () => {
  const { auth } = instance("hello@whatrdp.com");

  const response = await auth.handler(
    new Request("http://localhost:3000/api/auth/email-otp/request-password-reset", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "cf-connecting-ip": "203.0.113.43",
      },
      body: JSON.stringify({ email: "buyer@example.test" }),
    }),
  );

  assert.equal(response.status, 404);
});

test("the sign-in OTP send endpoint remains reachable over HTTP", async () => {
  const { auth } = instance("hello@whatrdp.com");

  const response = await auth.handler(
    new Request("http://localhost:3000/api/auth/email-otp/send-verification-otp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        "cf-connecting-ip": "203.0.113.44",
      },
      body: JSON.stringify({ email: "buyer@example.test", type: "sign-in" }),
    }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
});

test("a customer keeps the customer role despite the migration default", async () => {
  const { auth, db, sent } = instance("hello@whatrdp.com");
  const email = "buyer@example.test";

  await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
  const code = sentOtp(sent);
  await auth.api.signInEmailOTP({ body: { email, otp: code } });

  const user = db.raw.prepare("SELECT role FROM user WHERE email = ?").get(email) as
    { role: string } | undefined;
  assert.equal(user?.role, "customer");
});
