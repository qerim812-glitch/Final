// Shared request helpers for API routes: JSON responses, input sanitisation,
// and session lookup from an opaque server-issued token.

import { db, type User } from "./db";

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

// Admin APIs need both an admin account and a session opened through the
// password + TOTP admin login. A normal sign-in session never qualifies.
export function requireAdmin(request: Request): User | null {
  const token = sessionToken(request);
  const session = token ? db.getSession(token) : null;
  if (!session || !session.admin) return null;
  const user = db.getUser(session.userId);
  return user && user.isAdmin ? user : null;
}

// Accepts only http(s) URLs, so a stored value can never become a
// javascript: link or similar when rendered.
export function safeHttpUrl(value: unknown, max = 1024): string {
  const raw = typeof value === "string" ? value.trim().slice(0, max) : "";
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : "";
  } catch {
    return "";
  }
}

export async function parseJson<T = Record<string, unknown>>(request: Request): Promise<T | null> {
  try {
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > 64 * 1024) return null;
    const text = await request.text();
    if (text.length > 64 * 1024) return null;
    return text ? (JSON.parse(text) as T) : ({} as T);
  } catch {
    return null;
  }
}
