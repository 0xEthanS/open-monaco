// @/components/admin/original-form-card.tsx

import { revalidatePath } from "next/cache";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { auth } from "@/lib/auth/auth";
import { createRepo } from "@/lib/db/queries";
import { deploy } from "@/services/ci-cd/pipeline";
import { FILES } from "@/services/ci-cd/files";

export async function OriginalForm() {
	return (
		<Card className="shadow-none">
			<CardHeader>
				<CardTitle className="text-base font-medium">
					Make a New Site
				</CardTitle>
				<CardDescription>
					Deploy the Pokémon website starter template as a new site.
				</CardDescription>
			</CardHeader>

			<CardContent>
				<form
					className="flex flex-col gap-4"
					action={async () => {
						"use server";
						const fileName = "skate-o-rama";
						const session = await auth();
						if (!session?.user) {
							throw new Error(
								"You must be signed in to create a site."
							);
						}
						await deploy(fileName, FILES);
						await createRepo({
							name: fileName,
							userId: session.user.id,
						});
						revalidatePath("/dashboard");
					}}
				>
					<Button
						type="submit"
						className="transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none"
					>
						Push Changes
					</Button>
				</form>
			</CardContent>
		</Card>
	);
}







