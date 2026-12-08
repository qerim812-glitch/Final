import { createFileRoute } from "@tanstack/react-router";

import { db, isAdminEmail } from "../../lib/db";
import { json, parseJson, preflight, sanitize, sessionUserId } from "../../lib/api-helpers";
import { verifyTotp } from "../../lib/totp";

// Dedicated admin login/data endpoint. Separate from /api/user so the public
// account form never gates on admin credentials.
export const Route = createFileRoute("/api/admin")({
  server: {
    handlers: {
      OPTIONS: async () => preflight(),

      // Returns bookings + reports for the admin spreadsheet. Requires a valid
      // admin session token issued by POST.
      GET: async ({ request }) => {
        const userId = sessionUserId(request);
        const user = userId ? db.getUser(userId) : undefined;
        if (!user || !isAdminEmail(user.email)) {
          return json({ error: "Admin required" }, 403);
        }
        const bookings = db.allBookings().map((b) => {
          const owner = db.getUser(b.userId);
          return {
            ...b,
            email: owner?.email ?? "",
            ageRange: owner?.ageRange ?? "",
          };
        });
        return json({ bookings, reports: db.listReports() });
      },

      POST: async ({ request }) => {
        const body = await parseJson<{
          email?: string;
          password?: string;
          code?: string;
        }>(request);
        if (!body) return json({ error: "Invalid request body" }, 400);

        // Accept "admin" shorthand for the primary admin, or any admin email.
        const raw = sanitize(body.email, 128).toLowerCase();
        const email = raw === "admin" ? "admin@socialcircle.al" : raw;
        const password = sanitize(body.password, 128);
        const code = sanitize(body.code, 6);

        const user = await db.authenticate(email, password);
        const codeValid = verifyTotp(process.env.ADMIN_TOTP_SECRET, code);
        if (!user || !isAdminEmail(user.email) || !codeValid) {
          return json({ error: "Invalid admin credentials" }, 401);
        }
        return json({
          user: { userId: user.userId, email: user.email },
          token: db.createSession(user.userId),
        });
      },
    },
  },
});
