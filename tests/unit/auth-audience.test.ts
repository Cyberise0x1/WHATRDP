import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { authAudience } from "../../src/lib/auth/audience";
import { renderCustomerOtpEmail, sendCustomerOtp } from "../../src/lib/auth/email";
import { getDatabase } from "../../src/lib/database";
import type { SqlDatabase } from "../../src/lib/storage/types";

const OTP = "913472";

let directory: string;
let db: SqlDatabase;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "rdpm-audience-"));
  process.env.DATABASE_PATH = join(directory, "fixture.db");
  db = await getDatabase();
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS staff_revocations (
        email TEXT PRIMARY KEY,
        reason TEXT,
        revoked_at TEXT NOT NULL
      )`,
    )
    .all();
});

after(async () => {
  await rm(directory, { recursive: true, force: true });
});

test("staff requires the allowlist and no revocation", async () => {
  assert.equal(await authAudience(db, "owner@example.test", "owner@example.test"), "staff");
  assert.equal(await authAudience(db, "other@example.test", "owner@example.test"), "customer");
  assert.equal(await authAudience(db, "owner@example.test", ""), "customer");
  assert.equal(await authAudience(db, "owner@example.test", undefined), "customer");
  assert.equal(await authAudience(db, undefined, "owner@example.test"), "customer");

  await db
    .prepare("INSERT INTO staff_revocations (email, reason, revoked_at) VALUES (?, ?, ?)")
    .bind("owner@example.test", "fixture", new Date().toISOString())
    .all();

  assert.equal(await authAudience(db, "Owner@Example.test", "owner@example.test"), "customer");
});

test("the customer sign-in code names the account page and no order material", () => {
  const message = renderCustomerOtpEmail(OTP, "https://whatrdp.com/");
  const body = `${message.subject}\n${message.text}\n${message.html}`;

  assert.match(message.text, new RegExp(OTP));
  assert.match(message.html ?? "", new RegExp(OTP));
  assert.match(message.subject, /sign-in code/i);
  assert.match(body, /https:\/\/whatrdp\.com\/account\/login/);
  assert.doesNotMatch(body, /\/order\//);
  assert.doesNotMatch(body, /token/i);
  assert.match(body, /expires in 10 minutes/i);
});

test("the customer link is omitted without a public base URL", () => {
  const message = renderCustomerOtpEmail(OTP);
  assert.doesNotMatch(message.text, /\/account/);
  assert.match(message.text, /Use this code to sign in to your order account/);
});

test("sending returns false and does not throw when email is unconfigured", async () => {
  let sent = 0;
  const ok = await sendCustomerOtp(
    { EMAIL_FROM: "", EMAIL: { send: async () => void sent++ } },
    "buyer@example.test",
    OTP,
  );
  assert.equal(ok, false);
  assert.equal(sent, 0);
});

test("sending returns true once the binding accepts the message", async () => {
  const captured: { to?: string; subject?: string; text?: string } = {};
  const ok = await sendCustomerOtp(
    {
      EMAIL_FROM: "WHATRDP <noreply@example.test>",
      EMAIL: {
        async send(message) {
          captured.to = message.to;
          captured.subject = message.subject;
          captured.text = message.text;
          return undefined;
        },
      },
    },
    "buyer@example.test",
    OTP,
  );
  assert.equal(ok, true);
  assert.equal(captured.to, "buyer@example.test");
  assert.match(captured.text ?? "", new RegExp(OTP));
});

test("a failing email binding is reported, never thrown", async () => {
  const ok = await sendCustomerOtp(
    {
      EMAIL_FROM: "WHATRDP <noreply@example.test>",
      EMAIL: {
        async send() {
          throw new Error("smtp down");
        },
      },
    },
    "buyer@example.test",
    OTP,
  );
  assert.equal(ok, false);
});
