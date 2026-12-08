// @/lib/auth/admin.ts
import "server-only";


// Minimal admin check: a single admin identified by the ADMIN_EMAIL env var.

// Authorization (what you're allowed to do) is intentionally kept separate from
// UserType / session.user.type (how you authenticated — guest vs registered).
// An admin is also a normal registered user; this just grants extra reach.

// When you outgrow a single env-var admin, replace the body with a role-column
// check (e.g. session.user.role === "admin"). Every call site stays the same.

// Fails closed: if ADMIN_EMAIL is unset, nobody is an admin.




export function isAdmin(
	session: { user?: { email?: string | null } | null } | null
): boolean {
	const adminEmail = process.env.ADMIN_EMAIL;

	if (!adminEmail) {
		return false;
	}

	return session?.user?.email === adminEmail;
}







