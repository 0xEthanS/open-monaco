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
	scanSiteWithDoctor,
	type DoctorScanState,
} from "@/app/dashboard/admin/actions";

const initialState: DoctorScanState = { status: "idle" };

export function DoctorScanForm({ sites }: { sites: string[] }) {
	const [repoName, setRepoName] = React.useState("");
	const [state, formAction, isPending] = useActionState(
		scanSiteWithDoctor,
		initialState
	);

	const noSites = sites.length === 0;

	return (
		<Card className="shadow-none">
			<CardHeader>
				<CardTitle className="text-base font-medium">
					Scan a Site
				</CardTitle>
				<CardDescription>
					Run React Doctor over a website's code. It only reads the code;
					nothing on the site changes.
				</CardDescription>
			</CardHeader>

			<CardContent>
				<form action={formAction} className="flex flex-col gap-4">
					{/* shadcn Select doesn't emit a native field, so mirror the site
					    into a hidden input the action reads. */}
					<input type="hidden" name="repoName" value={repoName} />

					<div className="flex flex-col gap-2">
						<Label htmlFor="doctor-site-select">Website</Label>
						<Select
							value={repoName}
							onValueChange={setRepoName}
							disabled={noSites}
						>
							<SelectTrigger id="doctor-site-select">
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
						className="transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none"
						disabled={!repoName || isPending}
					>
						{isPending ? "Scanning…" : "Run scan"}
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
