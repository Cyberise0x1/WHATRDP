import { test } from "node:test";
import assert from "node:assert/strict";
import { renderStaffOtpEmail, sendStaffOtp } from "../../src/lib/auth/email";

const OTP = "482913";

test("the sign-in code appears in both bodies", () => {
  const message = renderStaffOtpEmail(OTP, "https://whatrdp.com");
  assert.match(message.text, new RegExp(OTP));
  assert.match(message.html ?? "", new RegExp(OTP));
  assert.match(message.subject, /sign-in code/i);
});

test("the message carries no order token, address or password", () => {
  const message = renderStaffOtpEmail(OTP, "https://whatrdp.com");
  const body = `${message.subject}\n${message.text}\n${message.html}`;
  // A staff code must never leak customer material if it is forwarded.
  assert.doesNotMatch(body, /password/i);
  assert.doesNotMatch(body, /\/order\//);
  assert.doesNotMatch(body, /token/i);
  assert.match(body, /expires in 10 minutes/i);
});

test("the console link is escaped and omitted without a base URL", () => {
  const withBase = renderStaffOtpEmail(OTP, "https://whatrdp.com/");
  assert.match(withBase.text, /https:\/\/whatrdp\.com\/staff\/login/);
  assert.doesNotMatch(withBase.text, /whatrdp\.com\/\/staff/);

  const withoutBase = renderStaffOtpEmail(OTP);
  assert.doesNotMatch(withoutBase.text, /Console:/);
});

test("sending returns false and does not throw when email is unconfigured", async () => {
  let sent = 0;
  const ok = await sendStaffOtp(
    { EMAIL_FROM: "", EMAIL: { send: async () => void sent++ } },
    "owner@example.test",
    OTP,
  );
  assert.equal(ok, false);
  assert.equal(sent, 0);
});

test("sending returns true once the binding accepts the message", async () => {
  const captured: { to?: string; subject?: string; text?: string } = {};
  const ok = await sendStaffOtp(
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
    "owner@example.test",
    OTP,
  );
  assert.equal(ok, true);
  assert.equal(captured.to, "owner@example.test");
  assert.match(captured.text ?? "", new RegExp(OTP));
});

test("a failing email binding is reported, never thrown", async () => {
  const ok = await sendStaffOtp(
    {
      EMAIL_FROM: "WHATRDP <noreply@example.test>",
      EMAIL: {
        async send() {
          throw new Error("smtp down");
        },
      },
    },
    "owner@example.test",
    OTP,
  );
  assert.equal(ok, false);
});
