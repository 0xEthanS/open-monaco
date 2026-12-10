# media-guard (extra)

Holds a site to its image rules once its images are kept in a shared media
bucket rather than in its own repository. Off until you add it to the flows.

**What it does.** After every agent run, and again before every Publish, it
looks at the working copy inside the sandbox (`helper.ts`, an injected
`String.raw` script) and:

- removes any image, video, audio or font file the agent put in the site's
  folders (git ignores them on such a site, so they would show in the
  preview and never be published);
- rewrites the bucket's own address for one of this site's images into the
  site's address for it;
- reports what it can't fix (image data pasted into code, an address in
  another site's storage) as `blocked`. Publish refuses while there is any.

`enforce.ts` runs the helper and turns its findings into plain-language
`notes` for the chat and the Publish message.

A site that keeps its images in its own folders (no `media-stored.json`)
answers `mode: "repo"`, and nothing is enforced.

## What the site must have

- `media-stored.json` beside its route table (`content/` by default; the
  folder of `seo.routesFile` or `blog.routesFile` in `harness.config.json`
  if set), shaped `{ base, prefixes, files }`, where `base` is a non-empty
  string and `files` lists the site addresses of the images kept in the
  bucket. That file marks the site as keeping its media there. Without it
  the extra does nothing.
- Images referred to by the site's own address (`/wp-content/uploads/x.jpg`),
  which the site's hosting maps to the bucket.

## What the server must have

- `MEDIA_BASE_URL`: the address the bucket is served at
  (`https://media.example.com`). Only its host is used, to recognise the
  storage's address in a page. Unset, storage addresses aren't recognised,
  but files in the folders are still removed.

## Turning it on

**1. After an agent run:** in `flows/run-agent.ts`, under
`// ==== Check the change ====`, straight after `restoreProtectedPaths`:

```ts
import { enforceMediaRules } from "../extras/media-guard/enforce";

		// The image rules, before the run is judged and recorded. A check
		// that fails to run does not fail the run; Publish runs it again and
		// does refuse.
		const mediaRules = await enforceMediaRules(sandbox).catch((error) => {
			console.log("---------- Media Rules Error: ", error);
			noteEvent(sandbox, "harness", "Media rules error", error);
			return null;
		});
```

To show its notes in the chat, add `mediaNotes: mediaRules?.notes ?? []` to
the `done` result. There are two places for the field, and both still have
their comments from when it was built in:
- `mediaNotes?: string[]` in `AgentRunResult` (`types.ts`, under "What the
  image rules did or found after the run").
- `imageNotes?: string[]` in `HarnessRunResult` (`ai/tools/harness-interface.ts`).
  That file's `IMAGE_NOTICE` already says how the chat model should word them.

**2. Before a Publish:** in `flows/publish.ts`, straight after
`const heldBack = await restoreProtectedPaths(sandbox);`:

```ts
import { enforceMediaRules } from "../extras/media-guard/enforce";

		// Unlike after an agent run, a check that cannot run stops the
		// publish (enforceMediaRules throws).
		const mediaRules = await enforceMediaRules(sandbox);
		if (mediaRules.blocked.length > 0) {
			const first = mediaRules.blocked.slice(0, 4).map((item) => `${item.file} has ${item.what}`).join("; ");
			const more = mediaRules.blocked.length > 4 ? `; and ${mediaRules.blocked.length - 4} more` : "";
			throw new Error(`Nothing was published: ${first}${more}. Ask for it to be changed to use one of the site's photos by its address, or discard the change.`.slice(0, 2000));
		}
```

and add its notes to the message the user sees:
`+ (mediaRules.notes.length > 0 ? \` ${mediaRules.notes.join(" ")}\` : "")`
at the end of `heldBackNote`.

## Changing it

`helper.ts` is code that runs inside the sandbox, kept as a `String.raw`
string, so it can't contain backticks or `${`. Run `node --check` on it
after editing (see the harness README).
