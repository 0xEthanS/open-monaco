"use client";

import * as React from "react";
import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	rebuildEnvironmentAction,
	type RebuildEnvironmentState,
} from "@/app/dashboard/admin/actions";

const initialState: RebuildEnvironmentState = { status: "idle" };

export function RebuildEnvironmentForm({ sites }: { sites: string[] }) {
	const [repoName, setRepoName] = React.useState("");
	// Two clicks: the first arms the button, the second submits. Changing the
	// site or moving away disarms it.
	const [armed, setArmed] = React.useState(false);
	const [state, formAction, isPending] = useActionState(
		rebuildEnvironmentAction,
		initialState
	);

	React.useEffect(() => {
		setArmed(false);
	}, [repoName, state]);

	const noSites = sites.length === 0;

	return (
		<Card className="shadow-none">
			<CardHeader>
				<CardTitle className="text-base font-medium">
					Rebuild a Site's Environment
				</CardTitle>
				<CardDescription>
					Deletes the site's dev environment. A new one is built from the
					published site the next time it is opened. Anything unpublished
					on the site is lost. For a stuck change, use the stop button in
					the site's chat instead.
				</CardDescription>
			</CardHeader>

			<CardContent>
				<form
					action={formAction}
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						if (!armed) {
							event.preventDefault();
							setArmed(true);
						}
					}}
				>
					{/* shadcn Select doesn't emit a native field, so mirror the site
					    into a hidden input the action reads. */}
					<input type="hidden" name="repoName" value={repoName} />

					<div className="flex flex-col gap-2">
						<Label htmlFor="rebuild-site-select">Website</Label>
						<Select
							value={repoName}
							onValueChange={setRepoName}
							disabled={noSites}
						>
							<SelectTrigger id="rebuild-site-select">
								<SelectValue placeholder="Select a website" />
							</SelectTrigger>
							<SelectContent>
								{sites.map((name) => (
									<SelectItem key={name} value={name}>
										{name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>

					<Button
						type="submit"
						variant={armed ? "destructive" : "outline"}
						className="transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none"
						disabled={!repoName || isPending}
						onBlur={() => setArmed(false)}
					>
						{isPending
							? "Rebuilding…"
							: armed
								? "Confirm: delete and rebuild"
								: "Rebuild environment"}
					</Button>

					{state.status === "error" && (
						<p className="text-sm text-destructive">{state.message}</p>
					)}
					{state.status === "success" && (
						<p className="text-sm text-emerald-600">{state.message}</p>
					)}
				</form>
			</CardContent>
		</Card>
	);
}
