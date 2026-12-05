// Staff access rules. Granting is a reviewed deploy-time variable; revoking is a
// live database row. Both must agree for a sign-in to be accepted.
import type { SqlDatabase } from "@/lib/storage/types";

export const STAFF_EMAILS_VAR = "STAFF_EMAILS";

/** Splits the comma-separated allowlist into normalised addresses. */
export function parseStaffEmails(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

/**
 * Fails closed: an unset or empty allowlist admits nobody. That is deliberate —
 * a misconfigured deploy should lock staff out, never open the console.
 */
export function isStaffAllowed(
  email: string | undefined | null,
  rawList: string | undefined,
): boolean {
  const address = email?.trim().toLowerCase();
  if (!address) return false;
  const allowed = parseStaffEmails(rawList);
  if (allowed.length === 0) return false;
  return allowed.includes(address);
}

/** A revocation row removes access that the allowlist would otherwise grant. */
export async function isStaffRevoked(
  db: SqlDatabase,
  email: string | undefined | null,
): Promise<boolean> {
  const address = email?.trim().toLowerCase();
  if (!address) return false;
  const row = await db
    .prepare("SELECT email FROM staff_revocations WHERE email = ?")
    .bind(address)
    .first<{ email: string }>();
  return row !== null;
}

/** Combined gate used by the sign-in hooks. */
export async function canStaffSignIn(
  db: SqlDatabase,
  email: string | undefined | null,
  rawList: string | undefined,
): Promise<boolean> {
  if (!isStaffAllowed(email, rawList)) return false;
  return !(await isStaffRevoked(db, email));
}
