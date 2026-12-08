import { config } from "dotenv";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { databaseTarget } from "./target";

config({
  path: ".env.local",
});

const runMigrate = async () => {
  if (!process.env.POSTGRES_URL) {
    console.log("⏭️  POSTGRES_URL not defined, skipping migrations");
    process.exit(0);
  }

  // Production's schema is migrated by the deploy (the build runs this
  // script on Vercel). Running it from a laptop against production changes
  // the live database ahead of the code that expects it, so that takes an
  // explicit ALLOW_PRODUCTION_MIGRATE=1.
  const target = databaseTarget();
  if (target.localOnProduction && process.env.ALLOW_PRODUCTION_MIGRATE !== "1") {
    console.error("❌ Not migrating: POSTGRES_URL points at the PRODUCTION database (" + target.host + ").");
    console.error("   Point .env.local at a development database, or, to change production on purpose, run:");
    console.error("   ALLOW_PRODUCTION_MIGRATE=1 pnpm db:migrate");
    process.exit(1);
  }
  console.log("🎯 Database:", target.isProduction ? "PRODUCTION" : "development", "(" + (target.host || "unknown host") + ")");

  const connection = postgres(process.env.POSTGRES_URL, { max: 1 });
  const db = drizzle(connection);

  console.log("⏳ Running migrations...");

  const start = Date.now();
  await migrate(db, { migrationsFolder: "./lib/db/migrations" });
  const end = Date.now();

  console.log("✅ Migrations completed in", end - start, "ms");
  process.exit(0);
};

runMigrate().catch((err) => {
  console.error("❌ Migration failed");
  console.error(err);
  process.exit(1);
});
