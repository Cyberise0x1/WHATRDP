// Server-side session gates. Middleware only checks that a cookie exists; these
// helpers are the authoritative checks against the database.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getDatabase } from "@/lib/database";
import { getAuth } from "./index";
import { canStaffSignIn } from "./staff";

export interface StaffSession {
  userId: string;
  email: string;
  name: string;
  role: string;
}

export interface CustomerSession {
  userId: string;
  email: string;
  name: string;
}

async function sessionUser() {
  const auth = await getAuth();
  const session = await auth.api.getSession({ headers: await headers() });
  return session?.user ?? null;
}

/**
 * Staff identity requires both a valid session and current access: membership
 * of STAFF_EMAILS and no staff_revocations row. A customer session shares the
 * same cookie, so "a session exists" is never enough for the console.
 */
export async function getStaffSession(): Promise<StaffSession | null> {
  const user = await sessionUser();
  if (!user) return null;
  const { env } = await getCloudflareContext({ async: true });
  const db = await getDatabase();
  if (!(await canStaffSignIn(db, user.email, env.STAFF_EMAILS))) return null;
  return {
    userId: user.id,
    email: user.email,
    name: user.name,
    // The role column is informational; treat anything unexpected as plain staff.
    role: (user as { role?: string }).role ?? "staff",
  };
}

/** Any valid session can use the optional customer account. */
export async function getCustomerSession(): Promise<CustomerSession | null> {
  const user = await sessionUser();
  if (!user) return null;
  return { userId: user.id, email: user.email, name: user.name };
}

export async function requireStaffPage(): Promise<StaffSession> {
  const session = await getStaffSession();
  if (!session) redirect("/staff/login");
  return session;
}

export async function requireCustomerPage(): Promise<CustomerSession> {
  const session = await getCustomerSession();
  if (!session) redirect("/account/login");
  return session;
}

export class NotStaffError extends Error {
  constructor() {
    super("Not signed in as staff");
    this.name = "NotStaffError";
  }
}

/** For route handlers: throws NotStaffError, which callers map to a 401. */
export async function requireStaff(): Promise<StaffSession> {
  const session = await getStaffSession();
  if (!session) throw new NotStaffError();
  return session;
}
