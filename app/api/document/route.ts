// "/api/document"

import { getLocalSession } from "@/lib/auth/local-user";
import {
	deleteDocumentsByIdAfterTimestamp,
	getDocumentsById,
	saveDocument,
} from "@/lib/db/queries";
import { ChatSDKError } from "@/lib/errors";








export async function GET(request: Request) {




	const { 
		searchParams 
	} = new URL(request.url);




	const id = searchParams.get("id");




	if (!id) {
		return new ChatSDKError(
			"bad_request:api",
			"Parameter id is missing"
		).toResponse();
	}




	const documents = await getDocumentsById({ id });




	const [document] = documents;


	if (!document) {
		return new ChatSDKError("not_found:document").toResponse();
	}




	return Response.json(documents, { status: 200 });



}









export async function POST(request: Request) {




	const { searchParams } = new URL(request.url);




	const id = searchParams.get("id");




	if (!id) {
		return new ChatSDKError(
			"bad_request:api",
			"Parameter id is required."
		).toResponse();
	}




	const session = await getLocalSession();




	const {
		content,
		title,
		kind,
	}: { 
		content: string; 
		title: string; 
		kind: "code"
	} = await request.json();




	const document = await saveDocument({
		id,
		content,
		title,
		kind,
		userId: session.user.id,
	});




	return Response.json(document, { status: 200 });




}




export async function DELETE(request: Request) {
	const { searchParams } = new URL(request.url);
	const id = searchParams.get("id");
	const timestamp = searchParams.get("timestamp");

	if (!id) {
		return new ChatSDKError(
			"bad_request:api",
			"Parameter id is required."
		).toResponse();
	}

	if (!timestamp) {
		return new ChatSDKError(
			"bad_request:api",
			"Parameter timestamp is required."
		).toResponse();
	}

	const documentsDeleted = await deleteDocumentsByIdAfterTimestamp({
		id,
		timestamp: new Date(timestamp),
	});

	return Response.json(documentsDeleted, { status: 200 });
}







