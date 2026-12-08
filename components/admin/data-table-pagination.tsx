"use client";

import type { Table } from "@tanstack/react-table";
import {
	ChevronLeft,
	ChevronRight,
	ChevronsLeft,
	ChevronsRight,
} from "lucide-react";

import { Button } from "@/components/ui/button";

// Shared pager for the admin tables. Read-only view, so this stays deliberately
// small: a row count on the left, page position + first/prev/next/last on the
// right. These buttons get clicked repeatedly, so the only motion is press
// feedback — transform-only, strong ease-out, disabled under reduced motion.
const pagerButton =
	"size-8 transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.94] motion-reduce:transition-none";

export function DataTablePagination<TData>({
	table,
}: {
	table: Table<TData>;
}) {
	return (
		<div className="flex items-center justify-between">
			<p className="text-sm text-muted-foreground tabular-nums">
				{table.getFilteredRowModel().rows.length} row(s)
			</p>

			<div className="flex items-center gap-2">
				<span className="text-sm font-medium tabular-nums">
					Page {table.getState().pagination.pageIndex + 1} of{" "}
					{table.getPageCount() || 1}
				</span>

				<Button
					variant="outline"
					size="icon"
					className={pagerButton}
					onClick={() => table.setPageIndex(0)}
					disabled={!table.getCanPreviousPage()}
				>
					<ChevronsLeft className="size-4" />
					<span className="sr-only">First page</span>
				</Button>
				<Button
					variant="outline"
					size="icon"
					className={pagerButton}
					onClick={() => table.previousPage()}
					disabled={!table.getCanPreviousPage()}
				>
					<ChevronLeft className="size-4" />
					<span className="sr-only">Previous page</span>
				</Button>
				<Button
					variant="outline"
					size="icon"
					className={pagerButton}
					onClick={() => table.nextPage()}
					disabled={!table.getCanNextPage()}
				>
					<ChevronRight className="size-4" />
					<span className="sr-only">Next page</span>
				</Button>
				<Button
					variant="outline"
					size="icon"
					className={pagerButton}
					onClick={() => table.setPageIndex(table.getPageCount() - 1)}
					disabled={!table.getCanNextPage()}
				>
					<ChevronsRight className="size-4" />
					<span className="sr-only">Last page</span>
				</Button>
			</div>
		</div>
	);
}