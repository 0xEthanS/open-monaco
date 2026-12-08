import { NextResponse } from "next/server";




// PASTE YOUR BUILT CSS HERE
const REACT_GRAB_STYLES = ``;




export async function GET() {
	return new NextResponse(REACT_GRAB_STYLES, {
		headers: {
			"Content-Type": "text/css",
			"Access-Control-Allow-Origin": "*",
		},
	});
}







