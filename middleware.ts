import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../env";
import { forbidden, unauthorized } from "../lib/errors";
import { timingSafeEqual } from "../lib/crypto";
import { loadSessionUser } from "./session";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Charge la session et applique les protections CSRF sur toutes les requêtes modifiantes. */
export const sessionMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await loadSessionUser(c);
  c.set("user", user);

  if (!SAFE_METHODS.has(c.req.method) && !c.req.path.startsWith("/api/webhooks/")) {
    // 1) Vérification d'origine : la requête doit venir de notre propre site.
    const origin = c.req.header("Origin");
    const expected = new URL(c.req.url).origin;
    const allowed = [expected, c.env.PUBLIC_BASE_URL].filter(Boolean);
    if (!origin || !allowed.includes(origin)) throw forbidden("Origine de la requête refusée.");
    // 2) Jeton CSRF lié à la session (double protection pour les utilisateurs connectés).
    if (user) {
      const header = c.req.header("X-CSRF-Token") ?? "";
      if (!timingSafeEqual(header, user.csrfToken)) throw forbidden("Jeton de sécurité invalide. Rechargez la page.");
    }
  }
  await next();
};

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.get("user")) throw unauthorized();
  await next();
};

export const requireStaff: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = c.get("user");
  if (!user) throw unauthorized();
  if (user.kind !== "staff") throw forbidden();
  await next();
};

/** Exige au moins une des permissions listées. */
export function requirePermission(...perms: string[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (!user) throw unauthorized();
    if (user.kind !== "staff" || !perms.some((p) => user.permissions.has(p))) throw forbidden();
    await next();
  };
}

export function can(user: { permissions: Set<string> } | null, perm: string): boolean {
  return !!user && user.permissions.has(perm);
}
