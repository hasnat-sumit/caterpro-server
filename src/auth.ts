import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { admin, jwt } from "better-auth/plugins";
import { adminAc, userAc } from "better-auth/plugins/admin/access";
import type { Db } from "mongodb";

export function getAuthBaseURL(): string {
  return (
    process.env.BETTER_AUTH_URL ||
    `http://localhost:${process.env.PORT || "5000"}`
  );
}

export function createAuth(database: Db) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is missing");
  }

  const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";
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
    trustedOrigins: [clientUrl],
    emailAndPassword: {
      enabled: true,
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
