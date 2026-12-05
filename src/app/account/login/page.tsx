import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CustomerLoginForm } from "@/components/CustomerLoginForm";
import { getCustomerSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign in — WHATRDP",
  robots: { index: false, follow: false },
};

export default async function AccountLoginPage() {
  if (await getCustomerSession()) redirect("/account");
  const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY?.trim() || undefined;
  return (
    <main className="staff-shell">
      <CustomerLoginForm turnstileSiteKey={turnstileSiteKey} />
    </main>
  );
}
