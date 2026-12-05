// Client-only Cloudflare Turnstile helpers shared by checkout and sign-in.
export interface TurnstileApi {
  getResponse(): string | undefined;
  reset(): void;
}

export const TURNSTILE_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js";

export function turnstileApi(): TurnstileApi | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { turnstile?: TurnstileApi }).turnstile;
}

export function loadTurnstileScript(): void {
  if (typeof document === "undefined") return;
  const id = "cf-turnstile-script";
  if (document.getElementById(id)) return;
  const script = document.createElement("script");
  script.id = id;
  script.src = TURNSTILE_SCRIPT;
  script.async = true;
  script.defer = true;
  document.head.appendChild(script);
}
