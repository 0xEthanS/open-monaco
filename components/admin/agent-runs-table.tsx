"use client";

import * as React from "react";
import {
	type ColumnDef,
	type SortingState,
	flexRender,
	getCoreRowModel,
	getPaginationRowModel,
	getSortedRowModel,
	useReactTable,
} from "@tanstack/react-table";

import { cn } from "@/lib/utils";
import { type RunStep, SLOW_STEP_SECONDS } from "@/services/dev-environment/run-steps";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { DataTablePagination } from "@/components/admin/data-table-pagination";

// Same serialization contract as the users table: dates are ISO strings.
// One row per attempt to run the coding agent on a site.
export type AdminAgentRunRow = {
	id: string;
	repoName: string;
	chatId: string;
	// running | done | busy | timeout | cancelled | failed | abandoned | reverted
	outcome: string;
	detail: string | null;
	costUsd: number | null;
	// The run's longest tool call (services/dev-environment/run-steps.ts).
	// Null for a run that called no tool, and for runs from before 2026-12-02.
	slowestStep: RunStep | null;
	userEmail: string | null;
	startedAt: string;
	endedAt: string | null;
};

// Numeric columns read faster right-aligned with tabular figures.
const RIGHT_ALIGNED = new Set(["costUsd", "took"]);

// Outcomes that mean something went wrong and is worth a look.
const BAD_OUTCOMES = new Set(["failed", "timeout", "abandoned", "reverted"]);

// A run still open after this long has outlived any request that could be
// driving it.
const STUCK_AFTER_MS = 6 * 60 * 1000;

function isStuck(row: AdminAgentRunRow) {
	return row.outcome === "running" && Date.now() - new Date(row.startedAt).getTime() > STUCK_AFTER_MS;
}

const columns: ColumnDef<AdminAgentRunRow>[] = [
	{
		accessorKey: "repoName",
		header: "Website",
		cell: ({ row }) => (
			<span className="font-medium">{row.original.repoName}</span>
		),
	},
	{
		accessorKey: "outcome",
		header: "Outcome",
		cell: ({ row }) => (
			<span
				className={cn(
					(BAD_OUTCOMES.has(row.original.outcome) || isStuck(row.original)) && "text-destructive",
					(row.original.outcome === "busy" || row.original.outcome === "cancelled") && "text-muted-foreground"
				)}
			>
				{isStuck(row.original) ? "running (stuck)" : row.original.outcome}
			</span>
		),
	},
	{
		accessorKey: "detail",
		header: "Detail",
		cell: ({ row }) =>
			row.original.detail ? (
				<div className="max-w-sm truncate text-xs" title={row.original.detail}>
					{row.original.detail}
				</div>
			) : (
				<span className="text-muted-foreground">—</span>
			),
	},
	{
		accessorKey: "userEmail",
		header: "Asked by",
		cell: ({ row }) =>
			row.original.userEmail ?? (
				<span className="text-muted-foreground">—</span>
			),
	},
	{
		accessorKey: "costUsd",
		header: "Cost",
		cell: ({ row }) => (
			<div className="text-right tabular-nums">
				{row.original.costUsd === null ? (
					<span className="text-muted-foreground">—</span>
				) : (
					row.original.costUsd.toLocaleString("en-US", {
						style: "currency",
						currency: "USD",
						minimumFractionDigits: 4,
						maximumFractionDigits: 4,
					})
				)}
			</div>
		),
	},
	{
		id: "took",
		header: "Took",
		cell: ({ row }) => (
			<div className="text-right tabular-nums">
				{row.original.endedAt ? (
					`${Math.max(0, Math.round((new Date(row.original.endedAt).getTime() - new Date(row.original.startedAt).getTime()) / 1000))}s`
				) : (
					<span className="text-muted-foreground">—</span>
				)}
			</div>
		),
	},
	{
		// Where a slow run's time went: its longest single tool call. Amber
		// from SLOW_STEP_SECONDS up (an ordinary step is under five seconds).
		id: "slowestStep",
		header: "Slowest step",
		cell: ({ row }) => {
			const step = row.original.slowestStep;
			if (!step) {
				return <span className="text-muted-foreground">—</span>;
			}
			return (
				<div
					className={cn("max-w-[14rem] truncate text-xs tabular-nums", step.seconds >= SLOW_STEP_SECONDS && "font-medium text-amber-600 dark:text-amber-500")}
					data-testid="agent-run-slowest-step"
					title={`${step.what}\n\n${step.steps} tool ${step.steps === 1 ? "call" : "calls"}, ${step.toolSeconds}s in all`}
				>
					{step.tool} {step.seconds}s
				</div>
			);
		},
	},
	{
		accessorKey: "startedAt",
		header: "Started",
		cell: ({ row }) => new Date(row.original.startedAt).toLocaleString(),
	},
];

export function AgentRunsTable({ data }: { data: AdminAgentRunRow[] }) {
	const [sorting, setSorting] = React.useState<SortingState>([]);

	const table = useReactTable({
		data,
		columns,
		state: { sorting },
		onSortingChange: setSorting,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
		autoResetPageIndex: false,
		initialState: { pagination: { pageSize: 10 } },
	});

	return (
		<div className="flex flex-col gap-3">
			<div className="overflow-hidden rounded-md border">
				<Table>
					<TableHeader>
						{table.getHeaderGroups().map((hg) => (
							<TableRow
								key={hg.id}
								className="border-b hover:bg-transparent"
							>
								{hg.headers.map((header) => (
									<TableHead
										key={header.id}
										className={cn(
											"h-9 text-xs font-medium uppercase tracking-wide text-muted-foreground",
											RIGHT_ALIGNED.has(header.column.id) &&
												"text-right"
										)}
									>
										{header.isPlaceholder
											? null
											: flexRender(
													header.column.columnDef.header,
													header.getContext()
												)}
									</TableHead>
								))}
							</TableRow>
						))}
					</TableHeader>
					<TableBody>
						{table.getRowModel().rows.length ? (
							table.getRowModel().rows.map((row) => (
								<TableRow
									key={row.id}
									className="transition-colors duration-150 hover:bg-muted/50"
								>
									{row.getVisibleCells().map((cell) => (
										<TableCell key={cell.id} className="py-2.5">
											{flexRender(
												cell.column.columnDef.cell,
												cell.getContext()
											)}
										</TableCell>
									))}
								</TableRow>
							))
						) : (
							<TableRow>
								<TableCell
									colSpan={columns.length}
									className="h-24 text-center text-muted-foreground"
								>
									No agent runs recorded.
								</TableCell>
							</TableRow>
						)}
					</TableBody>
				</Table>
			</div>

			<DataTablePagination table={table} />
		</div>
	);
}
