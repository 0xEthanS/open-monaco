// @/legacy/vercel-sandbox/fetch-validate-sandbox.ts
//
// RETIRED 2026-11-26, when the last use of Vercel Sandbox was dropped. Kept
// for reference only: nothing imports it, the `@vercel/sandbox` package is no
// longer installed, and legacy/ is left out of the type check, so this file
// is not guaranteed to compile. See legacy/README.md.
//


import { Sandbox } from "@vercel/sandbox";
import { NextResponse } from "next/server";
import { FILES } from "@/services/ci-cd/files";





export async function FetchValidateSandbox() {
    try {


        // Create Sandbox
        const sandbox = await Sandbox.create({
            runtime: "node22",
            ports: [3000],
            timeout: 600000
        });

        //console.log("---------- Sandbox Created: ", sandbox.name);




        // Write files to sandbox
        await sandbox.writeFiles(
            FILES.map((file ) => ({
                path: file.path,
                content: Buffer.from(file.content, "utf8")
            }))
        );

        //console.log(`---------- Wrote ${FILES.length} files`);




        // Install Dependencies in sandbox
        const install = await sandbox.runCommand("pnpm", ["install"]);

        if (install.exitCode !==0) {
            const stderr = await install.stderr();
            console.error("Install Failed: ", stderr);
            return (
                console.log(
                    { error: "pnpm install failed", details: stderr }
                )
            );
        };

        //console.log("---------- Dependencies Installed");




        // Sandbox Server Run Command
        await sandbox.runCommand({
            cmd: "pnpm",
            args: ["run", "dev"],
            detached: true
        });

        //console.log("---------- Dev Server Starting...");




        // Give the dev server a moment to boot
        await new Promise((resolve) => setTimeout(resolve, 3000));




        // Fetch Preview URL
        const previewUrl = sandbox.domain(3000);

        //console.log("---------- Preview URL: ", previewUrl);




        return({
            sandboxId: sandbox.name,
            previewUrl,
            filesWritten: FILES.map((f) => f.path)
        });




    } catch (error) {
        console.error("Sandbox Error: ", error);
    }
}






export async function DeleteSandbox(req: Request) {
    const { name } = await req.json();
    const sandbox = await Sandbox.get({ name });
    await sandbox.stop();
    return NextResponse.json({ stopped: true });
}







