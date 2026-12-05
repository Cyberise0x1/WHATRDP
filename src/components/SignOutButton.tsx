"use client";

import { useState } from "react";

export function SignOutButton({ redirectTo = "/staff/login" }: { redirectTo?: string }) {
  const [busy, setBusy] = useState(false);

  async function signOut() {
    setBusy(true);
    try {
      await fetch("/api/auth/sign-out", { method: "POST" });
    } finally {
      window.location.assign(redirectTo);
    }
  }

  return (
    <button type="button" className="staff-signout" onClick={signOut} disabled={busy}>
      {busy ? "Signing out…" : "Sign out"}
    </button>
  );
}
