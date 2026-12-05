// Audience classification for the shared Better Auth instance (D-051). Staff is
// the allowlisted, non-revoked address; every other verified address is a
// customer. Authorization is applied per surface, never inferred from this value
// alone.
import type { SqlDatabase } from "@/lib/storage/types";
import { canStaffSignIn } from "./staff";

export type AuthAudience = "staff" | "customer";

export async function authAudience(
  db: SqlDatabase,
  email: string | undefined | null,
  staffEmails: string | undefined,
): Promise<AuthAudience> {
  return (await canStaffSignIn(db, email, staffEmails)) ? "staff" : "customer";
}
