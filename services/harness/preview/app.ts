// @/services/harness/preview/app.ts
//
// The ONLY file in the preview (the browser side of the harness) that reaches
// into the app around it. ../app.ts is the server side's; that one is
// server-only, so the preview has its own. When you copy the harness into
// another app, this is the file to edit:
//
//   toast            how the preview shows a short message (a sandbox that
//                    could not start, a preview that stopped). Any function
//                    taking { type, description } will do.
//   siteHistoryKey   the SWR key of the site's undo/redo timeline, which the
//                    preview refreshes when a change lands. Return null if
//                    your app has no such list.

export { toast } from "@/components/toast";
export { siteHistoryKey } from "@/hooks/use-site-history";
