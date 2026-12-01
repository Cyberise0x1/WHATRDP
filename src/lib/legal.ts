export const LEGAL_LAST_UPDATED = "1 December 2026";

export const LEGAL_ENTITY = {
  tradingName: "WHATRDP",
  legalName: "CYBERISE TECHNOLOGY LTD",
  address: "[REGISTERED ADDRESS]",
  jurisdiction: "Nigeria",
  companyNumber: "RC2022561",
  contactEmail: "hello@whatrdp.com",
  supportEmail: "hello@whatrdp.com",
  website: "https://whatrdp.com",
} as const;

export const BACKER = {
  name: "Cyberise",
  url: "https://cyberise.org",
} as const;

export const LEGAL_LINKS = [
  { href: "/terms", label: "Terms of service" },
  { href: "/privacy", label: "Privacy policy" },
  { href: "/refund", label: "Refund policy" },
  { href: "/acceptable-use", label: "Acceptable use" },
] as const;

export function mailto(email: string): string | undefined {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? `mailto:${email}` : undefined;
}
