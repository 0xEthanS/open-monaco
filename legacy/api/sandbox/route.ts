import { Sandbox } from '@e2b/code-interpreter'






const sandboxTimeoutMs = 10 * 60 * 1000 // 10 minutes in ms




export const maxDuration = 60






export async function POST(req: Request) {
	try {
		const { 
			objectBody,
			sandboxId: existingSandboxId // Accept existing sandbox ID for reconnection
		}: { 
			objectBody: { code: string },
			sandboxId?: string
		} = await req.json();

		const { code } = objectBody;
		let sandbox: Sandbox;
		let isReconnected = false;

		// Try to reconnect to existing sandbox if ID is provided
		if (existingSandboxId) {
			try {
				sandbox = await Sandbox.connect(existingSandboxId);
				isReconnected = true;
				
				// Extend the timeout since we're reusing it
				await sandbox.setTimeout(sandboxTimeoutMs);
			} catch (error) {
				// Sandbox is dead, create a new one
				sandbox = await Sandbox.create("nextjs-developer", {
					timeoutMs: sandboxTimeoutMs,
					secure: false, // Required for older templates like nextjs-developer
					metadata: {
						template: "nextjs-developer",
						userID: '',
					},
				});
			}
		} else {
			// No existing sandbox ID, create a new one
			sandbox = await Sandbox.create("nextjs-developer", {
				timeoutMs: sandboxTimeoutMs,
				secure: false, // Required for older templates like nextjs-developer
				metadata: {
					template: "nextjs-developer",
					userID: '',
				},
			});
		}

		const { files, sandboxId } = sandbox;

		// Write the code to the sandbox
		if (code && Array.isArray(code)) {
			for (const i of code) {
				await files.write("pages/index.tsx", i.file_content);
			}
		} else {
			await files.write("pages/index.tsx", code);
		}

		return new Response(
			JSON.stringify({
				sandboxId: sandboxId, // Return sandbox ID for future reconnection
				template: "nextjs-developer",
				url: `https://${sandbox.getHost(3000)}`,
				isReconnected, // Let client know if we reused an existing sandbox
			}),
			{
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			}
		);
	} catch (error) {
		return new Response(
			JSON.stringify({
				error: error instanceof Error ? error.message : 'Unknown error',
				details: String(error),
			}),
			{
				status: 500,
				headers: { 'Content-Type': 'application/json' },
			}
		);
	}
}







