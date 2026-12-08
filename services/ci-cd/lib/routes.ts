import type { FileEntry } from "@/services/ci-cd/types";


const PAGE_FILES = /^page\.(tsx?|jsx?)$/;
const ROUTE_FILES = /^route\.(tsx?|jsx?)$/;




interface RouteInfo {
    path: string;
    type: "page" | "api";
    dynamic: boolean;
}




export function extractRoutes(files: FileEntry[]): RouteInfo[] {


    const routes: RouteInfo[] = [];


    for (const file of files) {

        // Must be inside app/
        if (!file.path.startsWith("app/")) continue;

        const segments = file.path.split("/");

        const filename = segments[segments.length - 1];

        // Determine if this is a page or API route
        const isPage = PAGE_FILES.test(filename);

        const isApiRoute = ROUTE_FILES.test(filename);

        if (!isPage && !isApiRoute) continue;

        // Get the directory segments (drop "app" prefix and the filename)
        const dirSegments = segments.slice(1, -1);

        // Skip if any segment starts with _ (private folder)
        if (dirSegments.some((s) => s.startsWith("_"))) continue;

        // Strip route groups — folders wrapped in parentheses
        const routeSegments = dirSegments.filter((s) => !s.startsWith("("));

        const path = "/" + routeSegments.join("/") || "/";

        const dynamic = routeSegments.some((s) => s.includes("["));

        routes.push({
            path: path === "/" ? "/" : path,
            type: isApiRoute ? "api" : "page",
            dynamic,
        });

    }


    // Sort: static pages first, then dynamic, then API
    return routes.sort((a, b) => {
        if (a.type !== b.type) return a.type === "page" ? -1 : 1;
        if (a.dynamic !== b.dynamic) return a.dynamic ? 1 : -1;
        return a.path.localeCompare(b.path);
    });
}







