"use client";

import { useEffect, useState } from "react";
import { loadTurnstileScript, turnstileApi } from "@/lib/turnstile-client";

type Stage = "email" | "code";

interface Props {
  idPrefix: string;
  title: string;
  emailLabel: string;
  redirectTo: string;
  turnstileSiteKey?: string;
}

export function EmailCodeForm({
  idPrefix,
  title,
  emailLabel,
  redirectTo,
  turnstileSiteKey,
}: Props) {
  const [stage, setStage] = useState<Stage>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (turnstileSiteKey) loadTurnstileScript();
  }, [turnstileSiteKey]);

  async function requestCode(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);

    const turnstileToken = turnstileSiteKey ? turnstileApi()?.getResponse() : undefined;
    if (turnstileSiteKey && !turnstileToken) {
      setError("Complete the human verification challenge, then try again.");
      setBusy(false);
      return;
    }

    try {
      const response = await fetch("/api/auth/email-otp/send-verification-otp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(turnstileToken ? { "x-turnstile-token": turnstileToken } : {}),
        },
        body: JSON.stringify({ email: email.trim(), type: "sign-in" }),
      });
      turnstileApi()?.reset();
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        if (payload?.error === "turnstile_required" || payload?.error === "turnstile_failed") {
          setError("Human verification failed. Try again.");
          return;
        }
        throw new Error("request failed");
      }
      // The server answers the same way whether or not the address can sign in.
      setStage("code");
      setNotice("If that address can sign in, a code is on its way.");
    } catch {
      setError("Could not request a code. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/sign-in/email-otp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim(), otp: code.trim() }),
      });
      if (!response.ok) {
        setError("That code is not valid. Request a new one if it has expired.");
        return;
      }
      window.location.assign(redirectTo);
    } catch {
      setError("Could not verify the code. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="staff-login">
      <p className="staff-login-title">{title}</p>
      {stage === "email" ? (
        <form onSubmit={requestCode}>
          <label htmlFor={`${idPrefix}-email`}>{emailLabel}</label>
          <input
            id={`${idPrefix}-email`}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={busy}
          />
          {turnstileSiteKey ? (
            <div className="cf-turnstile" data-sitekey={turnstileSiteKey} data-theme="dark" />
          ) : null}
          <button type="submit" disabled={busy || email.trim().length === 0}>
            {busy ? "Sending…" : "Send code"}
          </button>
        </form>
      ) : (
        <form onSubmit={submitCode}>
          <label htmlFor={`${idPrefix}-code`}>6-digit code</label>
          <input
            id={`${idPrefix}-code`}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
            disabled={busy}
          />
          <button type="submit" disabled={busy || code.length !== 6}>
            {busy ? "Verifying…" : "Sign in"}
          </button>
          <button
            type="button"
            className="staff-login-secondary"
            onClick={() => {
              setStage("email");
              setCode("");
              setNotice(null);
            }}
            disabled={busy}
          >
            Use a different email
          </button>
        </form>
      )}
      {notice && <p className="staff-login-notice">{notice}</p>}
      {error && (
        <p className="staff-login-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
