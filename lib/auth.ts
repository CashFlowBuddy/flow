import "dotenv/config";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { admin } from "better-auth/plugins";
import { PrismaClient } from "../generated/prisma/client";
import { ac, ADMIN_ROLE, USER_ROLE } from "./auth-permissions";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { expo } from "@better-auth/expo";
import { nextCookies } from "better-auth/next-js";
import { openAPI } from "better-auth/plugins";

const adapter = new PrismaMariaDb(process.env.DATABASE_URL ?? "");
const prisma = new PrismaClient({ adapter });

export const auth = betterAuth({
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3001",
  trustedOrigins: [
    "myapp://",
    "exp://**",
    "exp://192.168.*.*:*/**",
    ...process.env.CORS_ORIGIN?.split(",").map(origin => origin.trim()) ?? [],
  ],
  database: prismaAdapter(prisma, {
    provider: "mysql",
  }),
  plugins: [
    expo(),
    openAPI(),
    admin({
      // The app's own role field uses uppercase values (USER/ADMIN);
      // map them onto the plugin's permission system so "ADMIN" holds the
      // admin role's full permission set (ban, unban, session revoke, ...).
      ac,
      roles: {
        ADMIN: ADMIN_ROLE,
        USER: USER_ROLE,
      },
      adminRoles: ["ADMIN"],
      defaultRole: "USER",
    }),
    nextCookies(),
  ],
  user: {
    additionalFields: {
      role: {
        type: "string",
        enumValues: ["USER", "ADMIN"],
        input: false,
        defaultValue: "USER",
      },
    },
  },
  emailAndPassword: {
    enabled: true,
  },
  advanced: {
    cookie: {
      session_token: {
        name: "cashflow_session_token",
      },
    },
    crossSubDomainCookies: {
      enabled: true,
      domain: process.env.COOKIE_DOMAIN ?? "localhost",
    }
  },
  socialProviders: {
    github: {
      clientId: process.env.GITHUB_CLIENT_ID as string,
      clientSecret: process.env.GITHUB_CLIENT_SECRET as string,
    },
  },
});
