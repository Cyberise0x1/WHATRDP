import type { Metadata } from "next";

// Account routes are never indexed and must never be cached.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function AccountRootLayout({ children }: { children: React.ReactNode }) {
  return children;
}
