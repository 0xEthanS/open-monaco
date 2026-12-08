// @/lib/db/target.ts
//
// Which database is this process pointed at: production's, or a separate
// one for local work?
//
// PRODUCTION_POSTGRES_HOST (in .env.local) names production's database host.
// When POSTGRES_URL points at that host from a machine that is not Vercel,
// local work is touching production data: migrations change the live schema
// and test rows land next to customers' rows. The scripts in this folder use
// this to stop and ask before doing that.
//
// No imports from the app: drizzle.config.ts and migrate.ts load this file
// outside Next, without the "@/" alias.


export function databaseTarget() {


	let host = "";
	try {
		host = new URL(process.env.POSTGRES_URL ?? "").hostname;
	} catch {
		host = "";
	}


	const productionHost = (process.env.PRODUCTION_POSTGRES_HOST ?? "").trim();
	// Vercel sets VERCEL=1 for builds and at runtime.
	const onVercel = Boolean(process.env.VERCEL);


	return {
		host,
		onVercel,
		// Unknown (no PRODUCTION_POSTGRES_HOST) is treated as "not production":
		// the checks only bite once the two have been told apart.
		isProduction: Boolean(productionHost) && host === productionHost,
		// A local process pointed at production's data.
		localOnProduction: !onVercel && Boolean(productionHost) && host === productionHost,
	};


}
