"use client";

import * as React from "react";
import {
	type Column,
	type ColumnDef,
	type SortingState,
	type VisibilityState,
	flexRender,
	getCoreRowModel,
	getPaginationRowModel,
	getSortedRowModel,
	useReactTable,
} from "@tanstack/react-table";
import { ArrowUpDown, ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { DataTablePagination } from "@/components/admin/data-table-pagination";

// Row shape is serialized on the server — dates arrive as ISO strings so nothing
// depends on Date objects surviving the server→client boundary.
export type AdminUserRow = {
	id: string;
	email: string;
	role: "admin" | "regular" | "preview";
	siteCount: number;
	chatCount: number;
	messageCount: number;
	// Credits left (1 credit = $0.01). Admins are never charged, so theirs
	// is shown as "Unlimited".
	creditBalance: number;
	// What the user's harness runs have really cost in agent usage (USD).
	usageCostUsd: number;
	lastActivity: string | null;
};

// Numeric columns read faster right-aligned with tabular figures.
const RIGHT_ALIGNED = new Set(["siteCount", "chatCount", "messageCount", "creditBalance", "usageCostUsd"]);

function SortHeader({
	column,
	label,
	align = "left",
}: {
	column: Column<AdminUserRow, unknown>;
	label: string;
	align?: "left" | "right";
}) {
	// Sorting is user-initiated and occasional; the only motion is the press
	// feedback, tuned to emil's button timing (transform-only, strong ease-out).
	return (
		<Button
			variant="ghost"
			size="sm"
			className={cn(
				"h-7 gap-1 px-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground",
				"transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none",
				align === "right" ? "-mr-1.5" : "-ml-1.5"
			)}
			onClick={() => column.toggleSorting(column.getIsSorted() === "asc")}
		>
			{label}
			<ArrowUpDown className="size-3 opacity-60" />
		</Button>
	);
}

const columns: ColumnDef<AdminUserRow>[] = [
	{
		accessorKey: "email",
		header: ({ column }) => <SortHeader column={column} label="Email" />,
		cell: ({ row }) => (
			<span className="font-medium">{row.original.email}</span>
		),
	},
	{
		accessorKey: "role",
		header: "Role",
		cell: ({ row }) =>
			row.original.role === "admin" ? (
				<Badge>Admin</Badge>
			) : row.original.role === "preview" ? (
				<Badge variant="outline">Preview</Badge>
			) : (
				<Badge variant="secondary">Regular</Badge>
			),
	},
	{
		accessorKey: "siteCount",
		header: ({ column }) => (
			<SortHeader column={column} label="Sites" align="right" />
		),
		cell: ({ row }) => (
			<div className="text-right tabular-nums">{row.original.siteCount}</div>
		),
	},
	{
		accessorKey: "chatCount",
		header: ({ column }) => (
			<SortHeader column={column} label="Chats" align="right" />
		),
		cell: ({ row }) => (
			<div className="text-right tabular-nums">{row.original.chatCount}</div>
		),
	},
	{
		accessorKey: "messageCount",
		header: ({ column }) => (
			<SortHeader column={column} label="Messages" align="right" />
		),
		cell: ({ row }) => (
			<div className="text-right tabular-nums">
				{row.original.messageCount}
			</div>
		),
	},
	{
		accessorKey: "creditBalance",
		header: ({ column }) => (
			<SortHeader column={column} label="Credits" align="right" />
		),
		cell: ({ row }) => (
			<div
				className={cn(
					"text-right tabular-nums",
					row.original.role !== "admin" && row.original.creditBalance <= 0 && "text-destructive"
				)}
			>
				{row.original.role === "admin"
					? "Unlimited"
					: row.original.creditBalance.toLocaleString()}
			</div>
		),
	},
	{
		accessorKey: "usageCostUsd",
		header: ({ column }) => (
			<SortHeader column={column} label="Usage cost" align="right" />
		),
		cell: ({ row }) => (
			<div className="text-right tabular-nums">
				{row.original.usageCostUsd.toLocaleString("en-US", {
					style: "currency",
					currency: "USD",
					// Runs cost fractions of a cent, so cents alone hide most of
					// the figure. The database keeps full precision.
					minimumFractionDigits: 4,
					maximumFractionDigits: 4,
				})}
			</div>
		),
	},
	{
		accessorKey: "lastActivity",
		header: ({ column }) => (
			<SortHeader column={column} label="Last active" />
		),
		cell: ({ row }) =>
			row.original.lastActivity ? (
				new Date(row.original.lastActivity).toLocaleDateString()
			) : (
				<span className="text-muted-foreground">—</span>
			),
	},
];

export function UsersTable({ data }: { data: AdminUserRow[] }) {
	const [sorting, setSorting] = React.useState<SortingState>([]);
	const [columnVisibility, setColumnVisibility] =
		React.useState<VisibilityState>({});

	const table = useReactTable({
		data,
		columns,
		state: { sorting, columnVisibility },
		onSortingChange: setSorting,
		onColumnVisibilityChange: setColumnVisibility,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		getPaginationRowModel: getPaginationRowModel(),
		autoResetPageIndex: false,
		initialState: { pagination: { pageSize: 10 } },
	});

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-center justify-end">
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							variant="outline"
							size="sm"
							className="transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] motion-reduce:transition-none"
						>
							Columns
							<ChevronDown className="ml-1 size-3.5 opacity-60" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						{table
							.getAllColumns()
							.filter((c) => c.getCanHide())
							.map((column) => (
								<DropdownMenuCheckboxItem
									key={column.id}
									className="capitalize"
									checked={column.getIsVisible()}
									onCheckedChange={(v) => column.toggleVisibility(!!v)}
								>
									{column.id}
								</DropdownMenuCheckboxItem>
							))}
					</DropdownMenuContent>
				</DropdownMenu>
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
											"h-9",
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
									No users yet.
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