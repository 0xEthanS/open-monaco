// @/scripts/modal-trial/clock-check.ts
//
// Inside the running sandbox of a site: how the clock, a new file's time
// stamp and the site's CSS tooling line up. For the "one change behind"
// problem (see runtime-watch.ts).
//
//   node --conditions=react-server --import tsx --env-file=.env.local scripts/modal-trial/clock-check.ts new-test-repo

import { modalSandboxes } from "@/services/dev-environment/providers/modal/provider";

async function main() {
	const repo = process.argv[2] ?? "new-test-repo";
	const sandbox = await modalSandboxes.running(repo);
	if (!sandbox) { console.log("not running"); return; }
	const sh = async (script: string) => { const run = await sandbox.runCommand({ cmd: "bash", args: ["-c", script], cwd: "/vercel/sandbox/app" }); return ((await run.stdout()) + (await run.stderr())).trim(); };
	console.log("css tooling:", await sh(`grep -oE '"(tailwindcss|@tailwindcss/postcss|postcss|autoprefixer|sass|lightningcss)": *"[^"]+"' package.json | tr '\\n' ' '; echo; cat postcss.config.* 2>/dev/null | tr -d '\\n' | cut -c1-160`));
	console.log("clock vs a new file's stamp (seconds):", await sh(`for i in 1 2 3; do before=$(date +%s.%N); echo x > /tmp/clk.$i; stamp=$(stat -c %.9Y /tmp/clk.$i); after=$(date +%s.%N); echo "$(echo "$stamp - $before" | bc -l 2>/dev/null || node -e "console.log(($stamp - $before).toFixed(4))") "; sleep 0.3; done | tr '\\n' ' '`));
	console.log("same, in the site folder:", await sh(`for i in 1 2 3; do before=$(node -e 'console.log(Date.now()/1000)'); echo x > .clk.$i; stamp=$(stat -c %.9Y .clk.$i); node -e "console.log(($stamp - $before).toFixed(4))"; rm -f .clk.$i; sleep 0.3; done | tr '\\n' ' '`));
	console.log("stamp granularity:", await sh(`echo a > /tmp/g1; echo b > /tmp/g2; stat -c '%.9Y' /tmp/g1 /tmp/g2 | tr '\\n' ' '`));
	console.log("filesystem of the site folder:", await sh(`df -T . | tail -1 | awk '{print $1, $2}'; mount | grep -E " /vercel| / " | head -3 | cut -c1-140`));
	console.log("dev server started:", await sh(`ps -eo lstart=,args= | grep -E "next-server|next dev" | grep -v grep | head -2 | cut -c1-90; date`));
}
main().then(() => process.exit(0), (e) => { console.log("failed:", String(e).slice(0, 300)); process.exit(0); });
