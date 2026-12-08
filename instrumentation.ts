import { registerOTel } from "@vercel/otel";

export function register() {
  registerOTel({ serviceName: "ai-chatbot" });

  // The startup notice below is switched off (it said what is already known:
  // a local run uses production's database and sandboxes).
  /*
  // Say once, at startup, when a local run is working on production data.
  // PRODUCTION_POSTGRES_HOST and PRODUCTION_SANDBOX_PROJECT_ID (in
  // .env.local) name production's database and sandbox project.
  if (!process.env.VERCEL && process.env.NEXT_RUNTIME !== "edge") {
    let host = "";
    try {
      host = new URL(process.env.POSTGRES_URL ?? "").hostname;
    } catch {
      host = "";
    }
    const productionHost = (process.env.PRODUCTION_POSTGRES_HOST ?? "").trim();
    const productionProject = (process.env.PRODUCTION_SANDBOX_PROJECT_ID ?? "").trim();
    const database = productionHost ? (host === productionHost ? "PRODUCTION" : "development") : "unknown (PRODUCTION_POSTGRES_HOST not set)";
    const sandboxes = productionProject
      ? (process.env.SANDBOX_VERCEL_PROJECT_ID === productionProject ? "PRODUCTION (customers' real sandboxes)" : "development")
      : "unknown (PRODUCTION_SANDBOX_PROJECT_ID not set)";
    console.log("---------- Local Data: ", { database, sandboxes });
  }
  */
}
