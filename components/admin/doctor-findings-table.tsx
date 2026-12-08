"use client";

import * as React from "react";
import { useActionState } from "react";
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
import { Button } from "@/components/ui/button";
import {
	fixDoctorFindingAction,
	type DoctorScanState,
} from "@/app/dashboard/admin/actions";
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
// One row per finding from each site's latest scan. A scan with nothing to
// report still gets one row (finding fields null), so the site shows up as
// scanned; `note` then says "No findings" or why the scan was incomplete.
export type AdminDoctorFindingRow = {
	id: string;
	repoName: string;
	scannedAt: string;
	// React Doctor's id for the finding; what the Fix button sends.
	fingerprint: string | null;
	title: string | null;
	message: string | null;
	help: string | null;
	rule: string | null;
	category: string | null;
	severity: string | null;
	filePath: string | null;
	line: number | null;
	note: string | null;
};

const RIGHT_ALIGNED = new Set<string>([]);

const initialFixState: DoctorScanState = { status: "idle" };

const baseColumns: ColumnDef<AdminDoctorFindingRow>[] = [
	{
		accessorKey: "repoName",
		header: "Website",
		cell: ({ row }) => (
			<span className="font-medium">{row.original.repoName}</span>
		),
	},
	{
		accessorKey: "title",
		header: "Finding",
		// The short title; React Doctor's explanation and suggested fix are in
		// the tooltip.
		cell: ({ row }) =>
			row.original.title ? (
				<div
					className="max-w-sm truncate"
					title={[row.original.message, row.original.help, row.original.rule]
						.filter(Boolean)
						.join("\n\n")}
				>
					{row.original.title}
				</div>
			) : (
				<span className="text-muted-foreground">{row.original.note}</span>
			),
	},
	{
		accessorKey: "filePath",
		header: "File",
		cell: ({ row }) =>
			row.original.filePath ? (
				<span className="font-mono text-xs">
					{row.original.filePath}
					{row.original.line ? `:${row.original.line}` : ""}
				</span>
			) : (
				<span className="text-muted-foreground">—</span>
			),
	},
	{
		accessorKey: "category",
		header: "Category",
		cell: ({ row }) =>
			row.original.category ?? (
				<span className="text-muted-foreground">—</span>
			),
	},
	{
		accessorKey: "severity",
		header: "Severity",
		cell: ({ row }) =>
			row.original.severity ? (
				<span
					className={cn(
						row.original.severity === "error" && "text-destructive"
					)}
				>
					{row.original.severity}
				</span>
			) : (
				<span className="text-muted-foreground">—</span>
			),
	},
	{
		accessorKey: "scannedAt",
		header: "Scanned",
		cell: ({ row }) => new Date(row.original.scannedAt).toLocaleString(),
	},
];

export function DoctorFindingsTable({ data }: { data: AdminDoctorFindingRow[] }) {
	const [sorting, setSorting] = React.useState<SortingState>([]);

	// One fix runs at a time: every Fix button shares this action state, so
	// they are all disabled while a run is in progress (it can take minutes).
	const [fixState, fixAction, isFixing] = useActionState(
		fixDoctorFindingAction,
		initialFixState
	);

	const columns = React.useMemo<ColumnDef<AdminDoctorFindingRow>[]>(
		() => [
			...baseColumns,
			{
				id: "fix",
				header: "",
				cell: ({ row }) =>
					row.original.fingerprint ? (
						<form action={fixAction} className="flex justify-end">
							<input type="hidden" name="repoName" value={row.original.repoName} />
							<input type="hidden" name="fingerprint" value={row.original.fingerprint} />
							<Button
								type="submit"
								variant="outline"
								size="sm"
								disabled={isFixing}
								className="transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none"
							>
								{isFixing ? "Fixing…" : "Fix"}
							</Button>
						</form>
					) : null,
			},
		],
		[fixAction, isFixing]
	);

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
			{isFixing && (
				<p className="text-sm text-muted-foreground">
					Fixing one finding. This can take a few minutes; the fix is kept
					only if it passes every check.
				</p>
			)}
			{!isFixing && fixState.status === "error" && (
				<p className="text-sm text-destructive">{fixState.message}</p>
			)}
			{!isFixing && fixState.status === "success" && (
				<p className="text-sm text-emerald-600">{fixState.message}</p>
			)}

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
									No sites scanned yet.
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
