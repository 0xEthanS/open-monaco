// @/lib/auth/local-user.ts
//
// There is no sign-in. Everything the app does is done as one built-in local
// user, whose row is created in the User table the first time it is needed.
// The tables still carry a userId (chats, sites, documents, agent runs), so
// this gives them one to point at.
//
// getLocalSession() returns the same shape NextAuth's auth() used to
// ({ user: { id, type } }), so the call sites that read session.user.id did
// not have to change.

import "server-only";

import { ensureUser } from "@/lib/db/queries";




export const LOCAL_USER_ID = "00000000-0000-0000-0000-000000000001";


export const LOCAL_USER_EMAIL = "local@localhost";




export type UserType = "regular";


export type Session = {
	user: {
		id: string;
		type: UserType;
		email: string;
	};
};




// One insert per server process: after it succeeds the row is known to be there.
let ensured: Promise<void> | null = null;




function ensureLocalUser() {

	if (!ensured) {
		ensured = ensureUser({ id: LOCAL_USER_ID, email: LOCAL_USER_EMAIL })
			.catch((error) => {
				// Let the next call try again instead of caching the failure.
				ensured = null;
				throw error;
			});
	}

	return ensured;
}




export async function getLocalSession(): Promise<Session> {

	await ensureLocalUser();

	return {
		user: {
			id: LOCAL_USER_ID,
			type: "regular",
			email: LOCAL_USER_EMAIL,
		},
	};
}
