import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";
import { databaseTarget } from "./lib/db/target";

config({
  path: ".env.local",
});

// `db:push` and `db:up` write to the database directly, with no migration
// file to review. From a laptop pointed at production that takes an explicit
// ALLOW_PRODUCTION_MIGRATE=1 (same rule as lib/db/migrate.ts). `db:generate`
// only reads the schema file, so it is never blocked.
const writesDirectly = process.argv.some((arg) => arg === "push" || arg === "up" || arg === "drop");
if (writesDirectly && databaseTarget().localOnProduction && process.env.ALLOW_PRODUCTION_MIGRATE !== "1") {
  throw new Error("POSTGRES_URL points at the PRODUCTION database. Point .env.local at a development database, or set ALLOW_PRODUCTION_MIGRATE=1 to change production on purpose.");
}

export default defineConfig({
  schema: "./lib/db/schema.ts",
  out: "./lib/db/migrations",
  dialect: "postgresql",
  dbCredentials: {
    // biome-ignore lint: Forbidden non-null assertion.
    url: process.env.POSTGRES_URL!,
  },
});
