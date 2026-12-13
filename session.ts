import type { Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv, Env, SessionUser } from "../env";
import { randomToken, sha256Hex } from "../lib/crypto";
import { all, first, run } from "../lib/db";

const CUSTOMER_TTL_MS = 30 * 24 * 3600 * 1000;
const STAFF_TTL_MS = 12 * 3600 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function sessionCookieName(env: Env): string {
  // Préfixe __Host- : cookie lié à l'hôte, Secure, Path=/ obligatoires.
  return env.APP_ENV === "test" ? "sc_session" : "__Host-sc_session";
}

export async function createSession(c: Context<AppEnv>, userId: string, kind: "customer" | "staff"): Promise<{ csrfToken: string }> {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const now = Date.now();
  const ttl = kind === "staff" ? STAFF_TTL_MS : CUSTOMER_TTL_MS;
  await run(
    c.env.DB,
    `INSERT INTO sessions (id, user_id, csrf_token, ip, user_agent, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    await sha256Hex(token), userId, csrfToken, c.req.header("CF-Connecting-IP") ?? null,
    (c.req.header("User-Agent") ?? "").slice(0, 300), now, now, now + ttl,
  );
  setCookie(c, sessionCookieName(c.env), token, {
    httpOnly: true,
    secure: c.env.APP_ENV !== "test",
    sameSite: "Lax",
    path: "/",
    maxAge: Math.floor(ttl / 1000),
  });
  return { csrfToken };
}

export async function destroySession(c: Context<AppEnv>) {
  const token = getCookie(c, sessionCookieName(c.env));
  if (token) await run(c.env.DB, "UPDATE sessions SET revoked_at = ? WHERE id = ?", Date.now(), await sha256Hex(token));
  deleteCookie(c, sessionCookieName(c.env), { path: "/", secure: c.env.APP_ENV !== "test" });
}

export async function revokeAllSessions(db: D1Database, userId: string, exceptSessionId?: string) {
  await run(
    db,
    "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id != ?",
    Date.now(), userId, exceptSessionId ?? "",
  );
}

interface SessionRow {
  session_id: string; csrf_token: string; expires_at: number; last_seen_at: number;
  id: string; email: string; first_name: string; last_name: string; kind: "customer" | "staff";
  locale: "fr" | "en" | "ar"; status: string; role_id: string | null; rank: number | null; staff_active: number | null;
}

export async function loadSessionUser(c: Context<AppEnv>): Promise<SessionUser | null> {
  const token = getCookie(c, sessionCookieName(c.env));
  if (!token || token.length > 100) return null;
  const sid = await sha256Hex(token);
  const row = await first<SessionRow>(
    c.env.DB,
    `SELECT s.id AS session_id, s.csrf_token, s.expires_at, s.last_seen_at,
            u.id, u.email, u.first_name, u.last_name, u.kind, u.locale, u.status,
            st.role_id, r.rank, st.active AS staff_active
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN staff st ON st.user_id = u.id
     LEFT JOIN roles r ON r.id = st.role_id
     WHERE s.id = ? AND s.revoked_at IS NULL`,
    sid,
  );
  const now = Date.now();
  if (!row || row.expires_at < now || row.status !== "active") return null;
  if (row.kind === "staff" && row.staff_active !== 1) return null;

  let permissions = new Set<string>();
  if (row.kind === "staff" && row.role_id) {
    const perms = await all<{ permission_id: string }>(c.env.DB, "SELECT permission_id FROM role_permissions WHERE role_id = ?", row.role_id);
    permissions = new Set(perms.map((p) => p.permission_id));
  }
  if (now - row.last_seen_at > TOUCH_INTERVAL_MS) {
    const ttl = row.kind === "staff" ? STAFF_TTL_MS : CUSTOMER_TTL_MS;
    // Expiration glissante pour les clients ; durée fixe de 12 h pour le personnel.
    const newExpiry = row.kind === "staff" ? row.expires_at : now + ttl;
    c.executionCtx.waitUntil(run(c.env.DB, "UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?", now, newExpiry, sid).then(() => {}));
  }
  return {
    id: row.id, email: row.email, firstName: row.first_name, lastName: row.last_name, kind: row.kind, locale: row.locale,
    roleId: row.role_id, roleRank: row.rank ?? 0, permissions, sessionId: sid, csrfToken: row.csrf_token,
  };
}
