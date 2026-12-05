// Sign-in code delivery for the shared auth surface. These messages contain a
// one-time code and never an order token, address or password.
import { raiseAlert } from "@/lib/alerts";

export interface OtpEmailEnv {
  EMAIL?: { send(message: EmailMessage): Promise<unknown> };
  EMAIL_FROM?: string;
  PUBLIC_BASE_URL?: string;
}

interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export const OTP_EXPIRY_MINUTES = 10;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderStaffOtpEmail(
  otp: string,
  publicBaseUrl?: string,
): Omit<EmailMessage, "from" | "to"> {
  const base = publicBaseUrl?.trim().replace(/\/+$/, "");
  const link = base ? `${base}/staff/login` : null;

  const text = [
    "Hi,",
    "",
    "Your WHATRDP operator console sign-in code:",
    "",
    `    ${otp}`,
    "",
    `It expires in ${OTP_EXPIRY_MINUTES} minutes and can be used once.`,
    "If you did not request it, you can ignore this message.",
    ...(link ? ["", `Console: ${link}`] : []),
    "",
    "WHATRDP",
  ].join("\n");

  const html = [
    "<p>Hi,</p>",
    "<p>Your WHATRDP operator console sign-in code:</p>",
    `<p style="font-size:28px;font-family:monospace;letter-spacing:6px"><strong>${escapeHtml(otp)}</strong></p>`,
    `<p>It expires in ${OTP_EXPIRY_MINUTES} minutes and can be used once.</p>`,
    "<p>If you did not request it, you can ignore this message.</p>",
    ...(link ? [`<p>Console: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`] : []),
    "<p>WHATRDP</p>",
  ].join("\n");

  return { subject: "Your WHATRDP sign-in code", text, html };
}

export function renderCustomerOtpEmail(
  otp: string,
  publicBaseUrl?: string,
): Omit<EmailMessage, "from" | "to"> {
  const base = publicBaseUrl?.trim().replace(/\/+$/, "");
  const link = base ? `${base}/account/login` : null;

  const text = [
    "Hi,",
    "",
    "Your WHATRDP account sign-in code:",
    "",
    `    ${otp}`,
    "",
    `It expires in ${OTP_EXPIRY_MINUTES} minutes and can be used once.`,
    ...(link
      ? ["", `Sign in to see every order paid with this email: ${link}`]
      : ["", "Use this code to sign in to your order account."]),
    "No password is needed.",
    "If you did not request it, you can ignore this message.",
    "",
    "WHATRDP",
  ].join("\n");

  const html = [
    "<p>Hi,</p>",
    "<p>Your WHATRDP account sign-in code:</p>",
    `<p style="font-size:28px;font-family:monospace;letter-spacing:6px"><strong>${escapeHtml(otp)}</strong></p>`,
    `<p>It expires in ${OTP_EXPIRY_MINUTES} minutes and can be used once.</p>`,
    ...(link
      ? [
          `<p>Sign in to see every order paid with this email: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>`,
        ]
      : ["<p>Use this code to sign in to your order account.</p>"]),
    "<p>No password is needed.</p>",
    "<p>If you did not request it, you can ignore this message.</p>",
    "<p>WHATRDP</p>",
  ].join("\n");

  return { subject: "Your WHATRDP sign-in code", text, html };
}

/**
 * Never throws into Better Auth's hook: a missing mail configuration is alerted
 * once per hour rather than surfacing as an opaque sign-in failure.
 */
export async function sendStaffOtp(env: OtpEmailEnv, email: string, otp: string): Promise<boolean> {
  const from = env.EMAIL_FROM?.trim();
  if (!env.EMAIL || !from) {
    raiseAlert({
      code: "staff_otp_not_configured",
      severity: "critical",
      message: "A staff sign-in code was requested but Email Service is not configured",
      cooldownMs: 60 * 60 * 1000,
    });
    return false;
  }

  const message = renderStaffOtpEmail(otp, env.PUBLIC_BASE_URL);
  try {
    await env.EMAIL.send({ from, to: email, ...message });
    console.log(JSON.stringify({ event: "staff_otp_sent" }));
    return true;
  } catch {
    raiseAlert({
      code: "staff_otp_failed",
      severity: "warning",
      message: "A staff sign-in code could not be delivered",
    });
    return false;
  }
}

export async function sendCustomerOtp(
  env: OtpEmailEnv,
  email: string,
  otp: string,
): Promise<boolean> {
  const from = env.EMAIL_FROM?.trim();
  if (!env.EMAIL || !from) {
    raiseAlert({
      code: "customer_otp_not_configured",
      severity: "critical",
      message: "A customer sign-in code was requested but Email Service is not configured",
      cooldownMs: 60 * 60 * 1000,
    });
    return false;
  }

  const message = renderCustomerOtpEmail(otp, env.PUBLIC_BASE_URL);
  try {
    await env.EMAIL.send({ from, to: email, ...message });
    console.log(JSON.stringify({ event: "customer_otp_sent" }));
    return true;
  } catch {
    raiseAlert({
      code: "customer_otp_failed",
      severity: "warning",
      message: "A customer sign-in code could not be delivered",
    });
    return false;
  }
}
