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

export const Route = createFileRoute("/api/user")({
  server: {
    handlers: {
      OPTIONS: async () => preflight(),

      // Return the authenticated user, with bookings so the account page can
      // render without a second round-trip.
      GET: async ({ request }) => {
        const userId = sessionUserId(request);
        const user = userId ? db.getUser(userId) : undefined;
        if (!user) return json({ user: null, bookings: [], favorites: [] });
        return json({
          user: publicUser(user),
          bookings: db.listBookings(user.userId),
          favorites: db.listFavorites(user.userId),
        });
      },

      // Register or sign in. Both paths return an opaque session token that the
      // browser sends back in the x-session-token header.
      POST: async ({ request }) => {
        const body = await parseJson<{
          email?: string;
          password?: string;
          ageRange?: string;
          action?: string;
        }>(request);
        if (!body) return json({ error: "Invalid request body" }, 400);

        if (body.action === "logout") {
          const token = sessionToken(request);
          if (token) db.revokeSession(token);
          return json({ ok: true });
        }

        const email = sanitize(body.email).toLowerCase();
        const password = sanitize(body.password, 128);
        const ageRange = sanitize(body.ageRange, 16);

        if (!isValidEmail(email)) return json({ error: "Invalid email format" }, 400);
        if (password.length < (body.action === "login" ? 1 : 8)) {
          return json({ error: "Password must be at least 8 characters" }, 400);
        }

        if (body.action === "login") {
          if (db.isLoginLocked(email)) {
            return json({ error: "Too many failed attempts. Try again in 15 minutes." }, 429);
          }
          const existing = await db.authenticate(email, password);
          if (!existing) return json({ error: "Invalid email or password" }, 401);
          return json({ user: publicUser(existing), token: db.createSession(existing.userId) });
        }

        // Never overwrite an existing account from an unauthenticated request.
        if (db.findUserByEmail(email)) {
          return json({ error: "An account with this email already exists. Sign in instead." }, 409);
        }

        const safeAge = VALID_AGES.has(ageRange) ? ageRange : "";
        const user = await db.createUser(email, password, safeAge);
        db.addActivity(user.userId, "registered");
        return json({ user: publicUser(user), token: db.createSession(user.userId) });
      },

      DELETE: async ({ request }) => {
        const userId = sessionUserId(request);
        if (!userId) return json({ error: "Not authenticated" }, 401);
        db.deleteUser(userId);
        return json({ ok: true });
      },
    },
  },
});
