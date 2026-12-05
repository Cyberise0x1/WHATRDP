import { EmailCodeForm } from "./EmailCodeForm";

export function CustomerLoginForm({ turnstileSiteKey }: { turnstileSiteKey?: string }) {
  return (
    <EmailCodeForm
      idPrefix="account"
      title="Your orders"
      emailLabel="Email used at checkout"
      redirectTo="/account"
      turnstileSiteKey={turnstileSiteKey}
    />
  );
}
