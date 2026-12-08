"use client"

import * as React from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { deployAction, publishAction } from "@/services/ci-cd/actions";

// const fileName = "skate-o-rama";
import { FILES } from "@/services/ci-cd/files";


const actionButtonClass = cn(
    "inline-flex items-center gap-1.5 rounded-md",
    "text-xs font-medium",
    "transition-[transform,background-color,color,opacity] duration-150",
    "active:scale-[0.97]",
    "disabled:pointer-events-none disabled:opacity-40",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
    "text-muted-foreground hover:bg-muted hover:text-foreground",
);




// GitHub repo names: letters, numbers, dots, dashes and underscores only.
const REPO_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;




export function NewButton(){
    const [name, setName] = React.useState("");
    const [isPending, setIsPending] = React.useState(false);

    const repoName = name.trim();
    const isInvalid = repoName !== "" && !REPO_NAME_PATTERN.test(repoName);

    return(
        <div>

            <form
                className="flex flex-col gap-2"
                onSubmit={async (event) => {
                    event.preventDefault();
                    if (!repoName || isInvalid || isPending) {
                        return;
                    }
                    setIsPending(true);
                    try {
                        const result = await deployAction(repoName, FILES);
                        toast.success(`Deployed: ${result.repo}`);
                        setName("");
                    } catch (err) {
                        toast.error(
                            err instanceof Error ? err.message : "Deploy failed"
                        );
                    } finally {
                        setIsPending(false);
                    }
                }}
            >
                <Label htmlFor="new-website-name">Website name</Label>

                <div className="flex items-center gap-2">
                    <Input
                        aria-describedby={isInvalid ? "new-website-name-error" : undefined}
                        aria-invalid={isInvalid}
                        autoCapitalize="off"
                        autoComplete="off"
                        className="max-w-xs"
                        disabled={isPending}
                        id="new-website-name"
                        onChange={(event) => setName(event.target.value)}
                        placeholder="my-new-site"
                        spellCheck={false}
                        value={name}
                    />

                    <button
                        className={cn(actionButtonClass, "h-9 shrink-0 px-3 border")}
                        disabled={!repoName || isInvalid || isPending}
                        style={{ transitionTimingFunction: "var(--ease-out)" }}
                        type="submit"
                    >
                        {isPending ? "Creating…" : "Create New Website"}
                    </button>
                </div>

                {isInvalid && (
                    <p className="text-sm text-destructive" id="new-website-name-error">
                        Use only letters, numbers, dots, dashes and underscores.
                    </p>
                )}
            </form>

        </div>
        
    );
}