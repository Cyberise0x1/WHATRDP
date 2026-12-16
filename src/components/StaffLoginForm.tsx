import { EmailCodeForm } from "./EmailCodeForm";

export function StaffLoginForm({ turnstileSiteKey }: { turnstileSiteKey?: string }) {
  return (
    <EmailCodeForm
      idPrefix="staff"
      title="Operator console"
      emailLabel="Staff email"
      redirectTo="/staff"
      turnstileSiteKey={turnstileSiteKey}
    />
  );
}
