// Refuse un déploiement si la configuration contient encore des valeurs à remplacer.
import { readFileSync } from "node:fs";
const cfg = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const problems = [];
if (cfg.includes("REMPLACER_PAR_ID_D1")) {
  problems.push("wrangler.jsonc : database_id D1 non renseigné (voir INSTALLATION.md, étape 3).");
}
if (problems.length) {
  console.error("\n✖ Déploiement bloqué :\n  - " + problems.join("\n  - ") + "\n");
  process.exit(1);
}
console.log("✔ Configuration prête pour le déploiement.");
