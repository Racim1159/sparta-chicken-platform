import { newId } from "./crypto";
import { run } from "./db";

export async function audit(
  db: D1Database,
  entry: { actorId: string | null; action: string; entity?: string; entityId?: string; details?: unknown; ip?: string | null },
) {
  await run(
    db,
    "INSERT INTO audit_logs (id, actor_user_id, action, entity, entity_id, details, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    newId("aud"), entry.actorId, entry.action, entry.entity ?? null, entry.entityId ?? null,
    JSON.stringify(entry.details ?? {}), entry.ip ?? null, Date.now(),
  );
}
