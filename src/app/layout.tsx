import type { Metadata, Viewport } from "next";
import { Handjet, IBM_Plex_Mono } from "next/font/google";
import "./globals.css";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { OrganizationJsonLd } from "@/components/OrganizationJsonLd";
import { WebAnalytics } from "@/components/WebAnalytics";
import { checkoutEnabled } from "@/lib/checkout-policy";
import { SITE_DESCRIPTION, SITE_NAME, SITE_TAGLINE, SITE_URL } from "@/lib/site";

const display = Handjet({
  subsets: ["latin"],
  variable: "--font-display-family",
  display: "swap",
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono-family",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${SITE_NAME} — ${SITE_TAGLINE}`,
    template: `%s`,
  },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    url: "/",
    title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    description: SITE_DESCRIPTION,
    images: [
      {
        url: "/brand/whatrdp-og.png",
        width: 1200,
        height: 630,
        alt: "WHATRDP — a remote desktop without the wait.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    description: SITE_DESCRIPTION,
    images: ["/brand/whatrdp-og.png"],
  },
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  themeColor: "#14110e",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${mono.variable}`}>
      <body>
        <OrganizationJsonLd />
        <SiteHeader checkoutOpen={checkoutEnabled()} />
        <main>{children}</main>
        <SiteFooter />
        <WebAnalytics token={process.env.CF_WEB_ANALYTICS_TOKEN} />
      </body>
    </html>
  );
}
