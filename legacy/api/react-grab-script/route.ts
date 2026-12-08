import { NextResponse } from "next/server";




// PASTE YOUR BUILT JS BUNDLE HERE
const REACT_GRAB_BUNDLE = ``;




export async function GET() {
	return new NextResponse(REACT_GRAB_BUNDLE, {
		headers: {
			"Content-Type": "application/javascript",
			"Access-Control-Allow-Origin": "*",
		},
	});
}







