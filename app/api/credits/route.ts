// @/app/api/credits/route.ts
//
//   GET -> { balance, unlimited, admin } : the signed-in user's credit balance
//          (1 credit = $0.01). unlimited is true for admins, who are never
//          blocked or charged. admin tells the preview to show Next's dev
//          tools, which regular users never see.

import { isAdmin } from "@/lib/auth/admin";
import { auth } from "@/lib/auth/auth";
import { getCreditBalanceByUserId } from "@/lib/db/queries";
import { ChatSDKError } from "@/lib/errors";






export async function GET() {


	const session = await auth();


	if (!session?.user) {
		return new ChatSDKError("unauthorized:chat").toResponse();
	}


	const balance = await getCreditBalanceByUserId({ userId: session.user.id });


	const admin = isAdmin(session);


	return Response.json({ balance, unlimited: admin, admin });


}
