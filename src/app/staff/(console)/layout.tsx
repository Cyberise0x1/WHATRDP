import Link from "next/link";
import { requireStaffPage } from "@/lib/auth/session";
import { SignOutButton } from "@/components/SignOutButton";

export const dynamic = "force-dynamic";

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const staff = await requireStaffPage();
  return (
    <div className="staff-shell">
      <header className="staff-header">
        <nav className="staff-nav" aria-label="Operator console">
          <Link href="/staff">Overview</Link>
          <Link href="/staff/orders">Orders</Link>
          <Link href="/staff/activity">Activity</Link>
        </nav>
        <div className="staff-identity">
          <span title={staff.email}>{staff.name || staff.email}</span>
          <SignOutButton />
        </div>
      </header>
      <main className="staff-main">{children}</main>
    </div>
  );
}
