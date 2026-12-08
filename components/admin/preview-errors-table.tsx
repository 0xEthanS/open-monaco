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
// One row per distinct error per site; `count` is how many times it was seen.
export type AdminPreviewErrorRow = {
	id: string;
	repoName: string;
	kind: string;
	path: string;
	message: string;
	count: number;
	lastUserEmail: string | null;
	firstSeenAt: string;
	lastSeenAt: string;
};

// Numeric columns read faster right-aligned with tabular figures.
const RIGHT_ALIGNED = new Set(["count"]);

const columns: ColumnDef<AdminPreviewErrorRow>[] = [
	{
		accessorKey: "repoName",
		header: "Website",
		cell: ({ row }) => (
			<span className="font-medium">{row.original.repoName}</span>
		),
	},
	{
		accessorKey: "message",
		header: "Error",
		// Messages can run to thousands of characters (stack traces, React's
		// hydration diff). Show the start; the full text is in the tooltip.
		cell: ({ row }) => (
			<div
				className="max-w-md truncate font-mono text-xs"
				title={row.original.message}
			>
				{row.original.message}
			</div>
		),
	},
	{
		accessorKey: "path",
		header: "Page",
		cell: ({ row }) => (
			<span className="font-mono text-xs">{row.original.path}</span>
		),
	},
	{
		accessorKey: "kind",
		header: "Type",
	},
	{
		accessorKey: "count",
		header: "Times seen",
		cell: ({ row }) => (
			<div className="text-right tabular-nums">{row.original.count}</div>
		),
	},
	{
		accessorKey: "lastUserEmail",
		header: "Last seen by",
		cell: ({ row }) =>
			row.original.lastUserEmail ?? (
				<span className="text-muted-foreground">—</span>
			),
	},
	{
		accessorKey: "lastSeenAt",
		header: "Last seen",
		cell: ({ row }) => new Date(row.original.lastSeenAt).toLocaleString(),
	},
];

export function PreviewErrorsTable({ data }: { data: AdminPreviewErrorRow[] }) {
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
									No preview errors recorded.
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
