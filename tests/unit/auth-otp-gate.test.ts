import { test } from "node:test";
import assert from "node:assert/strict";
import { gateOtpSend } from "../../src/lib/auth/otp-gate";

const SECRET = "turnstile-secret";

function sendRequest(
  options: {
    email?: string;
    headers?: Record<string, string>;
    path?: string;
  } = {},
): Request {
  return new Request(
    `https://whatrdp.test${options.path ?? "/api/auth/email-otp/send-verification-otp"}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://whatrdp.test",
        ...options.headers,
      },
      body: JSON.stringify({ email: options.email ?? "buyer@example.test", type: "sign-in" }),
    },
  );
}

test("a staff-looking address gets the same challenge as any other address", async () => {
  const staff = await gateOtpSend(sendRequest({ email: "hello@whatrdp.com" }), SECRET);
  const customer = await gateOtpSend(sendRequest({ email: "buyer@example.test" }), SECRET);

  assert.equal(staff?.status, 403);
  assert.equal(customer?.status, 403);
  const staffBody = await staff?.json();
  const customerBody = await customer?.json();
  assert.deepEqual(staffBody, customerBody);
  assert.equal(staffBody?.error, "turnstile_required");
});

test("without a configured secret the gate is inactive", async () => {
  const request = sendRequest();
  assert.equal(await gateOtpSend(request, undefined), null);
  assert.equal(await gateOtpSend(request, ""), null);
  assert.equal(await gateOtpSend(request, "   "), null);
});

test("other methods and paths are left to Better Auth", async () => {
  const get = new Request("https://whatrdp.test/api/auth/email-otp/send-verification-otp", {
    method: "GET",
  });
  assert.equal(await gateOtpSend(get, SECRET), null);
  assert.equal(
    await gateOtpSend(sendRequest({ path: "/api/auth/sign-in/email-otp" }), SECRET),
    null,
  );
});

test("an invalid token is rejected", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    Response.json({
      success: false,
      "error-codes": ["invalid-input-response"],
    })) as typeof fetch;

  try {
    const response = await gateOtpSend(
      sendRequest({ headers: { "x-turnstile-token": "bad", "cf-connecting-ip": "203.0.113.9" } }),
      SECRET,
    );
    assert.equal(response?.status, 403);
    assert.equal((await response?.json())?.error, "turnstile_failed");
  } finally {
    globalThis.fetch = original;
  }
});

test("a valid token passes and forwards the Cloudflare client IP", async () => {
  const original = globalThis.fetch;
  let captured = { url: "", body: "" };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured = { url: String(input), body: String(init?.body ?? "") };
    return Response.json({ success: true });
  }) as typeof fetch;

  try {
    const request = sendRequest({
      headers: {
        "x-turnstile-token": "good",
        "cf-connecting-ip": "203.0.113.9",
        "x-forwarded-for": "198.51.100.1",
      },
    });
    assert.equal(await gateOtpSend(request, SECRET), null);
    assert.match(captured.url, /siteverify/);
    const params = new URLSearchParams(captured.body);
    assert.equal(params.get("secret"), SECRET);
    assert.equal(params.get("response"), "good");
    assert.equal(params.get("remoteip"), "203.0.113.9");
  } finally {
    globalThis.fetch = original;
  }
});
