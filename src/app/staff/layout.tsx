import type { Metadata } from "next";

// Staff routes are never indexed and must never be cached.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function StaffRootLayout({ children }: { children: React.ReactNode }) {
  return children;
}
