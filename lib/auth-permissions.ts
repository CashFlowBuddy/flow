// Maps the app's own uppercase role values (USER/ADMIN, Prisma enum Role)
// onto the better-auth admin plugin's permission system.
import { createAccessControl } from "better-auth/plugins/access";
import { defaultStatements, adminAc } from "better-auth/plugins/admin/access";

const statement = {
  ...defaultStatements,
} as const;

export const ac = createAccessControl(statement);

/** Full admin permissions (ban, unban, sessions, etc.). */
export const ADMIN_ROLE = ac.newRole({
  ...adminAc.statements,
});

/** Regular users get no admin permissions. */
export const USER_ROLE = ac.newRole({
  user: [],
  session: [],
});
