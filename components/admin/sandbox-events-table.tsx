"use client";

// The admin's "Sandbox events" table: things that went wrong in or around a
// site's sandbox, which the harness noticed and carried on from
// (services/dev-environment/sandbox-events.ts). Modelled on the preview
// errors table beside it, with two filters above: by website and by kind.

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
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { DataTablePagination } from "@/components/admin/data-table-pagination";
import { SANDBOX_EVENT_KIND_LABELS, SANDBOX_EVENT_KINDS, type SandboxEventKind } from "@/services/dev-environment/sandbox-events";

// Same serialization contract as the users table: dates are ISO strings.
// One row per distinct event per site; `count` is how many times it was seen.
export type AdminSandboxEventRow = {
	id: string;
	repoName: string;
	kind: string;
	source: string;
	message: string;
	count: number;
	firstSeenAt: string;
	lastSeenAt: string;
};

// Numeric columns read faster right-aligned with tabular figures.
const RIGHT_ALIGNED = new Set(["count"]);

const ALL = "all";

const kindLabel = (kind: string) => SANDBOX_EVENT_KIND_LABELS[kind as SandboxEventKind] ?? kind;

const columns: ColumnDef<AdminSandboxEventRow>[] = [
	{
		accessorKey: "repoName",
		header: "Website",
		cell: ({ row }) => (
			<span className="font-medium">{row.original.repoName}</span>
		),
	},
	{
		accessorKey: "kind",
		header: "Kind",
		cell: ({ row }) => kindLabel(row.original.kind),
	},
	{
		accessorKey: "source",
		header: "What happened",
	},
	{
		accessorKey: "message",
		header: "Detail",
		// The start of it; the full text is in the tooltip.
		cell: ({ row }) =>
			row.original.message ? (
				<div
					className="max-w-md truncate font-mono text-xs"
					title={row.original.message}
				>
					{row.original.message}
				</div>
			) : (
				<span className="text-muted-foreground">—</span>
			),
	},
	{
		accessorKey: "count",
		header: "Times seen",
		cell: ({ row }) => (
			<div className="text-right tabular-nums">{row.original.count}</div>
		),
	},
	{
		accessorKey: "firstSeenAt",
		header: "First seen",
		cell: ({ row }) => new Date(row.original.firstSeenAt).toLocaleString(),
	},
	{
		accessorKey: "lastSeenAt",
		header: "Last seen",
		cell: ({ row }) => new Date(row.original.lastSeenAt).toLocaleString(),
	},
];

export function SandboxEventsTable({ data }: { data: AdminSandboxEventRow[] }) {
	const [sorting, setSorting] = React.useState<SortingState>([]);
	const [site, setSite] = React.useState(ALL);
	const [kind, setKind] = React.useState(ALL);

	const sites = React.useMemo(() => [...new Set(data.map((row) => row.repoName))].sort(), [data]);
	const shown = React.useMemo(
		() => data.filter((row) => (site === ALL || row.repoName === site) && (kind === ALL || row.kind === kind)),
		[data, site, kind]
	);

	const table = useReactTable({
		data: shown,
		columns,
		state: { sorting },
		onSortingChange: setSorting,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
		autoResetPageIndex: true,
		initialState: { pagination: { pageSize: 10 } },
	});

	return (
		<div className="flex flex-col gap-3" data-testid="sandbox-events">
			<div className="flex flex-wrap gap-2">
				<Select value={site} onValueChange={setSite}>
					<SelectTrigger className="w-56" aria-label="Website" data-testid="sandbox-events-site">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>All websites</SelectItem>
						{sites.map((name) => (
							<SelectItem key={name} value={name}>{name}</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Select value={kind} onValueChange={setKind}>
					<SelectTrigger className="w-44" aria-label="Kind" data-testid="sandbox-events-kind">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value={ALL}>All kinds</SelectItem>
						{SANDBOX_EVENT_KINDS.map((value) => (
							<SelectItem key={value} value={value}>{SANDBOX_EVENT_KIND_LABELS[value]}</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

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
									{data.length ? "No events match these filters." : "No sandbox events recorded."}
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
