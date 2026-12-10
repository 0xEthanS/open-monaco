import { type NextRequest, NextResponse } from "next/server";




// There is no sign-in, so nothing here gates a route. The proxy only answers
// Playwright's readiness check.




export function proxy(request: NextRequest) {


	// Playwright starts the dev server and requires a 200 status to
	// begin the tests, so this ensures that the tests can start
	if (request.nextUrl.pathname.startsWith("/ping")) {
		return new Response("pong", { status: 200 });
	}


	return NextResponse.next();


}






export const config = {
	matcher: ["/ping"],
};
