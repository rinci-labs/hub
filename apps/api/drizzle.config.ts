import { defineConfig } from "drizzle-kit";
import { z } from "zod";
import { loadEnvFiles } from "./src/config/env-loader";

loadEnvFiles();
const databaseUrl = z.string().url().parse(process.env.DATABASE_URL);

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: databaseUrl,
  },
});
