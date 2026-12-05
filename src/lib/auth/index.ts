// Better Auth instance shared by the optional customer account and the staff
// console (D-051).
//
// Workers forbid I/O across requests, so the instance is built per request from
// the live bindings rather than held at module scope.
// The "minimal" initializer skips Better Auth's Kysely path. The default entry
// (better-auth) statically imports the Kysely adapter, which embeds a
// `import("node:sqlite")` that the release gate rejects — and which this adapter
// never uses, since all queries go through env.DB.
import { betterAuth } from "better-auth/minimal";
import { emailOTP } from "better-auth/plugins";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getDatabase } from "@/lib/database";
import { staffAdapter } from "./adapter";
import { AUTH_SCHEMA_OPTIONS } from "./schema";
import { authAudience } from "./audience";
import { sendCustomerOtp, sendStaffOtp } from "./email";

export async function getAuth() {
  const { env } = await getCloudflareContext({ async: true });
  const db = await getDatabase();

  return betterAuth({
    ...AUTH_SCHEMA_OPTIONS,
    database: staffAdapter(db),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: env.PUBLIC_BASE_URL ? [env.PUBLIC_BASE_URL] : [],
    session: {
      expiresIn: 60 * 60 * 8, // one shift
      updateAge: 60 * 60,
      // Short cache: revocation lags by at most this window.
      cookieCache: { enabled: true, maxAge: 60 },
    },
    // No emailAndPassword block: password endpoints stay absent. The only way in
    // is a one-time code sent to the address.
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 3,
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "sign-in") return;
          // Staff addresses get the console copy; every other address gets the
          // account copy. Both arrive through the same Code button, so the
          // message never reveals whether an address is on the staff list.
          const audience = await authAudience(db, email, env.STAFF_EMAILS);
          if (audience === "staff") {
            await sendStaffOtp(env, email, otp);
            return;
          }
          await sendCustomerOtp(env, email, otp);
        },
      }),
    ],
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            // Staff role is derived from the allowlist; customers keep the
            // schema default. The role is not used for authorization.
            const audience = await authAudience(db, user.email, env.STAFF_EMAILS);
            return audience === "staff" ? { data: { ...user, role: "staff" } } : undefined;
          },
        },
      },
    },
    advanced: {
      // Better Auth's own generator; the tables use TEXT ids.
      database: { generateId: () => crypto.randomUUID() },
    },
  });
}

export type StaffAuth = Awaited<ReturnType<typeof getAuth>>;
