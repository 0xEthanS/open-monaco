import { memo } from "react";
import {
	FileIcon,
	LoaderIcon,
	MessageIcon,
	PencilEditIcon,
} from "@/components/icons";
import { useArtifact } from "@/hooks/use-artifact";
import { cn } from "@/lib/utils";






/*
 * Custom ease-out — cubic-bezier(0.23, 1, 0.32, 1)
 */
const EASE_OUT = "cubic-bezier(0.23,1,0.32,1)";




/*
 * Shared base class for both tool result and tool call buttons.
 * These are occasional-click targets so they get standard hover
 * feedback and press scale per Emil's framework.
 */
const toolButtonClass = cn(
	"flex w-fit cursor-pointer flex-row items-start gap-3",
	"rounded-xl border border-border/60 bg-background px-3 py-2",
	"text-left text-sm",
	"transition-[transform,background-color,box-shadow] duration-150",
	"hover:bg-muted/50",
	"active:scale-[0.98]",
	"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
);






const getActionText = (
	type: "create" | "update" | "request-suggestions",
	tense: "present" | "past"
) => {
	switch (type) {
		case "create":
			return tense === "present" ? "Creating" : "Created";
		case "update":
			return tense === "present" ? "Updating" : "Updated";
		case "request-suggestions":
			return tense === "present"
				? "Adding suggestions"
				: "Added suggestions to";
		default:
			return null;
	}
};






type DocumentToolResultProps = {
	type: "create" | "update" | "request-suggestions";
	result: {
		id: string;
		title: string;
		kind: "code";
	};
	count: any;
};






function PureDocumentToolResult(
	{
		type,
		result,
		count,
	}: DocumentToolResultProps
) {


	const { setArtifact } = useArtifact();




	return (
		<button
			className={toolButtonClass}
			onClick={() => {
				setArtifact((currentArtifact) => ({
					...currentArtifact,
					documentId: result.id,
					kind: result.kind,
					title: result.title,
					isVisible: true,
					status: "idle",
					requestedVersionIndex: count,
				}));
			}}
			style={{ transitionTimingFunction: EASE_OUT }}
			type="button"
		>
			<div className="mt-1 text-muted-foreground">
				{type === "create" ? (
					<FileIcon />
				) : type === "update" ? (
					<PencilEditIcon />
				) : type === "request-suggestions" ? (
					<MessageIcon />
				) : null}
			</div>

			<div className="text-left">
				<span>

					
					{getActionText(type, "past")} &ldquo;{result.title}&rdquo;


				</span>
				<span className="ml-1.5 text-xs text-muted-foreground">
					v{count + 1}
				</span>
			</div>
		</button>
	);
}






export const DocumentToolResult = memo(PureDocumentToolResult, () => true);






type DocumentToolCallProps = {
	type: "create" | "update" | "request-suggestions";
	args:
		| { title: string; kind: "code" }
		| { id: string; description: string }
		| { documentId: string };
};






function PureDocumentToolCall(
	{ 
		type, 
		args 
	}: DocumentToolCallProps
) {


	const { setArtifact } = useArtifact();




	return (
		<button
			className={cn(toolButtonClass, "justify-between")}
			onClick={() => {
				setArtifact((currentArtifact) => ({
					...currentArtifact,
					isVisible: true,
				}));
			}}
			style={{ transitionTimingFunction: EASE_OUT }}
			type="button"
		>
			<div className="flex flex-row items-start gap-3">
				<div className="mt-1 text-muted-foreground">
					{type === "create" ? (
						<FileIcon />
					) : type === "update" ? (
						<PencilEditIcon />
					) : type === "request-suggestions" ? (
						<MessageIcon />
					) : null}
				</div>

				<div className="text-left">
					{`${getActionText(type, "present")} ${
						type === "create" && "title" in args && args.title
							? `"${args.title}"`
							: type === "update" && "description" in args
								? `"${args.description}"`
								: type === "request-suggestions"
									? "for document"
									: ""
					}`}
				</div>
			</div>

			<div className="mt-1 animate-spin">
				<LoaderIcon />
			</div>
		</button>
	);
}






export const DocumentToolCall = memo(PureDocumentToolCall, () => true);







