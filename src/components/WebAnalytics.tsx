import Script from "next/script";

// Cloudflare Web Analytics is cookieless and does not fingerprint visitors.
// Rendering is opt-in: with no token configured, no beacon is emitted. The
// token is a public site token exposed in the page source, so it is carried as
// an ordinary Worker var (see scripts/lib/deployment.ts).
export function WebAnalytics({ token }: { token?: string }) {
  const siteToken = token?.trim();
  if (!siteToken) return null;

  return (
    <Script
      defer
      src="https://static.cloudflareinsights.com/beacon.min.js"
      data-cf-beacon={JSON.stringify({ token: siteToken })}
      strategy="afterInteractive"
    />
  );
}
