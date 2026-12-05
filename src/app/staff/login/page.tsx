import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { StaffLoginForm } from "@/components/StaffLoginForm";
import { getStaffSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Staff sign-in — WHATRDP",
  robots: { index: false, follow: false },
};

export default async function StaffLoginPage() {
  // Already signed in: skip the form.
  if (await getStaffSession()) redirect("/staff");
  return (
    <main className="staff-shell">
      <StaffLoginForm />
    </main>
  );
}
