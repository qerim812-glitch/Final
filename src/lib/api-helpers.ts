// Shared request helpers for API routes: JSON responses, input sanitisation,
// and session lookup from an opaque server-issued token.

import { db } from "./db";

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

export function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
    },
  });
}

export function preflight(): Response {
  return new Response(null, { status: 204, headers: SECURITY_HEADERS });
}

export function sanitize(value: unknown, max = 256): string {
  if (typeof value !== "string") return "";
  return value.replace(/[<>]/g, "").trim().slice(0, max);
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length >= 6 && email.length <= 60;
}

export function sessionToken(request: Request): string | null {
  const header = request.headers.get("x-session-token");
  if (!header || header.length > 128) return null;
  return header;
}

export function sessionUserId(request: Request): string | null {
  const token = sessionToken(request);
  return token ? db.resolveSession(token) : null;
}

export async function parseJson<T = Record<string, unknown>>(request: Request): Promise<T | null> {
  try {
    const text = await request.text();
    return text ? (JSON.parse(text) as T) : ({} as T);
  } catch {
    return null;
  }
}
