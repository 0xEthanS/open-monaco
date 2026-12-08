"use client";

import * as React from "react";
import {
	type ColumnDef,
	type ExpandedState,
	type GroupingState,
	type SortingState,
	flexRender,
	getCoreRowModel,
	getExpandedRowModel,
	getGroupedRowModel,
	getPaginationRowModel,
	getSortedRowModel,
	useReactTable,
} from "@tanstack/react-table";
import { ChevronRight } from "lucide-react";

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
export type AdminSiteRow = {
	name: string;
	ownerEmail: string | null;
	chatCount: number;
	messageCount: number;
	lastActivity: string | null;
	createdAt: string;
};

// Numeric columns read faster right-aligned with tabular figures.
const RIGHT_ALIGNED = new Set(["chatCount", "messageCount"]);

const columns: ColumnDef<AdminSiteRow>[] = [
	{
		accessorKey: "ownerEmail",
		header: "Owner",
		// Coalesce here so a site with no owner still groups under a stable key
		// rather than falling into its own null bucket.
		getGroupingValue: (row) => row.ownerEmail ?? "Unassigned",
		cell: ({ row }) => row.original.ownerEmail ?? "Unassigned",
	},
	{
		accessorKey: "name",
		header: "Website",
		cell: ({ row }) => (
			<span className="font-medium">{row.original.name}</span>
		),
		// On a group header row this column aggregates to "N site(s)".
		aggregationFn: "count",
		aggregatedCell: ({ getValue }) => (
			<span className="text-muted-foreground">
				{getValue<number>()} site{getValue<number>() === 1 ? "" : "s"}
			</span>
		),
	},
	{
		accessorKey: "chatCount",
		header: "Chats",
		cell: ({ row }) => (
			<div className="text-right tabular-nums">{row.original.chatCount}</div>
		),
		aggregationFn: "sum",
		aggregatedCell: ({ getValue }) => (
			<div className="text-right font-medium tabular-nums">
				{getValue<number>()}
			</div>
		),
	},
	{
		accessorKey: "messageCount",
		header: "Messages",
		cell: ({ row }) => (
			<div className="text-right tabular-nums">
				{row.original.messageCount}
			</div>
		),
		aggregationFn: "sum",
		aggregatedCell: ({ getValue }) => (
			<div className="text-right font-medium tabular-nums">
				{getValue<number>()}
			</div>
		),
	},
	{
		accessorKey: "lastActivity",
		header: "Last activity",
		cell: ({ row }) =>
			row.original.lastActivity ? (
				new Date(row.original.lastActivity).toLocaleDateString()
			) : (
				<span className="text-muted-foreground">—</span>
			),
		// ISO strings compare correctly lexicographically, so "most recent in the
		// group" is just the max string. Custom fn because the built-in max is
		// meant for numbers and skips nulls awkwardly.
		aggregationFn: (columnId, leafRows) => {
			let latest: string | null = null;
			for (const leaf of leafRows) {
				const value = leaf.getValue<string | null>(columnId);
				if (value && (latest === null || value > latest)) {
					latest = value;
				}
			}
			return latest;
		},
		aggregatedCell: ({ getValue }) => {
			const value = getValue<string | null>();
			return value ? (
				new Date(value).toLocaleDateString()
			) : (
				<span className="text-muted-foreground">—</span>
			);
		},
	},
	{
		accessorKey: "createdAt",
		header: "Created",
		cell: ({ row }) =>
			new Date(row.original.createdAt).toLocaleDateString(),
		// No meaningful aggregate for a group; render nothing on the header row
		// (and never touch row.original, which is undefined on group rows).
		aggregatedCell: () => null,
	},
];

export function SitesTable({ data }: { data: AdminSiteRow[] }) {
	const [grouping, setGrouping] = React.useState<GroupingState>([
		"ownerEmail",
	]);
	// `true` expands every group on first render.
	const [expanded, setExpanded] = React.useState<ExpandedState>(true);
	const [sorting, setSorting] = React.useState<SortingState>([]);

	const table = useReactTable({
		data,
		columns,
		state: { grouping, expanded, sorting },
		onGroupingChange: setGrouping,
		onExpandedChange: setExpanded,
		onSortingChange: setSorting,
		getCoreRowModel: getCoreRowModel(),
		getGroupedRowModel: getGroupedRowModel(),
		getExpandedRowModel: getExpandedRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
		// Off because we drive expanded/sorting as controlled state and read the
		// row model during render — the default auto-resets would call a state
		// setter mid-render ("state update on a component that hasn't mounted yet").
		// We also *want* groups to stay expanded rather than reset on data changes.
		autoResetExpanded: false,
		autoResetPageIndex: false,
		initialState: { pagination: { pageSize: 25 } },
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
									className={cn(
										"transition-colors duration-150",
										row.getIsGrouped()
											? "bg-muted/30 hover:bg-muted/40"
											: "hover:bg-muted/50"
									)}
								>
									{row.getVisibleCells().map((cell) => (
										<TableCell key={cell.id} className="py-2.5">
											{cell.getIsGrouped() ? (
												<button
													type="button"
													onClick={row.getToggleExpandedHandler()}
													className="flex items-center gap-1.5 font-medium transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.99] motion-reduce:transition-none"
												>
													<ChevronRight
														className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] data-[expanded=true]:rotate-90 motion-reduce:transition-none"
														data-expanded={row.getIsExpanded()}
													/>
													{flexRender(
														cell.column.columnDef.cell,
														cell.getContext()
													)}
													<span className="text-muted-foreground">
														({row.subRows.length})
													</span>
												</button>
											) : cell.getIsAggregated() ? (
												flexRender(
													cell.column.columnDef.aggregatedCell ??
														cell.column.columnDef.cell,
													cell.getContext()
												)
											) : cell.getIsPlaceholder() ? null : (
												flexRender(
													cell.column.columnDef.cell,
													cell.getContext()
												)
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
									No websites yet.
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