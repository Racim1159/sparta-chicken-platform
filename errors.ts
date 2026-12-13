import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError } from "zod";

/** Erreur métier renvoyée au client avec un code stable et un message lisible. */
export class AppError extends Error {
  constructor(
    public status: ContentfulStatusCode,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (code: string, message: string, details?: unknown) => new AppError(400, code, message, details);
export const unauthorized = (message = "Authentification requise.") => new AppError(401, "unauthorized", message);
export const forbidden = (message = "Accès refusé.") => new AppError(403, "forbidden", message);
export const notFound = (message = "Ressource introuvable.") => new AppError(404, "not_found", message);
export const conflict = (code: string, message: string, details?: unknown) => new AppError(409, code, message, details);
export const tooMany = (message = "Trop de tentatives. Réessayez plus tard.") => new AppError(429, "rate_limited", message);
export const unavailable = (code: string, message: string) => new AppError(503, code, message);

export function handleError(err: Error, c: Context) {
  if (err instanceof AppError) {
    return c.json({ error: { code: err.code, message: err.message, details: err.details } }, err.status);
  }
  if (err instanceof ZodError) {
    return c.json(
      {
        error: {
          code: "validation_error",
          message: "Certaines informations sont invalides.",
          details: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
      },
      400,
    );
  }
  console.error(JSON.stringify({ level: "error", requestId: c.get("requestId"), message: err.message, stack: err.stack }));
  return c.json({ error: { code: "internal_error", message: "Une erreur interne est survenue." } }, 500);
}
