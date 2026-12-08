// @/scripts/routing-eval/scan-history.ts
//
// Read-only. Lists the turns in real chats where the user wrote something and
// the orchestrator answered without calling the harness, so a person can see
// which of them should have been a change.
//
//   node --env-file=.env.local node_modules/tsx/dist/cli.mjs scripts/routing-eval/scan-history.ts [days]

import postgres from "postgres";






const DAYS = Number(process.argv[2]) || 30;


type Part = { type: string; text?: string };
type Row = { chatId: string; repoName: string | null; role: string; parts: Part[]; createdAt: Date };


const textOf = (parts: Part[]) => parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join(" ").replace(/\s+/g, " ").trim();


async function main() {
	const sql = postgres(process.env.POSTGRES_URL as string, { max: 1 });
	const rows = await sql<Row[]>`
		select m."chatId", c."repoName", m.role, m.parts, m."createdAt"
		from "Message_v2" m join "Chat" c on c.id = m."chatId"
		where m."createdAt" > now() - make_interval(days => ${DAYS})
		order by m."chatId", m."createdAt"
	`;
	await sql.end();


	let turns = 0;
	let withHarness = 0;
	const without: { repoName: string | null; chatId: string; at: Date; user: string; reply: string }[] = [];
	for (let i = 0; i < rows.length; i++) {
		if (rows[i].role !== "user") continue;
		turns++;
		let called = false;
		let reply = "";
		for (let j = i + 1; j < rows.length && rows[j].chatId === rows[i].chatId && rows[j].role !== "user"; j++) {
			if (rows[j].parts.some((p) => p.type === "tool-harnessInterface")) called = true;
			reply += " " + textOf(rows[j].parts);
		}
		if (called) withHarness++;
		else without.push({ repoName: rows[i].repoName, chatId: rows[i].chatId, at: rows[i].createdAt, user: textOf(rows[i].parts), reply: reply.trim() });
	}


	console.log(`last ${DAYS} days: ${turns} user turns, ${withHarness} ran the harness, ${without.length} did not\n`);
	for (const t of without) {
		console.log(`${t.at.toISOString().slice(0, 16)}  ${t.repoName ?? "-"}  ${t.chatId.slice(0, 8)}`);
		console.log(`   user:  ${t.user.slice(0, 200)}`);
		console.log(`   reply: ${t.reply.slice(0, 200) || "(no reply saved)"}`);
	}
}


main().catch((error) => {
	console.error(error);
	process.exit(1);
});
