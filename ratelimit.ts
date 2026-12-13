import { tooMany } from "./errors";

/** Limitation à fenêtre fixe stockée dans D1 (atomique grâce à l'UPSERT … RETURNING). */
export async function rateLimit(db: D1Database, key: string, limit: number, windowSec: number): Promise<void> {
  const windowStart = Math.floor(Date.now() / 1000 / windowSec) * windowSec;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(key, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(key, windowStart)
    .first<{ count: number }>();
  if ((row?.count ?? 0) > limit) throw tooMany();
}

export function clientIp(req: Request): string {
  return req.headers.get("CF-Connecting-IP") ?? req.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ?? "unknown";
}
