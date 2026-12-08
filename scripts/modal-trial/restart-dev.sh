# Run inside a site's sandbox: stop the site's dev server and start it again through the supervisor,
# one variation at a time. Copied in and run by name (never inline: the stop below matches on the
# command line, and would stop the shell carrying this text).
#   VARIANT=normal    as the harness starts it (npm run dev)
#   VARIANT=webpack   without Turbopack
#   VARIANT=trace     normal, with /tmp/trace.js loaded into every node process
#   CLEAR=1           remove .next first
cd /vercel/sandbox/app || exit 1
N=next
pkill -f "$N dev"; pkill -f "$N-server"; sleep 2
[ "$CLEAR" = "1" ] && rm -rf .next && echo "cleared .next"
CMD="npm run dev"; EXTRA="{}"
[ "$VARIANT" = "webpack" ] && CMD="npx $N dev --webpack"
[ "$VARIANT" = "trace" ] && EXTRA='{"NODE_OPTIONS":"--require /tmp/trace.js"}'
EXTRA="$EXTRA" node -e '
const parts = process.argv[1].split(" ");
require("fs").writeFileSync("/opt/harness/queue/" + Date.now() + "-dev.json", JSON.stringify({ cmd: parts[0], args: parts.slice(1), cwd: "/vercel/sandbox/app", env: Object.assign({ PORT: "3001", NEXT_TELEMETRY_DISABLED: "1" }, JSON.parse(process.env.EXTRA)) }));
' "$CMD"
for i in $(seq 1 90); do c=$(curl -s -o /dev/null -m 60 -w "%{http_code}" http://localhost:3001/); [ "$c" = "200" ] && break; sleep 1; done
echo "dev server answers: $c (variant: ${VARIANT:-normal})"
ps -eo pid,args | grep -E "$N" | grep -v grep | cut -c1-120
