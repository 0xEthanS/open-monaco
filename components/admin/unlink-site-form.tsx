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
	unlinkSiteAction,
	type UnlinkSiteState,
} from "@/app/dashboard/admin/actions";

const initialState: UnlinkSiteState = { status: "idle" };

export function UnlinkSiteForm({ sites }: { sites: string[] }) {
	const [repoName, setRepoName] = React.useState("");
	// Two clicks: the first arms the button, the second submits. Changing the
	// site or moving away disarms it.
	const [armed, setArmed] = React.useState(false);
	const [state, formAction, isPending] = useActionState(
		unlinkSiteAction,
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
					Unlink a Site
				</CardTitle>
				<CardDescription>
					Takes the site away from its owner: deletes its dev environment,
					every chat about it, and the record of who owns it. The GitHub
					repository and the Vercel project are left as they are. This
					cannot be undone.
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
						<Label htmlFor="unlink-site-select">Website</Label>
						<Select
							value={repoName}
							onValueChange={setRepoName}
							disabled={noSites}
						>
							<SelectTrigger id="unlink-site-select">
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
							? "Unlinking…"
							: armed
								? "Confirm: unlink and delete chats"
								: "Unlink site"}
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
