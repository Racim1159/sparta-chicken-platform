const { chromium } = require("playwright");
// Parcours complet dans un vrai navigateur (Chromium/Playwright) contre « npm run dev » sur une base locale VIDE.
// Usage : npm run dev (dans un autre terminal), puis SETUP_TOKEN=... npm run test:e2e
const B = process.env.BASE_URL || "http://127.0.0.1:8787";
const TOKEN = process.env.SETUP_TOKEN || "";
const S = (process.env.E2E_SHOTS || "e2e-captures") + "/";
require("fs").mkdirSync(S, { recursive: true });
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: "fr-CA" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(`[console] ${m.text()}`); });
  page.on("pageerror", (e) => errors.push(`[pageerror] ${e.message}`));
  page.on("dialog", (d) => d.accept(d.type() === "prompt" ? "Test" : undefined));
  const step = async (name, fn) => { try { await fn(); console.log("OK  ", name); } catch (e) { console.log("FAIL", name, e.message.split("\n")[0]); await page.screenshot({ path: S + "fail-" + name.replace(/\W+/g, "_") + ".png" }); } };

  await step("accueil", async () => { await page.goto(B + "/"); await page.waitForSelector(".hero h1"); await page.waitForTimeout(800); await page.screenshot({ path: S + "01-home.png" }); });
  await step("installation proprietaire", async () => {
    await page.goto(B + "/installation"); await page.waitForSelector("#own");
    await page.fill("[name=setupToken]", TOKEN); await page.fill("[name=firstName]", "Patron"); await page.fill("[name=lastName]", "Sparta");
    await page.fill("[name=email]", "owner@example.com"); await page.fill("[name=password]", "MotDePasse2026!");
    await page.click("#own button"); await page.waitForURL(/\/admin/); await page.waitForSelector(".kpi"); await page.screenshot({ path: S + "02-admin-dashboard.png" });
  });
  await step("demarrage guide", async () => { await page.goto(B + "/admin/demarrage"); await page.waitForSelector(".timeline"); await page.screenshot({ path: S + "03-setup.png" }); });
  await step("categorie", async () => {
    await page.goto(B + "/admin/menu"); await page.click("#new-cat"); await page.fill("#cf [name=name_fr]", "Assiettes"); await page.click("#cf button.btn-primary");
    await page.waitForSelector("text=Assiettes");
  });
  await step("produit", async () => {
    await page.click("#new-prod"); await page.fill("#pf [name=name_fr]", "Assiette Sparta"); await page.fill("#pf [name=description_fr]", "Poulet grillé, riz, salade.");
    await page.fill("#pf [name=price_cents]", "17.95"); await page.check("#pf [name=is_signature]"); await page.click("#pf button.btn-primary");
    await page.waitForSelector("#nf"); await page.fill("#nf [name=calories]", "850"); await page.fill("#nf [name=protein_g]", "55"); await page.fill("#nf [name=carbs_g]", "80"); await page.fill("#nf [name=fat_g]", "30");
    await page.click("#nf button"); await page.waitForSelector("text=Nutrition enregistrée");
    await page.fill("#of [name=name_fr]", "Sauce"); await page.fill("#of [name=max_select]", "2"); await page.click("#of button"); await page.waitForSelector("[data-addval]");
    await page.fill("[data-addval] [name=name_fr]", "Sauce à l'ail"); await page.fill("[data-addval] [name=price_delta_cents]", "0.75"); await page.click("[data-addval] button");
    await page.waitForSelector("text=Sauce à l'ail"); await page.screenshot({ path: S + "04-product-editor.png" });
    await page.click("[data-vnut]"); await page.fill("#vnf [name=calories]", "90"); await page.fill("#vnf [name=protein_g]", "0"); await page.fill("#vnf [name=carbs_g]", "2"); await page.fill("#vnf [name=fat_g]", "9");
    await page.click("#vnf button.btn-primary"); await page.waitForTimeout(800); await page.keyboard.press("Escape");
  });
  await step("horaires", async () => {
    await page.goto(B + "/admin/horaires"); await page.waitForSelector("[data-hours=pickup]");
    for (const svc of ["restaurant", "pickup"]) for (const d of [0,1,2,3,4,5,6]) { await page.fill(`[data-hours=${svc}] [name=o${d}]`, "00:00"); await page.fill(`[data-hours=${svc}] [name=c${d}]`, "23:59"); }
    await page.click("[data-hours=restaurant] button"); await page.waitForTimeout(600); await page.click("[data-hours=pickup] button"); await page.waitForSelector("text=Horaires enregistrés"); await page.screenshot({ path: S + "05-hours.png" });
  });
  await step("parametres", async () => { await page.goto(B + "/admin/parametres"); await page.waitForSelector("[data-setting]"); await page.screenshot({ path: S + "06-settings.png", fullPage: false }); });
  await step("integrations", async () => { await page.goto(B + "/admin/integrations"); await page.waitForSelector("[data-test]"); await page.click("[data-test=d1]").catch(() => {}); await page.waitForTimeout(800); await page.screenshot({ path: S + "07-integrations.png" }); });
  for (const s of ["commandes", "programmees", "reservations", "groupes", "stock", "clients", "avis", "marketing", "messages", "finances", "equipe", "contenu", "journal"]) {
    await step("admin " + s, async () => { await page.goto(B + "/admin/" + s); await page.waitForSelector("#ws h1"); await page.waitForTimeout(300); if (await page.$("#ws .empty .display:text('Section inconnue')")) throw new Error("inconnue"); });
  }
  await step("deconnexion", async () => { await page.click("[data-logout]"); await page.waitForURL(B + "/"); });

  await step("menu et produit", async () => {
    await page.goto(B + "/menu"); await page.waitForSelector(".product-card"); await page.screenshot({ path: S + "08-menu.png" });
    await page.click(".product-card"); await page.waitForSelector("#pform"); await page.check("text=Sauce à l'ail"); await page.waitForTimeout(200);
    const btn = await page.textContent("#add"); if (!btn.includes("18,70")) throw new Error("prix en direct: " + btn);
    const kcal = await page.textContent("#nutri .n.main b"); if (kcal.trim() !== "940") throw new Error("calories: " + kcal);
    await page.screenshot({ path: S + "09-product.png" }); await page.click("#add"); await page.waitForSelector("#cart-drawer.open"); await page.screenshot({ path: S + "10-cart.png" });
  });
  await step("commande ramassage", async () => {
    await page.click("[data-checkout]"); await page.waitForSelector("#co");
    await page.fill("#c-name", "Client Essai"); await page.fill("#c-email", "client@example.com"); await page.fill("#c-phone", "514-555-0199");
    await page.waitForSelector("#sum .grand"); const total = await page.textContent("#sum .grand"); console.log("     total:", total.replace(/\s+/g, " "));
    await page.check("#consent"); await page.screenshot({ path: S + "11-checkout.png", fullPage: true }); await page.click("#place"); await page.waitForURL(/\/suivi\//); await page.waitForSelector(".timeline");
    await page.screenshot({ path: S + "12-tracking.png" });
  });
  const trackUrl = page.url();
  await step("commande programmee", async () => {
    await page.goto(B + "/menu"); await page.waitForSelector(".product-card"); await page.click(".product-card"); await page.waitForSelector("#add"); await page.click("#add");
    await page.click("[data-checkout]"); await page.waitForSelector("#co"); await page.click("[data-t=scheduled]"); await page.waitForSelector(".day");
    await page.waitForSelector(".slot"); await page.locator(".day:not([disabled])").nth(1).click(); await page.waitForTimeout(700); await page.locator(".slot").nth(5).click();
    await page.fill("#c-name", "Client Matin"); await page.fill("#c-email", "matin@example.com"); await page.fill("#c-phone", "514-555-0100");
    await page.waitForSelector("#sum .grand"); await page.check("#consent"); await page.screenshot({ path: S + "11b-scheduled.png" }); await page.click("#place"); await page.waitForURL(/suivi/);
    await page.waitForSelector(".alert.info"); await page.screenshot({ path: S + "12b-tracking-scheduled.png" });
  });
  await step("cuisine", async () => {
    await page.goto(B + "/compte"); await page.fill("#l-e", "owner@example.com"); await page.fill("#l-p", "MotDePasse2026!"); await page.click("#lf button"); await page.waitForURL(/\/admin/);
    await page.goto(B + "/restaurant"); await page.waitForSelector("[data-st=accepted]"); await page.waitForTimeout(900);
    if (!(await page.$("[data-list=scheduled] .ticket"))) throw new Error("commande programmee absente"); await page.screenshot({ path: S + "13-kitchen.png" });
    await page.click("[data-st=accepted]"); await page.waitForSelector("[data-st=preparing]"); await page.click("[data-st=preparing]"); await page.waitForSelector("[data-st=ready]");
    await page.click("[data-st=ready]"); await page.waitForSelector("[data-st=picked_up]"); await page.click("[data-st=picked_up]"); await page.waitForTimeout(1000);
  });
  await step("suivi termine", async () => { await page.goto(trackUrl); await page.waitForSelector(".timeline li.done"); const t = await page.textContent(".timeline"); await page.screenshot({ path: S + "14-tracking-done.png" }); if (!(await page.$("#open-review"))) throw new Error("pas de bouton avis: " + t); });
  await step("admin programmees liste", async () => { await page.goto(B + "/admin/programmees"); await page.waitForSelector("text=Client Matin"); await page.screenshot({ path: S + "15b-admin-scheduled.png" }); });
  await step("espace livreur", async () => { await page.goto(B + "/livreur"); await page.waitForSelector("#gps"); await page.screenshot({ path: S + "15c-driver.png" }); });
  await step("finances apres vente", async () => { await page.goto(B + "/admin"); await page.waitForSelector(".kpi"); await page.screenshot({ path: S + "15-dashboard-after.png" }); });
  await step("arabe rtl", async () => { await page.click("[data-logout]").catch(() => {}); await page.goto(B + "/"); await page.selectOption("#lang", "ar"); await page.waitForTimeout(600); const dir = await page.getAttribute("html", "dir"); if (dir !== "rtl") throw new Error(dir); await page.screenshot({ path: S + "16-home-ar.png" }); await page.selectOption("#lang", "fr"); });
  await step("reservation (désactivée par défaut)", async () => { await page.goto(B + "/reservation"); await page.waitForSelector(".empty, #rf"); });
  await step("mobile", async () => {
    const m = await browser.newContext({ ...require("playwright").devices["iPhone 13"] }); const p2 = await m.newPage();
    p2.on("pageerror", (e) => errors.push(`[mobile] ${e.message}`));
    await p2.goto(B + "/"); await p2.waitForSelector(".hero h1"); await p2.waitForTimeout(600); await p2.screenshot({ path: S + "17-mobile-home.png" });
    await p2.goto(B + "/menu"); await p2.waitForSelector(".product-card"); await p2.screenshot({ path: S + "18-mobile-menu.png" }); await m.close();
  });
  console.log("ERREURS:", errors.length ? "\n" + errors.join("\n") : "aucune");
  await browser.close();
})();
