import Link from "next/link";
import { requireCustomerPage } from "@/lib/auth/session";
import { SignOutButton } from "@/components/SignOutButton";

export const dynamic = "force-dynamic";

export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  const customer = await requireCustomerPage();
  return (
    <div className="staff-shell">
      <header className="staff-header">
        <nav className="staff-nav" aria-label="Your account">
          <Link href="/account">Your orders</Link>
          <Link href="/">Catalogue</Link>
        </nav>
        <div className="staff-identity">
          <span title={customer.email}>{customer.email}</span>
          <SignOutButton redirectTo="/account/login" />
        </div>
      </header>
      <main className="staff-main">{children}</main>
    </div>
  );
}
