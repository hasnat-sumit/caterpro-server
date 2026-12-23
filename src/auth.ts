import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { admin, jwt } from "better-auth/plugins";
import { adminAc, userAc } from "better-auth/plugins/admin/access";
import type { Db } from "mongodb";

/**
 * Normalizes an origin from the environment: adds a missing protocol
 * ("api.example.com" becomes "https://api.example.com"; localhost uses http)
 * and drops trailing slashes, so a value pasted without "https://" still works.
 */
export function normalizeOrigin(value: string): string {
  const raw = value.trim();
  const withProtocol = /^https?:\/\//i.test(raw)
    ? raw
    : `${/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(raw) ? "http" : "https"}://${raw}`;
  return withProtocol.replace(/\/+$/, "");
}

export function getClientOrigins(): string[] {
  const configured = (process.env.CLIENT_URL || "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
    .map(normalizeOrigin);
  return configured.length > 0 ? configured : ["http://localhost:3000"];
}

export function getAuthBaseURL(): string {
  return normalizeOrigin(
    process.env.BETTER_AUTH_URL ||
    `http://localhost:${process.env.PORT || "5000"}`,
  );
}

/** Public origin of this API (Stripe redirects, JWT signing keys). */
export function getApiPublicURL(): string {
  return process.env.API_PUBLIC_URL ? normalizeOrigin(process.env.API_PUBLIC_URL) : getAuthBaseURL();
}

const PASSWORD_RULE = "Use 8 to 128 characters with at least one uppercase letter, one lowercase letter, and one number.";

/** Server-side sign-up validation (the client checks the same rules). */
export function signUpValidationError(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return "Invalid registration details";
  const { name, password, image } = body as Record<string, unknown>;
  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 80) {
    return "Enter your name (2 to 80 characters).";
  }
  if (
    typeof password !== "string" || password.length < 8 || password.length > 128 ||
    !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)
  ) {
    return PASSWORD_RULE;
  }
  if (image !== undefined && image !== null && image !== "") {
    if (typeof image !== "string" || image.length > 500) return "Profile photo must be a valid image link.";
    try {
      const url = new URL(image);
      if (url.protocol !== "https:" && url.protocol !== "http:") return "Profile photo must be an http(s) link.";
    } catch {
      return "Profile photo must be a valid image link.";
    }
  }
  return null;
}

export function createAuth(database: Db) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is missing");
  }

  const clientOrigins = getClientOrigins();
  const isProduction = process.env.NODE_ENV === "production";
  const googleClientId = process.env.GOOGLE_CLIENT_ID;
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const socialProviders =
    googleClientId && googleClientSecret
      ? {
          google: {
            clientId: googleClientId,
            clientSecret: googleClientSecret,
          },
        }
      : undefined;

  return betterAuth({
    appName: "CaterPro",
    baseURL: getAuthBaseURL(),
    secret,
    database: mongodbAdapter(database),
    trustedOrigins: clientOrigins,
    // Cross-site deployments (separate client and API origins) need Secure,
    // SameSite=None cookies over HTTPS. Local development stays on lax cookies.
    advanced: {
      defaultCookieAttributes: isProduction
        ? { httpOnly: true, secure: true, sameSite: "none" }
        : { httpOnly: true, secure: false, sameSite: "lax" },
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-up/email") return;
        const message = signUpValidationError(ctx.body);
        if (message) throw new APIError("BAD_REQUEST", { message });
      }),
    },
    socialProviders,
    user: {
      additionalFields: {
        businessName: { type: "string", required: false, input: false },
        businessDescription: { type: "string", required: false, input: false },
        businessPhone: { type: "string", required: false, input: false },
        businessAddress: { type: "string", required: false, input: false },
        businessImage: { type: "string", required: false, input: false },
        phone: { type: "string", required: false, input: false },
        address: { type: "string", required: false, input: false },
      },
    },
    plugins: [
      admin({
        defaultRole: "customer",
        adminRoles: ["admin"],
        roles: {
          admin: adminAc,
          customer: userAc,
          catering_manager: userAc,
        },
      }),
      jwt({
        jwks: {
          keyPairConfig: {
            alg: "EdDSA",
            crv: "Ed25519",
          },
        },
        jwt: {
          issuer: getAuthBaseURL(),
          audience: getAuthBaseURL(),
        },
      }),
    ],
  });
}
