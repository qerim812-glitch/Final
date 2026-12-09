import { createFileRoute } from "@tanstack/react-router";

import { db, publicUser } from "../../lib/db";
import {
  isValidEmail,
  json,
  parseJson,
  preflight,
  sanitize,
  sessionToken,
  sessionUserId,
} from "../../lib/api-helpers";

const VALID_AGES = new Set(["18-24", "25-30", "31-36", "37+"]);

export const Route = createFileRoute("/api/profile")({
  server: {
    handlers: {
      OPTIONS: async () => preflight(),

      // Update the signed-in user's email / password / age range from the
      // account page's profile form.
      POST: async ({ request }) => {
        const userId = sessionUserId(request);
        if (!userId) return json({ error: "Not authenticated" }, 401);
        const user = db.getUser(userId);
        if (!user) return json({ error: "Unknown user" }, 404);

        const body = await parseJson<{
          email?: string;
          password?: string;
          currentPassword?: string;
          ageRange?: string;
        }>(request);
        if (!body) return json({ error: "Invalid request body" }, 400);

        // Admin accounts are managed through secrets, not this form.
        if (user.isAdmin && (body.email !== undefined || body.password !== undefined)) {
          return json({ error: "Admin credentials cannot be changed here" }, 403);
        }

        const emailChanged =
          body.email !== undefined && sanitize(body.email).toLowerCase() !== user.email;
        // Changing the sign-in email or password requires the current password,
        // so a stolen session token alone cannot take over the account.
        if (emailChanged || body.password !== undefined) {
          const current = typeof body.currentPassword === "string" ? body.currentPassword : "";
          if (!(await db.verifyUserPassword(userId, current))) {
            return json({ error: "Current password is incorrect" }, 403);
          }
        }

        if (emailChanged) {
          const email = sanitize(body.email).toLowerCase();
          if (!isValidEmail(email)) return json({ error: "Invalid email format" }, 400);
          if (db.findUserByEmail(email)) return json({ error: "That email is already in use" }, 409);
          db.updateUser(userId, { email });
        }
        if (body.ageRange !== undefined) {
          const ageRange = sanitize(body.ageRange, 16);
          if (!VALID_AGES.has(ageRange)) return json({ error: "Invalid age range" }, 400);
          db.updateUser(userId, { ageRange });
        }
        if (body.password !== undefined) {
          const password = sanitize(body.password, 128);
          if (password.length < 8) return json({ error: "Password must be at least 8 characters" }, 400);
          await db.updateUserPassword(userId, password);
          db.revokeOtherSessions(userId, sessionToken(request));
        }

        db.addActivity(userId, "profile_updated");
        const refreshed = db.getUser(userId)!;
        return json({ user: publicUser(refreshed) });
      },
    },
  },
});
