// @/components/tracking/google-tag-dialog.tsx
//
// The "Google" button on a site's dashboard page and the dialog it opens:
// the Google tags the site loads (Analytics, Ads, Tag Manager) and its
// Google Search Console verification codes, with a way to add and remove
// each.
//
// The current IDs are read when the dialog opens, not when the page loads:
// reading them wakes the site's environment, and a visit to the dashboard
// should not do that.
//
// Saving makes an unpublished change, like any other edit: it goes live
// when the site's changes are published from a chat.

"use client";

import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { loadTracking, saveTracking } from "@/app/dashboard/pages/actions";






// The shapes Google gives out. The server, the helper that writes the file
// and the site itself all check them again.
const GOOGLE_TAG = /^(G|GT|AW|DC)-[A-Z0-9]{4,20}$/;
const TAG_MANAGER = /^GTM-[A-Z0-9]{4,12}$/;
const VERIFICATION = /^[A-Za-z0-9_-]{20,100}$/;
const MOST = 10;


// Google hands the owner a whole meta tag to copy. Only the code inside it
// is kept, here in the browser, so a tag is never sent or stored.
function verificationCode(typed: string) {
	const value = typed.trim();
	const fromTag = /content\s*=\s*["']([^"']*)["']/i.exec(value);
	return (fromTag ? fromTag[1] : value).trim();
}


type Status = "loading" | "ready" | "saving" | "saved" | "unavailable";






export function GoogleTagDialog({ repoName }: { repoName: string }) {


	const [open, setOpen] = React.useState(false);
	const [status, setStatus] = React.useState<Status>("loading");
	const [googleTags, setGoogleTags] = React.useState<string[]>([]);
	const [tagManagers, setTagManagers] = React.useState<string[]>([]);
	const [siteVerification, setSiteVerification] = React.useState<string[]>([]);
	// What the site had when the dialog opened, to tell whether anything changed.
	const [stored, setStored] = React.useState("");
	const [draft, setDraft] = React.useState("");
	const [codeDraft, setCodeDraft] = React.useState("");
	const [error, setError] = React.useState<string | null>(null);
	const [codeError, setCodeError] = React.useState<string | null>(null);


	const current = JSON.stringify({ googleTags, tagManagers, siteVerification });
	const changed = current !== stored;




	React.useEffect(() => {

		if (!open) {
			return;
		}

		let cancelled = false;
		setStatus("loading");
		setError(null);
		setCodeError(null);
		setDraft("");
		setCodeDraft("");

		loadTracking(repoName).then((result) => {
			if (cancelled) {
				return;
			}
			if (!result.ok) {
				setError(result.error);
				setStatus("unavailable");
				return;
			}
			setGoogleTags(result.googleTags);
			setTagManagers(result.tagManagers);
			setSiteVerification(result.siteVerification);
			setStored(JSON.stringify({ googleTags: result.googleTags, tagManagers: result.tagManagers, siteVerification: result.siteVerification }));
			setStatus("ready");
		});

		return () => {
			cancelled = true;
		};

	}, [open, repoName]);




	// One field for every kind of ID: the prefix says which list it belongs in.
	function add() {

		const id = draft.trim().toUpperCase();
		if (!id) {
			return;
		}

		const isTag = GOOGLE_TAG.test(id);
		if (!isTag && !TAG_MANAGER.test(id)) {
			setError("That is not a Google tag ID. It should look like G-XXXXXXXXXX, AW-123456789 or GTM-XXXXXXX.");
			return;
		}

		const list = isTag ? googleTags : tagManagers;
		if (list.includes(id)) {
			setError(`${id} is already in the list.`);
			return;
		}
		if (list.length >= MOST) {
			setError(`A site can have at most ${MOST} of these.`);
			return;
		}

		if (isTag) {
			setGoogleTags([...googleTags, id]);
		} else {
			setTagManagers([...tagManagers, id]);
		}
		setDraft("");
		setError(null);
		setStatus("ready");

	}


	function remove(id: string) {
		setGoogleTags(googleTags.filter((entry) => entry !== id));
		setTagManagers(tagManagers.filter((entry) => entry !== id));
		setError(null);
		setStatus("ready");
	}


	function addCode() {

		const code = verificationCode(codeDraft);
		if (!code) {
			return;
		}

		if (!VERIFICATION.test(code)) {
			setCodeError("That is not a verification code. Paste the tag Google gave you, or the code inside its content=\"…\".");
			return;
		}
		if (siteVerification.includes(code)) {
			setCodeError("That code is already in the list.");
			return;
		}
		if (siteVerification.length >= MOST) {
			setCodeError(`A site can have at most ${MOST} of these.`);
			return;
		}

		setSiteVerification([...siteVerification, code]);
		setCodeDraft("");
		setCodeError(null);
		setStatus("ready");

	}


	function removeCode(code: string) {
		setSiteVerification(siteVerification.filter((entry) => entry !== code));
		setCodeError(null);
		setStatus("ready");
	}


	async function save() {

		setStatus("saving");
		setError(null);
		setCodeError(null);

		const result = await saveTracking(repoName, { googleTags, tagManagers, siteVerification });
		if (!result.ok) {
			setError(result.error);
			setStatus("ready");
			return;
		}

		setGoogleTags(result.googleTags);
		setTagManagers(result.tagManagers);
		setSiteVerification(result.siteVerification);
		setStored(JSON.stringify({ googleTags: result.googleTags, tagManagers: result.tagManagers, siteVerification: result.siteVerification }));
		setStatus("saved");

	}




	const ids = [...googleTags, ...tagManagers];
	const busy = status === "saving";




	return (
		<Dialog open={open} onOpenChange={setOpen}>

			<DialogTrigger asChild>
				<Button variant="outline" data-testid="google-tag-button">
					Google
				</Button>
			</DialogTrigger>

			<DialogContent>

				<DialogHeader>
					<DialogTitle>Google tags and Search Console</DialogTitle>
					<DialogDescription>
						What connects your site to Google: the tags that report visits, and the code that proves the site is yours.
					</DialogDescription>
				</DialogHeader>


				{status === "loading" && (
					<div className="space-y-2">
						<Skeleton className="h-6 w-48" />
						<Skeleton className="h-9 w-full" />
					</div>
				)}


				{status === "unavailable" && (
					<p className="text-sm text-muted-foreground" data-testid="google-tag-unavailable">
						{error}
					</p>
				)}


				{status !== "loading" && status !== "unavailable" && (
					<div className="space-y-4">

						<div>
							<h3 className="text-sm font-medium">Google tags</h3>
							<p className="text-sm text-muted-foreground">
								The IDs your site reports visits to: Google Analytics, Google Ads and Google Tag Manager. They load on your live site only, never in the preview.
							</p>
						</div>

						<div className="flex flex-wrap gap-2" data-testid="google-tag-list">
							{ids.length === 0 && (
								<p className="text-sm text-muted-foreground">
									This site loads no Google tags.
								</p>
							)}
							{ids.map((id) => (
								<Badge key={id} variant="secondary" className="gap-1 font-mono">
									{id}
									<button
										type="button"
										aria-label={`Remove ${id}`}
										className="rounded-sm px-1 text-muted-foreground hover:text-foreground"
										disabled={busy}
										onClick={() => remove(id)}
									>
										×
									</button>
								</Badge>
							))}
						</div>

						<form
							className="space-y-2"
							onSubmit={(event) => {
								event.preventDefault();
								add();
							}}
						>
							<Label htmlFor="google-tag-id">Add an ID</Label>
							<div className="flex gap-2">
								<Input
									id="google-tag-id"
									value={draft}
									placeholder="G-XXXXXXXXXX"
									autoComplete="off"
									spellCheck={false}
									maxLength={40}
									disabled={busy}
									aria-invalid={error ? true : undefined}
									onChange={(event) => {
										setDraft(event.target.value);
										setError(null);
									}}
								/>
								<Button type="submit" variant="outline" disabled={busy || !draft.trim()}>
									Add
								</Button>
							</div>
						</form>

						{error && (
							<p className="text-sm text-destructive" role="alert">
								{error}
							</p>
						)}

						<div className="border-t pt-4">
							<h3 className="text-sm font-medium">Search Console verification</h3>
							<p className="text-sm text-muted-foreground">
								The code Google Search Console gives you to prove you own the site (its “HTML tag” method). Your site adds the tag to every page.
							</p>
						</div>

						<div className="flex flex-wrap gap-2" data-testid="site-verification-list">
							{siteVerification.length === 0 && (
								<p className="text-sm text-muted-foreground">
									This site has no verification code.
								</p>
							)}
							{siteVerification.map((code) => (
								<Badge key={code} variant="secondary" className="max-w-full gap-1 font-mono" title={code}>
									<span className="truncate">{code}</span>
									<button
										type="button"
										aria-label={`Remove verification code ${code.slice(0, 8)}…`}
										className="rounded-sm px-1 text-muted-foreground hover:text-foreground"
										disabled={busy}
										onClick={() => removeCode(code)}
									>
										×
									</button>
								</Badge>
							))}
						</div>

						<form
							className="space-y-2"
							onSubmit={(event) => {
								event.preventDefault();
								addCode();
							}}
						>
							<Label htmlFor="site-verification-code">Add a code</Label>
							<div className="flex gap-2">
								<Input
									id="site-verification-code"
									value={codeDraft}
									placeholder='<meta name="google-site-verification" content="…" />'
									autoComplete="off"
									spellCheck={false}
									maxLength={300}
									disabled={busy}
									aria-invalid={codeError ? true : undefined}
									onChange={(event) => {
										setCodeDraft(event.target.value);
										setCodeError(null);
									}}
								/>
								<Button type="submit" variant="outline" disabled={busy || !codeDraft.trim()}>
									Add
								</Button>
							</div>
						</form>

						{codeError && (
							<p className="text-sm text-destructive" role="alert">
								{codeError}
							</p>
						)}

						{status === "saved" && !changed && (
							<p className="text-sm text-muted-foreground" role="status">
								Saved as an unpublished change.{" "}
								<Link
									href={`/dashboard/chat?site=${encodeURIComponent(repoName)}`}
									className="underline underline-offset-4 hover:text-foreground"
								>
									Open a chat to review and publish it.
								</Link>
							</p>
						)}

					</div>
				)}


				<DialogFooter>
					<Button variant="outline" onClick={() => setOpen(false)}>
						Close
					</Button>
					{status !== "loading" && status !== "unavailable" && (
						<Button onClick={save} disabled={busy || !changed} data-testid="google-tag-save">
							{busy ? "Saving…" : "Save"}
						</Button>
					)}
				</DialogFooter>

			</DialogContent>

		</Dialog>
	);


}
