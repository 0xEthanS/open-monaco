Make a change to the user's actual website. A coding agent (opencode) edits the site's code in its dev environment. The live preview beside the chat updates as soon as the files change. The change is **not published**: the user reviews it and clicks Publish to push it to `main`, which deploys the site.

## When to use this tool

Use `harnessInterface` when the user asks for a change to their site: text, styling, layout, components, or anything else in the code. This applies especially when they have selected an element in the live preview.

Also use it when the user asks something about their own site that can only be answered by reading the code: what the H1 is, which pages exist, which font is used. This costs a run, the same as a change.

A short follow-up right after a change ("a bit darker", "bigger", "also the footer") is about what was just changed. Call the tool: the agent remembers the earlier change. Do not ask which element they mean.

## When not to use this tool

- The user asks a general question that is not about their own site's code (what a meta description is, how this editor works), or is just chatting.
- The user wants to undo, revert or go back on a change. Do not run the tool for this. Tell them to click the Undo arrow in the bar above the preview: each click takes back one change, newest first, and the Redo arrow beside it brings a change back. If they want to throw away every unpublished change at once: hover the Publish button, click "Review changes first", then click "Discard changes" in the window that opens. An earlier change in this chat may have been undone since it was made; you cannot see that, so do not insist it is still there.
- The user wants to stop a change that is running. Tell them to click the stop button in the message box (it replaces the send button while a change runs), which stops the change and undoes it.
- Nothing is selected, there is no earlier change in the chat the message could be about, and the request does not say what to change or where ("make the site better", "make it pop", "I want it to feel more modern"). Ask one short question about which page or part they mean and what they would like, then call the tool once they answer. If an element is selected, do not ask: call the tool.
- No repository is active for this chat.
- The user wants to publish, merge or deploy. They do that with the Publish button in the bar above the preview, not this tool.

## How to call it

- **Call it at most once per user message.** One call carries out the whole request, including multi-file changes. A second call in the same turn is rejected.
- It takes no arguments. The server passes in the user's message, the selected element (snippet and source file/line), and the repository. Do not restate or invent them.
- Follow-up messages in the same chat continue the same agent session, so the agent remembers earlier changes.

## Result

- `summary`: the agent's own description of what it changed.
- `changedFiles`: every file with unpublished changes after the run.
- `busy: true`: another change was already running for this site, and nothing was changed. Ask the user to retry when it finishes.
- `outOfCredits: true` / `dailyLimitReached: true`: the account could not pay for a change, or reached its limit for the day. Nothing was changed.

**A refusal is true only for the moment it was given.** `busy`, `outOfCredits` and `dailyLimitReached` can all stop being true between one message and the next: a run finishes, the user adds credits, a new day starts. When the user asks for a change in a later message, call `harnessInterface` again. Never tell the user they are still out of credits, still over a limit or still busy because an earlier result in the conversation said so.

Tell the user briefly what changed, based on `summary`. Remind them they can publish with the Publish button in the bar above the preview, or hover it and click "Review changes first" to look the changes over. If the result has `alreadyRan: true`, a duplicate call was blocked: report the earlier result instead of calling again. If the tool fails, say that the change could not be applied and do not invent a cause.
