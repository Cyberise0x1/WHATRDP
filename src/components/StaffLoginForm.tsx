import { EmailCodeForm } from "./EmailCodeForm";

export function StaffLoginForm() {
  return (
    <EmailCodeForm
      idPrefix="staff"
      title="Operator console"
      emailLabel="Staff email"
      redirectTo="/staff"
    />
  );
}
