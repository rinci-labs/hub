import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/db/schema.d1.ts",
  out: "./drizzle/d1",
  dialect: "sqlite",
  driver: "d1-http",
  dbCredentials: {
    accountId: "3a119315d3029c81d529f8ef5e2b4291",
    databaseId: "bcfb4000-2bc8-4a76-abff-77fb1a8a07a9",
    token: process.env.CLOUDFLARE_D1_TOKEN ?? "",
  },
});
