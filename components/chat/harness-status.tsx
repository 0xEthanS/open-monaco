"use client"

import { Check, CircleAlert, Loader2, Minus, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils";




const HARNESS_STATUS = {
	loading: { label: "Making your change…", Icon: Loader2,    tone: "text-muted-foreground" },
	done:    { label: "Change made", Icon: Check,      tone: "text-foreground" },
	error:   { label: "Change not made",   Icon: CircleAlert, tone: "text-red-500" },
} as const;

// A change that was made and has since been undone (the undo arrow in the
// actions bar). Redo brings back "Change made".
const HARNESS_UNDONE = { label: "Change undone", Icon: Undo2, tone: "text-muted-foreground" } as const;




// A run that finished without changing any file: the agent declined (the
// request was outside what it may edit) or had nothing to do. `changed` is
// false only then; older saved messages have no value and read as before.
const HARNESS_UNCHANGED = { label: "No change made", Icon: Minus, tone: "text-muted-foreground" } as const;






export function HarnessStatus({ status, undone = false, changed }: { status: keyof typeof HARNESS_STATUS; undone?: boolean; changed?: boolean }) {
	const { label, Icon, tone } = status === "done" && changed === false
		? HARNESS_UNCHANGED
		: undone && status === "done"
			? HARNESS_UNDONE
			: HARNESS_STATUS[status] ?? HARNESS_STATUS.loading;
	const isLoading = status === "loading";

	return (
		<div
			className={cn(
				"inline-flex w-fit items-center gap-2 rounded-md px-2.5 py-1 text-sm",
				"bg-muted/40 ring-1 ring-border transition-colors",
				"animate-in fade-in duration-200 motion-safe:slide-in-from-bottom-1",
				tone
			)}
			style={{ animationTimingFunction: "cubic-bezier(0.23, 1, 0.32, 1)" }}
		>
			{/* keyed by status so the icon crossfades when loading → done */}
			<span key={`${status}-${undone}-${changed}`} className="inline-flex animate-in fade-in duration-150">
				<Icon
					aria-hidden
					className={cn(
						"size-3.5",
						isLoading &&
							"animate-[spin_0.7s_linear_infinite] motion-reduce:animate-pulse"
					)}
				/>
			</span>
			<span>{label}</span>
		</div>
	);
}