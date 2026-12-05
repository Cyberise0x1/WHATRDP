import type { NextConfig } from "next";
import { resolve } from "node:path";

// Baseline hardening applied to every response. The Content-Security-Policy
// stays permissive enough for Next's inline bootstrap and Cloudflare Turnstile
// (script + frame + connect), while still blocking framing and unexpected
// origins. frame-ancestors 'none' is the real clickjacking guard.
//
// Referrer-Policy is intentionally NOT set globally: Next resolves a header key
// from the first matching rule, and the order/API rules below set `no-referrer`.
// A global value here would be shadowed by those rules for every path. Browsers
// default to `strict-origin-when-cross-origin` when the header is absent, which
// is the value we want on public pages anyway.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://static.cloudflareinsights.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self' https://challenges.cloudflare.com https://cloudflareinsights.com",
      "frame-src https://challenges.cloudflare.com",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    serverActions: { bodySizeLimit: "1mb" },
  },
  webpack(config, { webpack }) {
    if (process.env.CLOUDFLARE_BUILD === "1") {
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(
          /^@\/lib\/database$/,
          resolve(process.cwd(), "src/lib/database.cloudflare.ts"),
        ),
      );
    }
    return config;
  },
  async headers() {
    // Order matters: Next applies every matching rule in sequence, so the
    // specific order routes come last and override the global Referrer-Policy
    // and X-Robots-Tag below.
    const orderHeaders = ["/api/orders/:path*", "/order/:path*"].map((source) => ({
      source,
      headers: [
        { key: "Cache-Control", value: "private, no-store" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
      ],
    }));

    // Staff and account consoles plus auth endpoints: never cached, never indexed.
    const privateHeaders = [
      "/staff/:path*",
      "/account/:path*",
      "/api/staff/:path*",
      "/api/auth/:path*",
    ].map((source) => ({
      source,
      headers: [
        { key: "Cache-Control", value: "private, no-store" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "X-Robots-Tag", value: "noindex, nofollow" },
      ],
    }));

    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      ...orderHeaders,
      ...privateHeaders,
    ];
  },
};

export default nextConfig;
