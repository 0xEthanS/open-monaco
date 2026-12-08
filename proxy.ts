import { type NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";
import { 
	REGISTRATION_ENABLED, 
	isDevelopmentEnvironment
} from "@/lib/constants";






// Only these prefixes require a session. Everything else ("/", "/about", etc.) is public.
const PROTECTED_PREFIXES = ["/dashboard", "/api"];






function isProtected(pathname: string) {
	return PROTECTED_PREFIXES.some(
		(prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
	);
}






export async function proxy(request: NextRequest) {


	const { pathname } = request.nextUrl;


	// Playwright starts the dev server and requires a 200 status to
	// begin the tests, so this ensures that the tests can start
	if (pathname.startsWith("/ping")) {
		return new Response("pong", { status: 200 });
	}
	

	// NextAuth's own endpoints must always be reachable
	// (sign-in, callback, session, sign-out)
	if (pathname.startsWith("/api/auth")) {
		return NextResponse.next();
	}


	if (!REGISTRATION_ENABLED && pathname === "/register") {
		return NextResponse.redirect(new URL("/login", request.url));
	}


	const token = await getToken({
		req: request,
		secret: process.env.AUTH_SECRET,
		secureCookie: !isDevelopmentEnvironment,
	});


	// Logged-in users shouldn't land on the auth pages
	if (token && ["/login", "/register"].includes(pathname)) {
		return NextResponse.redirect(new URL("/dashboard", request.url));
	}


	// Public route — let everyone through
	if (!isProtected(pathname)) {
		return NextResponse.next();
	}


	// Protected route with no session
	if (!token) {
		// API calls get a clean 401 instead of an HTML redirect
		if (pathname.startsWith("/api")) {
			return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
		}

		// Page requests go to login, remembering where they were headed
		const loginUrl = new URL("/login", request.url);
		loginUrl.searchParams.set("callbackUrl", request.url);
		return NextResponse.redirect(loginUrl);
	}


	return NextResponse.next();


}






export const config = {
	matcher: [
		"/dashboard",
		"/dashboard/:path*",
		"/api/:path*",
		"/login",
		"/register",
	],
};







