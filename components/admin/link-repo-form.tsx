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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	linkRepoToUser,
	type LinkRepoState,
} from "@/app/dashboard/admin/actions";

type UserOption = { id: string; email: string };

const initialState: LinkRepoState = { status: "idle" };

export function LinkRepoForm({
	repos,
	users,
}: {
	repos: string[];
	users: UserOption[];
}) {
	// Repo is a free-text field with the org's repos offered as <datalist>
	// suggestions — you can pick one from the dropdown, type a different name, or
	// paste. The list never limits what you can submit; the action validates the
	// final value server-side (repoExists) and rejects typos.
	const [repoName, setRepoName] = React.useState("");
	const [userId, setUserId] = React.useState("");
	const [state, formAction, isPending] = useActionState(
		linkRepoToUser,
		initialState
	);

	// Clear the fields after a successful link so the form's ready for the next.
	React.useEffect(() => {
		if (state.status === "success") {
			setRepoName("");
			setUserId("");
		}
	}, [state]);

	const noUsers = users.length === 0;

	return (
		<Card className="shadow-none">
			<CardHeader>
				<CardTitle className="text-base font-medium">
					Link Existing Site
				</CardTitle>
				<CardDescription>
					Pick or type a repository from your GitHub organization and
					assign it to a user. It'll be deployed to Vercel.
				</CardDescription>
			</CardHeader>

			<CardContent>
				<form action={formAction} className="flex flex-col gap-4">
					{/* shadcn Select doesn't emit a native field, so mirror the owner
					    into a hidden input the action reads. The repo Input carries
					    its own value via name="repoName". */}
					<input type="hidden" name="userId" value={userId} />

					<div className="flex flex-col gap-2">
						<Label htmlFor="repo-name">Repository name</Label>
						<Input
							id="repo-name"
							name="repoName"
							list="repo-options"
							value={repoName}
							onChange={(e) => setRepoName(e.target.value)}
							placeholder="Pick from the list or type a name"
							autoComplete="off"
							autoCapitalize="off"
							spellCheck={false}
						/>
						<datalist id="repo-options">
							{repos.map((name) => (
								<option key={name} value={name} />
							))}
						</datalist>
					</div>

					<div className="flex flex-col gap-2">
						<Label htmlFor="user-select">Owner</Label>
						<Select
							value={userId}
							onValueChange={setUserId}
							disabled={noUsers}
						>
							<SelectTrigger id="user-select">
								<SelectValue placeholder="Select a user" />
							</SelectTrigger>
							<SelectContent>
								{users.map((u) => (
									<SelectItem key={u.id} value={u.id}>
										{u.email}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>

					<Button
						type="submit"
						className="transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none"
						disabled={!repoName.trim() || !userId || isPending}
					>
						{isPending ? "Linking…" : "Link & deploy"}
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