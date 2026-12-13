import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach } from "vitest";

type Migrations = Parameters<typeof applyD1Migrations>[1];
const migrations = (env as unknown as { TEST_MIGRATIONS: Migrations }).TEST_MIGRATIONS;
await applyD1Migrations(env.DB, migrations);

/** Remet la base à l'état « fraîchement migrée » avant chaque test (isolation complète). */
async function resetDatabase() {
  const tables = (await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'",
  ).all<{ name: string }>()).results.map((t) => t.name);
  // Plusieurs passes : l'ordre des clés étrangères est résolu sans dépendre d'une liste figée.
  let pending = tables;
  for (let pass = 0; pending.length && pass < 20; pass++) {
    const failed: string[] = [];
    for (const t of pending) {
      try { await env.DB.prepare(`DELETE FROM "${t}"`).run(); } catch { failed.push(t); }
    }
    pending = failed;
  }
  if (pending.length) throw new Error(`Impossible de vider : ${pending.join(", ")}`);
  for (const m of migrations.filter((m) => m.name.includes("_data"))) {
    for (const q of m.queries) await env.DB.prepare(q).run();
  }
}

beforeEach(resetDatabase);
