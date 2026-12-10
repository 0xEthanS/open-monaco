# tracking (extra)

Reads and replaces the Google tags a site loads (Google Analytics, Google
Ads, Tag Manager) and its Google Search Console verification codes, with no
agent. Off until you export it and give it a way in from your app.

**What it does.**
- `getTrackingInfo(repoName)` returns the IDs the site loads now. It first
  brings the working copy up to date with `main` when nothing else holds the
  site.
- `setTracking({ repoName, googleTags, tagManagers, siteVerification })`
  replaces them. A list left out is kept as the site has it.
- Like an agent edit, the change is unpublished until Publish. It is an
  undo step labelled with what changed, it shows under Changes, and it takes
  the same run lock as the agent, Publish and Discard, so a busy site
  answers `{ ok: false, busy: true }`.

Only IDs are ever written, never a script. Each ID must have the shape of a
Google one (`G-`, `GT-`, `AW-`, `DC-`, `GTM-`, or a 20–100 character
verification code), and the site checks the shapes again before loading
anything.

`helper.ts` is the in-sandbox half (an injected `String.raw` script).
`tracking.ts` is the server half.

## What the site must have

A `"tracking"` section in its `harness.config.json` (version 1), naming the
`.json` file under `content/` that holds the IDs:

```json
{
	"version": 1,
	"tracking": { "file": "content/tracking.json" }
}
```

The site's own code reads that file and loads the tags. The harness only
writes IDs into it. A site with no `"tracking"` section answers
`{ ok: false, error: "This site is not set up for Google tags yet." }`,
which is how a UI can tell the site has no support for it.

## Turning it on

1. Export it from `services/harness/index.ts`:

   ```ts
   export { getTrackingInfo, setTracking, type TrackingInfo } from "./extras/tracking/tracking";
   ```

2. Call it from your app: a route or a server action. Anything in the app
   that calls it should check the caller may edit that site first (as the
   `app/api/devenv/` routes do with `authorizeRepo`), and check the form's
   input before passing it on. For example, with zod:

   ```ts
   const trackingSchema = z.object({
   	googleTags: z.array(z.string().regex(/^(G|GT|AW|DC)-[A-Z0-9]{4,20}$/)).max(10),
   	tagManagers: z.array(z.string().regex(/^GTM-[A-Z0-9]{4,12}$/)).max(10),
   	// Search Console verification codes: the content of Google's meta tag.
   	siteVerification: z.array(z.string().regex(/^[A-Za-z0-9_-]{20,100}$/)).max(10),
   });
   ```

   (This is the schema the app used before the dashboard pages were removed:
   `saveTracking` in `app/dashboard/pages/actions.ts`, commit `a4c4631`.)

## Changing it

`helper.ts` is code that runs inside the sandbox, kept as a `String.raw`
string, so it can't contain backticks or `${`. Run `node --check` on it
after editing.
