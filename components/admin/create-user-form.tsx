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
import { ACCOUNT_TYPES, type AccountType, STARTING_CREDITS_BY_ACCOUNT_TYPE } from "@/lib/credits";
import {
	createUserAsAdmin,
	type CreateUserState,
} from "@/app/dashboard/admin/actions";

const initialState: CreateUserState = { status: "idle" };

// What each account type is called in the form.
const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
	regular: "Regular",
	preview: "Preview",
};

export function CreateUserForm() {
	const [state, formAction, isPending] = useActionState(
		createUserAsAdmin,
		initialState
	);
	const formRef = React.useRef<HTMLFormElement>(null);
	// Held here, not left to the form: a form reset does not reach the select.
	const [accountType, setAccountType] = React.useState<AccountType>("regular");

	// Clear the fields after a successful create so the form's ready for the next.
	React.useEffect(() => {
		if (state.status === "success") {
			formRef.current?.reset();
			setAccountType("regular");
		}
	}, [state]);

	return (
		<Card className="shadow-none">
			<CardHeader>
				<CardTitle className="text-base font-medium">
					Register a User
				</CardTitle>
				<CardDescription>
					Create an account for someone during onboarding. They sign in with
					these credentials and can change the password later.
				</CardDescription>
			</CardHeader>

			<CardContent>
				<form
					ref={formRef}
					action={formAction}
					className="flex flex-col gap-4"
				>
					<div className="flex flex-col gap-2">
						<Label htmlFor="new-user-email">Email</Label>
						<Input
							id="new-user-email"
							name="email"
							type="email"
							placeholder="person@example.com"
							autoComplete="off"
							required
						/>
					</div>

					<div className="flex flex-col gap-2">
						<Label htmlFor="new-user-password">Temporary password</Label>
						{/* Plain text on purpose — the admin needs to read this back to
						    hand off to the new user. */}
						<Input
							id="new-user-password"
							name="password"
							type="text"
							placeholder="At least 6 characters"
							autoComplete="off"
							required
						/>
						<p className="text-xs text-muted-foreground">
							You'll share this with the user so they can sign in.
						</p>
					</div>

					<div className="flex flex-col gap-2">
						<Label htmlFor="new-user-account-type">Account type</Label>
						<Select
							name="accountType"
							value={accountType}
							onValueChange={(value) => setAccountType(value as AccountType)}
						>
							<SelectTrigger id="new-user-account-type" data-testid="new-user-account-type">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{ACCOUNT_TYPES.map((type) => (
									<SelectItem key={type} value={type}>
										{ACCOUNT_TYPE_LABELS[type]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<p className="text-xs text-muted-foreground">
							Starts with {STARTING_CREDITS_BY_ACCOUNT_TYPE[accountType].toLocaleString()} credits.
							Admin is not an account type: it is whoever the ADMIN_EMAIL setting names.
						</p>
					</div>

					<Button
						type="submit"
						className="transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none"
						disabled={isPending}
					>
						{isPending ? "Creating…" : "Create account"}
					</Button>

					{state.status !== "idle" && state.status !== "success" && (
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