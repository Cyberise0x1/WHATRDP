// Single source of truth for the canonical public origin, used by metadata,
// sitemap, robots and structured data. The deploy workflow sets
// PUBLIC_BASE_URL per environment; the fallback is the production apex.
export const SITE_URL = (process.env.PUBLIC_BASE_URL?.trim() || "https://whatrdp.com").replace(
  /\/+$/,
  "",
);

export const SITE_NAME = "WHATRDP";

// Date the public copy last changed, used as the sitemap <lastmod>. Bump it when
// visible content changes; a build-time timestamp is a lie and Google ignores it.
export const SITE_CONTENT_UPDATED = "2026-12-04";

export const SITE_TAGLINE = "Anonymous remote desktops, provisioned.";

export const SITE_DESCRIPTION =
  "Anonymous Windows RDP and Linux VPS with full administrator access. No KYC, no account needed, email delivery with an optional account, crypto checkout in USD, EU + US.";

// Indexable routes. Order pages are deliberately excluded (they are bearer
// credentials carrying noindex headers).
export const SITEMAP_ROUTES = [
  { path: "/", priority: 1, changeFrequency: "weekly" as const },
  { path: "/anonymous-vps", priority: 0.8, changeFrequency: "weekly" as const },
  { path: "/terms", priority: 0.3, changeFrequency: "yearly" as const },
  { path: "/privacy", priority: 0.3, changeFrequency: "yearly" as const },
  { path: "/refund", priority: 0.3, changeFrequency: "yearly" as const },
  { path: "/acceptable-use", priority: 0.3, changeFrequency: "yearly" as const },
];
