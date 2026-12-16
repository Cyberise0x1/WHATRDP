// Physical schema mapping shared by the auth instance and the adapter tests.
// Better Auth speaks camelCase; this migration's tables use snake_case, so the
// mapping lives in one place to keep the two in step.
import type { BetterAuthOptions } from "better-auth";

export const AUTH_SCHEMA_OPTIONS = {
  user: {
    modelName: "user",
    fields: {
      emailVerified: "email_verified",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
    additionalFields: {
      // Server-owned and informational only: authorization is the STAFF_EMAILS
      // allowlist plus staff_revocations, checked on every staff session.
      // Migration 0008 defaults the column to 'staff'; Better Auth always writes
      // this default ('customer') or the hook's 'staff' on create, so the DB
      // default is never relied on.
      role: { type: "string", required: false, defaultValue: "customer", input: false },
    },
  },
  session: {
    modelName: "session",
    fields: {
      userId: "user_id",
      expiresAt: "expires_at",
      ipAddress: "ip_address",
      userAgent: "user_agent",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
  account: {
    modelName: "account",
    fields: {
      userId: "user_id",
      accountId: "account_id",
      providerId: "provider_id",
      accessToken: "access_token",
      refreshToken: "refresh_token",
      accessTokenExpiresAt: "access_token_expires_at",
      refreshTokenExpiresAt: "refresh_token_expires_at",
      idToken: "id_token",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
  verification: {
    modelName: "verification",
    fields: {
      expiresAt: "expires_at",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
} satisfies Pick<BetterAuthOptions, "user" | "session" | "account" | "verification">;
