import { createFileRoute } from "@tanstack/react-router";

import { db } from "../../../lib/db";
import {
  json,
  parseJson,
  preflight,
  requireAdmin,
  safeHttpUrl,
  sanitize,
} from "../../../lib/api-helpers";


type VenueBody = {
  id?: string;
  name?: string;
  image?: string;
  description?: string;
  locationUrl?: string;
  minAge?: number | string;
  maxAge?: number | string;
  activeCount?: number | string;
  totalBookings?: number | string;
  hasLocationsDropdown?: boolean | string;
  op?: string;
};

function toInt(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export const Route = createFileRoute("/api/admin/venues")({
  server: {
    handlers: {
      OPTIONS: async () => preflight(),

      GET: async ({ request }) => {
        if (!requireAdmin(request)) return json({ error: "Admin required" }, 403);
        return json({ venues: db.listVenues() });
      },

      // POST { op: "create"|"update"|"delete", ...venue }
      POST: async ({ request }) => {
        if (!requireAdmin(request)) return json({ error: "Admin required" }, 403);
        const body = await parseJson<VenueBody>(request);
        if (!body) return json({ error: "Invalid body" }, 400);

        const op = sanitize(body.op, 16) || "create";
        const venueId = sanitize(body.id, 64).toLowerCase();
        if (venueId && !/^[a-z0-9-]+$/.test(venueId)) return json({ error: "Invalid id" }, 400);

        if (op === "delete") {
          if (!venueId) return json({ error: "Missing id" }, 400);
          const removed = db.deleteVenue(venueId);
          return removed ? json({ ok: true, venues: db.listVenues() }) : json({ error: "Not found" }, 404);
        }

        const name = sanitize(body.name, 128);
        const image = safeHttpUrl(body.image);
        const description = sanitize(body.description, 1024);
        const locationUrl = safeHttpUrl(body.locationUrl);
        const minAge = clamp(toInt(body.minAge, 18), 0, 120);
        const maxAge = clamp(toInt(body.maxAge, 99), minAge, 120);
        const activeCount = clamp(toInt(body.activeCount, 0), 0, 1_000_000);
        const totalBookings = clamp(toInt(body.totalBookings, 0), 0, 1_000_000_000);
        const hasLocationsDropdown =
          body.hasLocationsDropdown === true || body.hasLocationsDropdown === "true";

        if (op === "update") {
          if (!venueId) return json({ error: "Missing id" }, 400);
          const venue = db.updateVenue(venueId, {
            name,
            image,
            description,
            locationUrl,
            minAge,
            maxAge,
            activeCount,
            totalBookings,
            hasLocationsDropdown,
          });
          if (!venue) return json({ error: "Not found" }, 404);
          return json({ ok: true, venue, venues: db.listVenues() });
        }

        if (!name) return json({ error: "Venue name required" }, 400);
        const base = {
          name,
          image,
          description,
          locationUrl,
          minAge,
          maxAge,
          activeCount,
          totalBookings,
          hasLocationsDropdown,
        };
        const venue = venueId ? db.addVenue({ ...base, id: venueId }) : db.addVenue(base);
        return json({ ok: true, venue, venues: db.listVenues() });
      },
    },
  },
});
