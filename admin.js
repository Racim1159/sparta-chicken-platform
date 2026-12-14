// Administration (/admin) : chaque écran lit et écrit les vraies données D1 via l'API. Aucune donnée fictive.
import { $, $$, api, busy, can, confirmBox, dateTime, downloadUrl, emptyState, esc, fail, formData, localDateLabel, mediaUrl, modal, money, navigate, onLeave, route, state, t, timeOnly, toast, todayLocal } from "./core.js";
import { requireStaff, statusFr } from "./ops.js";

/* ------------------------------------------------------------------ Navigation */
const SECTIONS = [
  ["Pilotage", [["", "Tableau de bord", "dashboard.read"], ["demarrage", "Démarrage guidé", "settings.manage"]]],
  ["Ventes", [["commandes", "Commandes", "orders.read"], ["programmees", "Commandes programmées", "orders.read"], ["livraisons", "Livraisons", "delivery.manage"], ["reservations", "Réservations", "reservations.manage"], ["groupes", "Groupes et événements", "reservations.manage"]]],
  ["Offre", [["menu", "Menu et produits", "menu.manage"], ["stock", "Stock et recettes", "inventory.manage"], ["horaires", "Horaires et capacité", "settings.manage"]]],
  ["Clients", [["clients", "Clients", "customers.read"], ["avis", "Avis", "reviews.moderate"], ["marketing", "Promotions et fidélité", "coupons.manage"], ["messages", "Messages", "customers.read"]]],
  ["Gestion", [["finances", "Finances", "finance.read"], ["equipe", "Équipe", "staff.manage"], ["parametres", "Paramètres", "settings.manage"], ["contenu", "Pages et image de marque", "settings.manage"], ["integrations", "Intégrations", "integrations.manage"], ["journal", "Journal et notifications", "audit.read"]]],
];
function shell(app, active, html) {
  app.innerHTML = `<div class="app-shell"><nav class="sidebar no-print" aria-label="Administration">${SECTIONS.map(([g, items]) => {
    const visible = items.filter(([, , p]) => can(p));
    return visible.length ? `<div class="group">${g}</div>${visible.map(([id, label]) => `<a href="/admin${id ? "/" + id : ""}" class="${id === active ? "active" : ""}">${esc(label)}</a>`).join("")}` : "";
  }).join("")}</nav><div class="workspace" id="ws">${html}</div></div>`;
  return $("#ws");
}
const table = (heads, rows) => `<div class="table-wrap"><table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="${heads.length}" class="muted">Aucune donnée.</td></tr>`}</tbody></table></div>`;
const yes = (b) => (b ? "✓" : "—");
const PAY = { unpaid: "Non payée", pending: "En attente", paid: "Payée", failed: "Échec", refunded: "Remboursée", partially_refunded: "Remb. partiel", card: "Carte", cash_on_delivery: "À la livraison", pay_at_pickup: "Au ramassage" };
const payFr = (s) => PAY[s] || s;
const dollars = (c) => (c === null || c === undefined ? "" : (c / 100).toFixed(2));
const field = (label, input, hint = "") => `<div class="field"><label>${label}</label>${input}${hint ? `<div class="hint">${hint}</div>` : ""}</div>`;

const handlers = {};
route("/admin", (app) => openSection(app, ""), { area: "staff" });
route("/admin/:section", (app, { section }) => openSection(app, section), { area: "staff" });
async function openSection(app, section) {
  if (!requireStaff(["dashboard.read", "orders.read", "menu.manage", "settings.manage", "reservations.manage", "delivery.manage", "customers.read", "finance.read", "staff.manage"])) {
    if (state.user?.kind === "staff") navigate(can("kitchen.use") ? "/restaurant" : can("delivery.drive") ? "/livreur" : "/", true);
    return;
  }
  const def = SECTIONS.flatMap(([, i]) => i).find(([id]) => id === section);
  if (!def) { shell(app, section, emptyState("Section inconnue")); return; }
  if (!can(def[2])) {
    const first = SECTIONS.flatMap(([, i]) => i).find(([, , p]) => can(p));
    if (section === "" && first) { navigate(`/admin/${first[0]}`, true); return; }
    shell(app, section, emptyState("Accès refusé", "Votre rôle ne permet pas d'ouvrir cette section."));
    return;
  }
  const ws = shell(app, section, `<div class="skeleton" style="height:300px"></div>`);
  await handlers[section || "dashboard"](ws);
}

/* ------------------------------------------------------------------ Tableau de bord */
handlers.dashboard = async (ws) => {
  const d = await api("/api/admin/finance/dashboard");
  const max = Math.max(1, ...d.daily.map((x) => x.sales));
  const kpi = (label, value, gold = false) => `<div class="card kpi"><div class="label">${label}</div><div class="value ${gold ? "gold" : ""}">${value}</div></div>`;
  ws.innerHTML = `<h1>Tableau de bord</h1><p class="small muted">Ventes hors taxes et pourboires, commandes payées ou terminées uniquement.</p>
    <div class="grid cols-4">${kpi("Ventes aujourd'hui", money(d.sales.today), true)}${kpi("Cette semaine", money(d.sales.week))}${kpi("Ce mois", money(d.sales.month))}${kpi("Panier moyen (mois)", money(d.sales.averageBasketMonth))}
      ${kpi("Commandes aujourd'hui", d.sales.ordersToday)}${kpi("En cours", d.counts.inProgress ?? 0)}${kpi("Programmées à venir", d.counts.scheduled)}${kpi("Livraisons actives", d.counts.activeDeliveries)}
      ${kpi("Terminées aujourd'hui", d.counts.completedToday ?? 0)}${kpi("Annulées aujourd'hui", d.counts.cancelledToday ?? 0)}${kpi("Réservations aujourd'hui", d.counts.reservationsToday)}${kpi("Clients", d.counts.customers)}
      ${d.finance ? kpi("Dépenses du mois", money(d.finance.expenseTotal)) + kpi("Bénéfice estimé du mois", money(d.finance.estimatedProfit), true) : ""}</div>
    <div class="grid cols-2" style="margin-top:20px;align-items:start">
      <div class="card"><h3>Ventes des 30 derniers jours</h3>${d.daily.length ? `<div class="bars">${d.daily.map((x) => `<div style="height:${(x.sales / max) * 100}%" data-tip="${esc(x.day)} · ${money(x.sales)} · ${x.orders} cmd"></div>`).join("")}</div><p class="small muted">${esc(d.dailyNote)}</p>` : `<p class="muted">Aucune vente enregistrée pour l'instant.</p>`}</div>
      <div class="card"><h3>Produits les plus vendus (mois)</h3>${table(["Produit", "Qté", "Ventes"], d.topProducts.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.qty}</td><td>${money(p.revenue)}</td></tr>`))}</div>
      <div class="card"><h3>Stock bas</h3>${table(["Ingrédient", "Quantité", "Seuil"], d.lowStock.map((i) => `<tr><td>${esc(i.name)}</td><td style="color:var(--danger)">${i.quantity} ${esc(i.unit)}</td><td>${i.minThreshold}</td></tr>`))}</div>
      <div class="card"><h3>Paiements échoués (24 h)</h3>${table(["Commande", "Date"], d.paymentAlerts.map((p) => `<tr><td><a href="/admin/commandes?id=${esc(p.id)}">#${p.number}</a></td><td>${dateTime(p.createdAt)}</td></tr>`))}</div>
    </div>`;
};

/* ------------------------------------------------------------------ Démarrage guidé */
handlers.demarrage = async (ws) => {
  const [{ settings: s }, hours, menu, integ] = await Promise.all([
    api("/api/admin/settings"), api("/api/admin/settings/hours"), api("/api/admin/menu").catch(() => null), can("integrations.manage") ? api("/api/admin/integrations") : null,
  ]);
  const st = (id) => integ?.integrations.find((i) => i.id === id)?.status;
  const ok = (x) => ["operational", "tested"].includes(x);
  const steps = [
    ["Identité du restaurant (nom, téléphone, courriel)", !!(s["store.identity"].phone && s["store.identity"].email), "/admin/parametres"],
    ["Adresse complète avec code postal", !!s["store.address"].postalCode, "/admin/parametres"],
    ["Google Maps connecté et testé", ok(st("maps")), "/admin/integrations"],
    ["Restaurant positionné sur la carte (pour la zone de livraison)", s["store.address"].lat !== null, "/admin/parametres"],
    ["Horaires d'ouverture saisis", hours.hours.length > 0, "/admin/horaires"],
    ["Au moins une catégorie et un produit publiés", !!(menu && menu.categories.length && menu.products.some((p) => p.available)), "/admin/menu"],
    ["Valeurs nutritives et allergènes renseignés", !!(menu && menu.products.length && menu.products.every((p) => menu.nutrition.some((n) => n.product_id === p.id))), "/admin/menu"],
    ["Courriels (Resend) testés", ok(st("resend")), "/admin/integrations"],
    ["Stripe testé en mode test", ok(st("stripe")), "/admin/integrations"],
    ["Paiement par carte activé (après les tests Stripe)", s["payments.methods"].card, "/admin/parametres"],
    ["Pages légales publiées (confidentialité, conditions, remboursements)", null, "/admin/contenu"],
    ["Logo et vidéo d'accueil ajoutés", !!s.branding.logoKey, "/admin/contenu"],
  ];
  ws.innerHTML = `<h1>Démarrage guidé</h1><p class="muted">Faites ces étapes dans l'ordre. Une étape n'est cochée que si la vérification réelle a réussi.</p>
    <div class="card"><ol class="timeline">${steps.map(([label, done, href]) => `<li class="${done ? "done" : ""}"><a href="${href}"><b>${esc(label)}</b></a><div class="small">${done === null ? "À vérifier vous-même" : done ? "Terminé" : "À faire"}</div></li>`).join("")}</ol></div>
    <p class="alert warn" style="margin-top:16px">Ne passez Stripe en mode réel (clé sk_live_) qu'après avoir payé et remboursé une commande de test avec la carte 4242 4242 4242 4242.</p>`;
};

/* ------------------------------------------------------------------ Commandes */
const ADMIN_NEXT = { received: ["accepted", "rejected", "cancelled"], payment_confirmed: ["accepted", "rejected", "cancelled"], accepted: ["preparing", "cancelled"], preparing: ["ready", "cancelled"], ready: ["picked_up", "cancelled"], driver_assigned: ["picked_up", "cancelled"], picked_up: ["completed"], delivered: ["completed"] };
function orderRow(o) {
  return `<tr><td><a href="#" data-order="${esc(o.id)}">#${o.number}</a></td><td>${dateTime(o.createdAt)}</td><td>${esc(o.customerName)}<div class="small muted">${esc(o.customerPhone || "")}</div></td>
    <td>${o.fulfillment === "delivery" ? "Livraison" : "Ramassage"}${o.timing === "scheduled" ? `<div class="small" style="color:var(--gold-2)">Programmée ${esc(o.scheduledDate || "")} ${esc(o.scheduledTime || "")}</div>` : ""}</td>
    <td><span class="status ${["cancelled", "rejected"].includes(o.status) ? "err" : ["completed", "delivered"].includes(o.status) ? "ok" : "warn"}">${esc(statusFr(o.status))}</span></td>
    <td>${esc(payFr(o.paymentMethod))}<div class="small ${o.paymentStatus === "paid" ? "" : "muted"}">${esc(payFr(o.paymentStatus))}</div></td><td>${money(o.totalCents)}</td></tr>`;
}
async function orderDetail(id, after) {
  const d = await api(`/api/admin/orders/${id}`);
  const o = d.order;
  const box = modal(`<h2>Commande #${o.number}</h2>
    <p><span class="status warn">${esc(statusFr(o.status))}</span> · ${o.fulfillment === "delivery" ? "Livraison" : "Ramassage"} · ${dateTime(o.created_at)} · prévue ${dateTime(o.promised_at)}</p>
    <p><b>${esc(o.customer_name)}</b> · ${esc(o.customer_email)} · ${esc(o.customer_phone)}${o.address_line ? `<br>${esc(o.address_line)}${o.apartment ? `, app. ${esc(o.apartment)}` : ""}, ${esc(o.city)} ${esc(o.postal_code)}` : ""}</p>
    ${o.notes ? `<p class="alert info small">${esc(o.notes)}</p>` : ""}
    ${table(["Article", "Qté", "Total"], d.items.map((i) => `<tr><td>${esc(i.name)}${i.options.length ? `<div class="small muted">${i.options.map(esc).join(" · ")}</div>` : ""}${i.allergens.length ? `<div class="small" style="color:var(--danger)">⚠ ${i.allergens.map(esc).join(", ")}</div>` : ""}</td><td>${i.quantity}</td><td></td></tr>`))}
    <div class="totals" style="margin:12px 0"><div class="row between"><span>Sous-total</span><span>${money(o.subtotal_cents)}</span></div><div class="row between"><span>Réduction</span><span>−${money(o.discount_cents)}</span></div><div class="row between"><span>Livraison</span><span>${money(o.delivery_fee_cents)}</span></div>
      <div class="row between"><span>TPS / TVQ</span><span>${money(o.tps_cents)} / ${money(o.tvq_cents)}</span></div><div class="row between"><span>Pourboire</span><span>${money(o.tip_cents)}</span></div><div class="row between grand"><span>Total</span><span>${money(o.total_cents)}</span></div></div>
    <h3>Paiement</h3><p>${esc(payFr(o.payment_method))} · <b>${esc(payFr(o.payment_status))}</b></p>
    ${table(["Fournisseur", "Statut", "Montant", "Frais"], d.payments.map((p) => `<tr><td>${esc(p.provider)}</td><td>${esc(p.status)}</td><td>${money(p.amountCents)}</td><td>${p.feeCents === null ? "—" : money(p.feeCents)}</td></tr>`))}
    ${d.refunds.length ? table(["Remboursement", "Statut", "Motif"], d.refunds.map((r) => `<tr><td>${money(r.amountCents)}</td><td>${esc(r.status)}</td><td>${esc(r.reason)}</td></tr>`)) : ""}
    ${d.assignment ? `<p>Livreur : <b>${esc(d.assignment.driverName || "non assigné")}</b> (${esc(d.assignment.status)})</p>` : ""}
    <h3>Historique</h3>${table(["Heure", "Étape", "Note"], d.events.map((e) => `<tr><td>${dateTime(e.created_at)}</td><td>${esc(statusFr(e.to_status))}${e.internal ? ' <span class="small muted">(interne)</span>' : ""}</td><td>${esc(e.note || "")}</td></tr>`))}
    ${can("orders.manage") ? `<div class="row" style="margin-top:14px">${(ADMIN_NEXT[o.status] || []).filter((s) => !(o.fulfillment === "pickup" && s === "driver_assigned")).map((s) => `<button class="btn ${["cancelled", "rejected"].includes(s) ? "btn-danger" : "btn-primary"} btn-sm" data-to="${s}">${esc(statusFr(s))}</button>`).join("")}
      ${o.payment_status !== "paid" && o.payment_method !== "card" && !["cancelled", "rejected"].includes(o.status) ? `<button class="btn btn-gold btn-sm" data-paid>Marquer payée (encaissé)</button>` : ""}
      ${can("orders.refund") && o.payment_method === "card" && ["paid", "partially_refunded"].includes(o.payment_status) ? `<button class="btn btn-danger btn-sm" data-refund>Rembourser</button>` : ""}</div>` : ""}`, { wide: true });
  box.addEventListener("click", (e) => {
    const to = e.target.closest("[data-to]");
    if (to) {
      const note = ["cancelled", "rejected"].includes(to.dataset.to) ? prompt("Motif (envoyé au client) :") : undefined;
      if (note === null) return;
      busy(to, async () => { await api(`/api/admin/orders/${id}/status`, { method: "POST", body: { status: to.dataset.to, note: note || undefined, expectedUpdatedAt: o.updated_at } }); box.close(); toast("Statut mis à jour"); after?.(); });
    }
    if (e.target.closest("[data-paid]") && confirm("Confirmer que le paiement a été réellement encaissé ?")) busy(e.target.closest("[data-paid]"), async () => { await api(`/api/admin/orders/${id}/mark-paid`, { method: "POST", body: {} }); box.close(); after?.(); });
    if (e.target.closest("[data-refund]")) {
      const amount = prompt(`Montant à rembourser en dollars (max ${dollars(o.total_cents)}) :`, dollars(o.total_cents));
      const reason = amount && prompt("Motif du remboursement :");
      if (reason) busy(e.target.closest("[data-refund]"), async () => { const r = await api(`/api/admin/orders/${id}/refund`, { method: "POST", body: { amountCents: Math.round(Number(amount.replace(",", ".")) * 100), reason } }); toast(`Remboursement : ${r.status}`); box.close(); after?.(); });
    }
  });
}
handlers.commandes = async (ws) => {
  const qs = new URLSearchParams(location.search);
  ws.innerHTML = `<div class="row between"><h1 style="margin:0">Commandes</h1>${can("orders.export") ? `<button class="btn btn-sm" id="csv">Exporter CSV</button>` : ""}</div>
    <form id="of" class="form-grid" style="margin-top:14px">${field("Recherche", `<input name="q" placeholder="Nom, téléphone, n°">`)}${field("Statut", `<select name="status"><option value="">Tous</option>${Object.keys({ received: 1, payment_confirmed: 1, accepted: 1, preparing: 1, ready: 1, driver_assigned: 1, picked_up: 1, en_route: 1, delivered: 1, completed: 1, cancelled: 1, rejected: 1 }).map((s) => `<option value="${s}">${statusFr(s)}</option>`).join("")}</select>`)}
      ${field("Type", `<select name="timing"><option value="">Toutes</option><option value="asap">Dès que possible</option><option value="scheduled">Programmées</option></select>`)}</form><div id="ol"></div>`;
  const load = async () => {
    const f = formData($("#of"));
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v));
    const r = await api(`/api/admin/orders?${p}`);
    $("#ol").innerHTML = `<p class="small muted">${r.total} commande(s)</p>` + table(["N°", "Créée", "Client", "Mode", "Statut", "Paiement", "Total"], r.orders.map(orderRow));
  };
  $("#of").addEventListener("input", load);
  ws.addEventListener("click", (e) => { const a = e.target.closest("[data-order]"); if (a) { e.preventDefault(); orderDetail(a.dataset.order, load).catch(fail); } });
  $("#csv")?.addEventListener("click", () => downloadUrl("/api/admin/orders/export.csv"));
  await load();
  if (qs.get("id")) orderDetail(qs.get("id"), load).catch(fail);
  const timer = setInterval(() => { if (!document.hidden && !document.querySelector("[role=dialog]")) load(); }, 20000);
  onLeave(() => clearInterval(timer));
};
handlers.programmees = async (ws) => {
  const r = await api("/api/admin/orders/scheduled");
  ws.innerHTML = `<h1>Commandes programmées</h1><p class="muted">Ces commandes sont payées ou à régler sur place, et seront envoyées automatiquement en cuisine à l'heure de lancement calculée.</p>
    ${table(["N°", "Pour", "Lancement cuisine", "Client", "Mode", "Articles", "Statut"], r.orders.map((o) => `<tr><td><a href="#" data-order="${esc(o.id)}">#${o.number}</a></td>
      <td><b>${esc(localDateLabel(o.scheduledDate, { weekday: "short", day: "numeric", month: "short" }))} ${esc(o.scheduledTime)}</b></td><td>${o.releasedAt ? `Envoyée ${timeOnly(o.releasedAt)}` : timeOnly(o.releaseAt)}</td>
      <td>${esc(o.customerName)}</td><td>${o.fulfillment === "delivery" ? "Livraison" : "Ramassage"}</td><td class="small">${o.items.map((i) => `${i.quantity}× ${esc(i.name)}`).join("<br>")}</td><td>${esc(statusFr(o.status))}<div class="small muted">${esc(payFr(o.paymentStatus))}</div></td></tr>`))}`;
  ws.addEventListener("click", (e) => { const a = e.target.closest("[data-order]"); if (a) { e.preventDefault(); orderDetail(a.dataset.order, () => handlers.programmees(ws)).catch(fail); } });
};

/* ------------------------------------------------------------------ Livraisons */
handlers.livraisons = async (ws) => {
  const r = await api("/api/admin/deliveries");
  const opts = (sel) => `<option value="">— Non assignée —</option>${r.drivers.map((d) => `<option value="${esc(d.id)}" ${d.id === sel ? "selected" : ""}>${esc(d.name)} (${d.activeCount} en cours)</option>`).join("")}`;
  ws.innerHTML = `<h1>Livraisons</h1>
    <h3>À assigner</h3>${table(["Commande", "Prévue", "Livreur"], r.unassigned.map((o) => `<tr><td>#${o.number} · ${esc(statusFr(o.status))}</td><td>${dateTime(o.promisedAt)}</td><td><select data-assign="${esc(o.id)}">${opts(null)}</select></td></tr>`))}
    <h3 style="margin-top:24px">En cours</h3>${table(["Commande", "Statut", "Livreur", "Problème", "Mise à jour"], r.deliveries.map((d) => `<tr><td>#${d.number ?? ""}</td><td>${esc(d.status)}</td><td><select data-assign="${esc(d.orderId)}">${opts(d.driverId)}</select></td><td style="color:var(--danger)">${esc(d.problemNote || "")}</td><td>${timeOnly(d.updatedAt)}</td></tr>`))}
    <h3 style="margin-top:24px">Livreurs</h3>${table(["Nom", "Livraisons actives", "Partage GPS"], r.drivers.map((d) => `<tr><td>${esc(d.name)}</td><td>${d.activeCount}</td><td>${d.gpsConsentAt ? "Accepté" : "Non"}</td></tr>`))}`;
  ws.addEventListener("change", (e) => { const s = e.target.closest("[data-assign]"); if (s) api("/api/admin/deliveries/assign", { method: "POST", body: { orderId: s.dataset.assign, driverId: s.value || null } }).then(() => { toast("Affectation enregistrée"); handlers.livraisons(ws); }).catch(fail); });
};

/* ------------------------------------------------------------------ Réservations et groupes */
handlers.reservations = async (ws, date = todayLocal()) => {
  const r = await api(`/api/admin/reservations?date=${date}`);
  const STAT = ["pending", "confirmed", "waitlist", "seated", "late", "completed", "no_show", "cancelled"];
  ws.innerHTML = `<div class="row between"><h1 style="margin:0">Réservations</h1><input type="date" id="rd" value="${date}" style="width:auto"></div>
    ${table(["Heure", "Nom", "Pers.", "Contact", "Demande", "Table", "Statut"], r.reservations.map((x) => `<tr><td><b>${esc(x.time)}</b>${x.kind === "special" ? '<div class="small" style="color:var(--gold-2)">Spéciale</div>' : ""}</td><td>${esc(x.name)}</td><td>${x.partySize}</td>
      <td class="small">${esc(x.phone)}<br>${esc(x.email)}</td><td class="small">${esc(x.specialRequest || "")}</td>
      <td><select data-table="${esc(x.id)}"><option value="">—</option>${r.tables.filter((tb) => tb.active).map((tb) => `<option value="${esc(tb.id)}" ${tb.id === x.tableId ? "selected" : ""}>${esc(tb.label)} (${tb.seats})</option>`).join("")}</select></td>
      <td><select data-rst="${esc(x.id)}">${STAT.map((s) => `<option ${s === x.status ? "selected" : ""}>${s}</option>`).join("")}</select></td></tr>`))}
    <h3 style="margin-top:28px">Tables</h3>${table(["Table", "Places", "Zone", "Active"], r.tables.map((tb) => `<tr><td>${esc(tb.label)}</td><td>${tb.seats}</td><td>${esc(tb.zone || "")}</td><td><input type="checkbox" data-tact="${esc(tb.id)}" ${tb.active ? "checked" : ""}></td></tr>`))}
    <form id="tf" class="row" style="margin-top:10px"><input name="label" placeholder="Nom (ex. T1)" required style="width:140px"><input name="seats" type="number" data-type="int" min="1" placeholder="Places" required style="width:110px"><input name="zone" data-type="opt" placeholder="Zone" style="width:140px"><button class="btn btn-sm">Ajouter une table</button></form>
    <p class="small muted">Les réglages (durée, taille maximale, confirmation automatique) sont dans Paramètres › Réservations.</p>`;
  $("#rd").onchange = (e) => handlers.reservations(ws, e.target.value);
  ws.onchange = (e) => {
    const s = e.target.closest("[data-rst]"), tb = e.target.closest("[data-table]"), ta = e.target.closest("[data-tact]");
    if (s) api(`/api/admin/reservations/${s.dataset.rst}`, { method: "PATCH", body: { status: s.value } }).then(() => toast("Statut enregistré")).catch(fail);
    if (tb) api(`/api/admin/reservations/${tb.dataset.table}`, { method: "PATCH", body: { tableId: tb.value || null } }).then(() => toast("Table assignée")).catch((er) => { fail(er); handlers.reservations(ws, date); });
    if (ta) api(`/api/admin/reservations/tables/${ta.dataset.tact}`, { method: "PATCH", body: { active: ta.checked } }).catch(fail);
  };
  $("#tf").onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/admin/reservations/tables", { method: "POST", body: formData(e.target) }); handlers.reservations(ws, date); }); };
};
handlers.groupes = async (ws) => {
  const r = await api("/api/admin/groups");
  ws.innerHTML = `<h1>Groupes et événements</h1>${table(["Reçue", "Événement", "Contact", "Détails", "Statut", "Proposition"], r.requests.map((g) => `<tr><td>${dateTime(g.createdAt, { dateStyle: "short" })}</td>
    <td>${esc(g.eventType)} · ${esc(g.eventDate)} ${esc(g.eventTime || "")}<br>${g.guests} pers. · ${esc(g.fulfillment)}</td><td class="small">${esc(g.name)}${g.company ? ` (${esc(g.company)})` : ""}<br>${esc(g.email)}<br>${esc(g.phone)}</td>
    <td class="small" style="max-width:280px;white-space:pre-line">${esc(g.details)}</td><td>${esc(g.status)}</td>
    <td>${g.quoteCents ? money(g.quoteCents) : ""}${["new", "quoted"].includes(g.status) ? `<button class="btn btn-sm btn-gold" data-quote="${esc(g.id)}">Proposer un prix</button>` : ""}
      <select data-gst="${esc(g.id)}" style="margin-top:6px">${["new", "quoted", "accepted", "declined", "converted", "cancelled"].map((s) => `<option ${s === g.status ? "selected" : ""}>${s}</option>`).join("")}</select></td></tr>`))}`;
  ws.onclick = (e) => {
    const q = e.target.closest("[data-quote]");
    if (!q) return;
    const box = modal(`<h3>Proposition de prix</h3><form id="qf">${field("Montant total (dollars, taxes incluses)", `<input name="quoteCents" data-type="money" required>`)}${field("Message au client", `<textarea name="message"></textarea>`)}<button class="btn btn-primary">Envoyer au client</button></form>`);
    $("#qf", box).onsubmit = (ev) => { ev.preventDefault(); busy(ev.submitter, async () => { await api(`/api/admin/groups/${q.dataset.quote}/quote`, { method: "POST", body: formData(ev.target) }); box.close(); handlers.groupes(ws); }); };
  };
  ws.onchange = (e) => { const s = e.target.closest("[data-gst]"); if (s) api(`/api/admin/groups/${s.dataset.gst}`, { method: "PATCH", body: { status: s.value } }).then(() => toast("Enregistré")).catch(fail); };
};

/* ------------------------------------------------------------------ Menu */
const KINDS = { size: "Taille", portion: "Portion", bread: "Pain", sauce: "Sauce", spice: "Épices", cheese: "Fromage", topping: "Garniture", extra: "Supplément", side: "Accompagnement", drink: "Boisson", other: "Autre" };
const slugify = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
const i18nFields = (row = {}, desc = true) => `<div class="form-grid">${field("Nom (français) *", `<input name="name_fr" required value="${esc(row.name_fr || "")}">`)}${field("Nom (anglais)", `<input name="name_en" value="${esc(row.name_en || "")}">`)}${field("Nom (arabe)", `<input name="name_ar" dir="rtl" value="${esc(row.name_ar || "")}">`)}</div>
  ${desc ? `<div class="form-grid">${field("Description (français)", `<textarea name="description_fr">${esc(row.description_fr || "")}</textarea>`)}${field("Description (anglais)", `<textarea name="description_en">${esc(row.description_en || "")}</textarea>`)}${field("Description (arabe)", `<textarea name="description_ar" dir="rtl">${esc(row.description_ar || "")}</textarea>`)}</div>` : ""}`;
const nutriForm = (n = {}) => `<div class="form-grid">${[["calories", "Calories (kcal)"], ["protein_g", "Protéines (g)"], ["carbs_g", "Glucides (g)"], ["fat_g", "Lipides (g)"], ["fiber_g", "Fibres (g)"], ["sodium_mg", "Sodium (mg)"]].map(([k, l]) => field(l, `<input name="${k}" data-type="float" inputmode="decimal" value="${n[k] ?? ""}">`)).join("")}</div>
  <label class="check"><input type="checkbox" name="is_estimate" ${n.is_estimate === 0 ? "" : "checked"}> <span>Valeurs estimées (affichées comme telles au client)</span></label>
  ${field("Source", `<input name="source" value="${esc(n.source || "")}" placeholder="Fiche fournisseur, calcul recette…">`)}<label class="check"><input type="checkbox" name="validated" ${n.validated_at ? "checked" : ""}> <span>Validées par le restaurant</span></label>`;
function allergenPicker(all, chosen) {
  return `<div class="grid cols-3" style="gap:6px">${all.map((a) => { const lvl = chosen.find((c) => c.allergen_id === a.id)?.level || ""; return `<label class="small">${esc(a.name_fr)}<select data-al="${esc(a.id)}"><option value="">Non</option><option value="contains" ${lvl === "contains" ? "selected" : ""}>Contient</option><option value="may_contain" ${lvl === "may_contain" ? "selected" : ""}>Peut contenir</option></select></label>`; }).join("")}</div>`;
}
const readAllergens = (root) => $$("[data-al]", root).filter((s) => s.value).map((s) => ({ id: s.dataset.al, level: s.value }));
function nutritionBody(f) { return { calories: f.calories, protein_g: f.protein_g, carbs_g: f.carbs_g, fat_g: f.fat_g, fiber_g: f.fiber_g, sodium_mg: f.sodium_mg, is_estimate: f.is_estimate, source: f.source || undefined, validated: f.validated }; }

handlers.menu = async (ws) => {
  const m = await api("/api/admin/menu");
  const reload = () => handlers.menu(ws);
  ws.innerHTML = `<div class="row between"><h1 style="margin:0">Menu et produits</h1><div class="row"><button class="btn btn-sm" id="new-cat">+ Catégorie</button><button class="btn btn-sm btn-primary" id="new-prod" ${m.categories.length ? "" : "disabled"}>+ Produit</button></div></div>
    ${m.categories.length ? "" : `<p class="alert info">Commencez par créer une catégorie (ex. « Assiettes », « Sandwichs »), puis ajoutez vos produits avec leurs vrais prix.</p>`}
    ${m.categories.map((c) => { const ps = m.products.filter((p) => p.category_id === c.id); return `<div class="card" style="margin-top:16px">
      <div class="row between"><h3 style="margin:0">${esc(c.name_fr)} ${c.active ? "" : '<span class="status err">Masquée</span>'}</h3><div class="row"><button class="btn btn-ghost btn-sm" data-ecat="${esc(c.id)}">Modifier</button><button class="btn btn-ghost btn-sm" data-dcat="${esc(c.id)}">Supprimer</button></div></div>
      ${table(["Photo", "Produit", "Prix", "Calories", "Statut", ""], ps.map((p) => { const n = m.nutrition.find((x) => x.product_id === p.id); return `<tr><td>${p.image_key ? `<img src="${mediaUrl(p.image_key)}" alt="" style="width:56px;height:42px;object-fit:cover;border-radius:8px">` : "—"}</td>
        <td><b>${esc(p.name_fr)}</b>${p.is_signature ? ' <span class="tag">Signature</span>' : ""}<div class="small muted">${m.options.filter((o) => o.product_id === p.id).length} groupe(s) d'options</div></td><td>${money(p.price_cents)}</td><td>${n?.calories ?? '<span style="color:var(--warn)">à saisir</span>'}</td>
        <td>${p.available ? '<span class="status ok">En vente</span>' : '<span class="status err">Masqué</span>'}${p.stock_status === "sold_out" ? ' <span class="status warn">Rupture</span>' : ""}</td>
        <td><button class="btn btn-sm" data-eprod="${esc(p.id)}">Modifier</button></td></tr>`; }))}</div>`; }).join("")}`;
  const catForm = (c = {}) => {
    const box = modal(`<h3>${c.id ? "Modifier" : "Nouvelle"} catégorie</h3><form id="cf">${i18nFields(c)}<div class="form-grid">${field("Identifiant d'URL", `<input name="slug" required value="${esc(c.slug || "")}">`, "Lettres minuscules, chiffres et tirets.")}${field("Ordre", `<input name="sort_order" data-type="int" value="${c.sort_order ?? 0}">`)}</div>
      <label class="check"><input type="checkbox" name="active" ${c.active === 0 ? "" : "checked"}> <span>Visible sur le site</span></label><button class="btn btn-primary" style="margin-top:14px">Enregistrer</button></form>`, { wide: true });
    const f = $("#cf", box);
    f.name_fr.addEventListener("input", () => { if (!c.id) f.slug.value = slugify(f.name_fr.value); });
    f.onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api(c.id ? `/api/admin/menu/categories/${c.id}` : "/api/admin/menu/categories", { method: c.id ? "PATCH" : "POST", body: formData(f) }); box.close(); reload(); }); };
  };
  $("#new-cat").onclick = () => catForm();
  $("#new-prod").onclick = () => productEditor(m, null, reload);
  ws.onclick = (e) => {
    const ec = e.target.closest("[data-ecat]"), dc = e.target.closest("[data-dcat]"), ep = e.target.closest("[data-eprod]");
    if (ec) catForm(m.categories.find((c) => c.id === ec.dataset.ecat));
    if (dc && confirmBox("Supprimer cette catégorie ? (refusé si elle contient encore des produits)")) busy(dc, async () => { await api(`/api/admin/menu/categories/${dc.dataset.dcat}`, { method: "DELETE" }); reload(); });
    if (ep) productEditor(m, m.products.find((p) => p.id === ep.dataset.eprod), reload);
  };
};
function productEditor(m, p, reload) {
  const isNew = !p; p = p || {};
  const n = m.nutrition.find((x) => x.product_id === p.id) || {};
  const options = m.options.filter((o) => o.product_id === p.id);
  const box = modal(`<h2>${isNew ? "Nouveau produit" : esc(p.name_fr)}</h2>
    <form id="pf">${i18nFields(p)}<div class="form-grid">
      ${field("Catégorie", `<select name="category_id">${m.categories.map((c) => `<option value="${esc(c.id)}" ${c.id === p.category_id ? "selected" : ""}>${esc(c.name_fr)}</option>`).join("")}</select>`)}
      ${field("Identifiant d'URL", `<input name="slug" required value="${esc(p.slug || "")}">`)}
      ${field("Prix de vente ($) *", `<input name="price_cents" data-type="money" required inputmode="decimal" value="${dollars(p.price_cents)}">`)}
      ${field("Coût de revient ($)", `<input name="cost_cents" data-type="money" inputmode="decimal" value="${dollars(p.cost_cents)}">`, "Calculé automatiquement si une recette est saisie.")}
      ${field("Préparation (min)", `<input name="prep_minutes" data-type="int" value="${p.prep_minutes ?? 10}">`)}${field("Quantité max par commande", `<input name="max_quantity" data-type="int" value="${p.max_quantity ?? 20}">`)}${field("Ordre", `<input name="sort_order" data-type="int" value="${p.sort_order ?? 0}">`)}</div>
      <div class="row">${[["available", "En vente", 1], ["is_halal", "Halal", 1], ["taxable", "Taxable (TPS/TVQ)", 1], ["is_signature", "Incontournable", 0], ["is_new", "Nouveau", 0], ["is_family", "Familial", 0]].map(([k, l, def]) => `<label class="check"><input type="checkbox" name="${k}" ${(p[k] ?? def) ? "checked" : ""}> <span>${l}</span></label>`).join("")}</div>
      <button class="btn btn-primary" style="margin-top:14px">${isNew ? "Créer le produit" : "Enregistrer"}</button></form>
    ${isNew ? "" : `<hr class="divider"><h3>Photo</h3><div class="row">${p.image_key ? `<img src="${mediaUrl(p.image_key)}" alt="" style="width:120px;border-radius:12px">` : ""}<input type="file" id="pimg" accept="image/jpeg,image/png,image/webp,image/avif" style="max-width:320px"></div>
    <hr class="divider"><h3>Valeurs nutritives (pour 1 portion, sans option)</h3><form id="nf">${nutriForm(n)}<button class="btn btn-sm">Enregistrer la nutrition</button></form>
    <hr class="divider"><h3>Allergènes</h3><div id="pal">${allergenPicker(m.allergens, m.productAllergens.filter((a) => a.product_id === p.id))}</div><button class="btn btn-sm" id="sal" style="margin-top:10px">Enregistrer les allergènes</button>
    <hr class="divider"><h3>Options (taille, sauces, suppléments…)</h3><div id="opts">${options.map((o) => `<div class="opt-group"><div class="row between"><b>${esc(o.name_fr)}</b><span class="small muted">${KINDS[o.kind] || o.kind} · min ${o.min_select} · max ${o.max_select}</span><button class="btn btn-ghost btn-sm" data-dopt="${esc(o.id)}">Supprimer</button></div>
      ${table(["Choix", "Prix", "Calories", "Défaut", ""], m.values.filter((v) => v.option_id === o.id).map((v) => `<tr><td>${esc(v.name_fr)}</td><td>${v.price_delta_cents ? money(v.price_delta_cents) : "—"}</td><td>${m.nutrition.find((x) => x.option_value_id === v.id)?.calories ?? '<span style="color:var(--warn)">à saisir</span>'}</td><td>${yes(v.is_default)}</td><td><button class="btn btn-ghost btn-sm" data-vnut="${esc(v.id)}">Nutrition</button><button class="btn btn-ghost btn-sm" data-dval="${esc(v.id)}">✕</button></td></tr>`))}
      <form class="row" data-addval="${esc(o.id)}" style="margin-top:8px"><input name="name_fr" placeholder="Nouveau choix" required style="flex:2"><input name="price_delta_cents" data-type="money" placeholder="+ prix $" style="flex:1"><label class="check"><input type="checkbox" name="is_default"> défaut</label><button class="btn btn-sm">Ajouter</button></form></div>`).join("")}</div>
    <form id="of" class="form-grid" style="margin-top:10px">${field("Nouveau groupe d'options", `<input name="name_fr" placeholder="Ex. Choix de sauce" required>`)}${field("Type", `<select name="kind">${Object.entries(KINDS).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>`)}${field("Minimum", `<input name="min_select" data-type="int" value="0">`, "1 = obligatoire")}${field("Maximum", `<input name="max_select" data-type="int" value="1">`)}<div class="field"><label>&nbsp;</label><button class="btn btn-sm">Ajouter le groupe</button></div></form>
    <hr class="divider"><div class="row"><button class="btn btn-sm" id="dup">Dupliquer</button><button class="btn btn-danger btn-sm" id="delp">Supprimer le produit</button></div>`}`, { wide: true });
  const f = $("#pf", box);
  f.name_fr.addEventListener("input", () => { if (isNew) f.slug.value = slugify(f.name_fr.value); });
  const refresh = async () => { box.close(); const m2 = await api("/api/admin/menu"); reload(); productEditor(m2, m2.products.find((x) => x.id === p.id), reload); };
  f.onsubmit = (e) => { e.preventDefault(); const body = formData(f); busy(e.submitter, async () => {
    if (isNew) { const r = await api("/api/admin/menu/products", { method: "POST", body }); box.close(); const m2 = await api("/api/admin/menu"); reload(); productEditor(m2, m2.products.find((x) => x.id === r.id), reload); toast("Produit créé : ajoutez maintenant la photo, la nutrition et les allergènes."); }
    else { await api(`/api/admin/menu/products/${p.id}`, { method: "PATCH", body }); toast("Enregistré"); reload(); }
  }); };
  if (isNew) return;
  $("#pimg", box).onchange = (e) => { const file = e.target.files[0]; if (file) busy(null, async () => { await api(`/api/admin/menu/products/${p.id}/image`, { method: "PUT", raw: file, headers: { "Content-Type": file.type } }); toast("Photo enregistrée"); refresh(); }); };
  $("#nf", box).onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api(`/api/admin/menu/products/${p.id}/nutrition`, { method: "PUT", body: nutritionBody(formData(e.target)) }); toast("Nutrition enregistrée"); }); };
  $("#sal", box).onclick = (e) => busy(e.currentTarget, async () => { await api(`/api/admin/menu/products/${p.id}/allergens`, { method: "PUT", body: readAllergens($("#pal", box)) }); toast("Allergènes enregistrés"); });
  $("#of", box).onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api(`/api/admin/menu/products/${p.id}/options`, { method: "POST", body: formData(e.target) }); refresh(); }); };
  $("#dup", box).onclick = (e) => busy(e.currentTarget, async () => { await api(`/api/admin/menu/products/${p.id}/duplicate`, { method: "POST", body: {} }); box.close(); reload(); toast("Copie créée (masquée)"); });
  $("#delp", box).onclick = (e) => { if (confirmBox("Retirer ce produit du menu ? L'historique des commandes est conservé.")) busy(e.currentTarget, async () => { await api(`/api/admin/menu/products/${p.id}`, { method: "DELETE" }); box.close(); reload(); }); };
  box.addEventListener("submit", (e) => {
    const av = e.target.closest("[data-addval]");
    if (!av) return;
    e.preventDefault();
    const fd = formData(av);
    busy(e.submitter, async () => { await api(`/api/admin/menu/options/${av.dataset.addval}/values`, { method: "POST", body: { ...fd, price_delta_cents: fd.price_delta_cents ?? 0 } }); refresh(); });
  });
  box.addEventListener("click", (e) => {
    const dopt = e.target.closest("[data-dopt]"), dval = e.target.closest("[data-dval]"), vnut = e.target.closest("[data-vnut]");
    if (dopt && confirmBox("Supprimer ce groupe d'options ?")) busy(dopt, async () => { await api(`/api/admin/menu/options/${dopt.dataset.dopt}`, { method: "DELETE" }); refresh(); });
    if (dval) busy(dval, async () => { await api(`/api/admin/menu/values/${dval.dataset.dval}`, { method: "DELETE" }); refresh(); });
    if (vnut) {
      const vn = m.nutrition.find((x) => x.option_value_id === vnut.dataset.vnut) || {};
      const b2 = modal(`<h3>Nutrition et allergènes de ce choix</h3><p class="small muted">Valeurs ajoutées au produit quand le client choisit cette option (0 si aucune).</p><form id="vnf">${nutriForm(vn)}<div id="val">${allergenPicker(m.allergens, m.valueAllergens.filter((a) => a.option_value_id === vnut.dataset.vnut))}</div><button class="btn btn-primary" style="margin-top:12px">Enregistrer</button></form>`, { wide: true });
      $("#vnf", b2).onsubmit = (ev) => { ev.preventDefault(); busy(ev.submitter, async () => {
        await api(`/api/admin/menu/values/${vnut.dataset.vnut}/nutrition`, { method: "PUT", body: nutritionBody(formData(ev.target)) });
        await api(`/api/admin/menu/values/${vnut.dataset.vnut}/allergens`, { method: "PUT", body: readAllergens($("#val", b2)) });
        b2.close(); refresh();
      }); };
    }
  });
}

/* ------------------------------------------------------------------ Stock et recettes */
handlers.stock = async (ws) => {
  const [inv, menu] = await Promise.all([api("/api/admin/inventory"), api("/api/admin/menu").catch(() => ({ products: [] }))]);
  const reload = () => handlers.stock(ws);
  const sup = inv.suppliers || [];
  ws.innerHTML = `<h1>Stock et recettes</h1><p class="small muted">Le stock est déduit automatiquement à chaque commande selon les recettes. Une vente impossible (stock insuffisant) est refusée.</p>
    ${table(["Ingrédient", "Stock", "Seuil", "Coût unitaire", "Fournisseur", ""], (inv.ingredients || []).map((i) => `<tr><td><b>${esc(i.name)}</b></td><td style="${i.quantity <= i.min_threshold ? "color:var(--danger)" : ""}">${i.quantity} ${esc(i.unit)}</td><td>${i.min_threshold}</td><td>${(i.unit_cost_micros / 1e6).toFixed(4)} $/${esc(i.unit)}</td><td>${esc(sup.find((s) => s.id === i.supplier_id)?.name || "")}</td>
      <td><button class="btn btn-sm" data-mv="${esc(i.id)}">Mouvement</button></td></tr>`))}
    <form id="if" class="form-grid card" style="margin-top:14px">${field("Nouvel ingrédient", `<input name="name" required>`)}${field("Unité", `<select name="unit"><option value="g">g</option><option value="kg">kg</option><option value="ml">ml</option><option value="l">l</option><option value="unit">unité</option></select>`)}
      ${field("Coût par unité ($)", `<input name="unitCost" inputmode="decimal" required>`)}${field("Seuil d'alerte", `<input name="minThreshold" data-type="float" value="0">`)}${field("Fournisseur", `<select name="supplierId"><option value="">—</option>${sup.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</select>`)}<div class="field"><label>&nbsp;</label><button class="btn btn-sm">Ajouter</button></div></form>
    <div class="grid cols-2" style="margin-top:14px;align-items:start">
      <div class="card"><h3>Recette d'un produit</h3>${field("Produit", `<select id="rp"><option value="">—</option>${menu.products.map((p) => `<option value="${esc(p.id)}">${esc(p.name_fr)}</option>`).join("")}</select>`)}<div id="recipe"></div></div>
      <div class="card"><h3>Fournisseurs</h3>${table(["Nom", "Contact"], sup.map((s) => `<tr><td>${esc(s.name)}</td><td class="small">${esc(s.contact || "")} ${esc(s.phone || "")} ${esc(s.email || "")}</td></tr>`))}
        <form id="sf" class="row" style="margin-top:10px"><input name="name" placeholder="Nom" required style="flex:1"><input name="phone" data-type="opt" placeholder="Téléphone" style="flex:1"><button class="btn btn-sm">Ajouter</button></form></div></div>`;
  $("#if").onsubmit = (e) => { e.preventDefault(); const f = formData(e.target); busy(e.submitter, async () => { await api("/api/admin/inventory/ingredients", { method: "POST", body: { name: f.name, unit: f.unit, unitCostMicros: Math.round(Number(String(f.unitCost).replace(",", ".")) * 1e6), minThreshold: f.minThreshold ?? 0, supplierId: f.supplierId || null } }); reload(); }); };
  $("#sf").onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/admin/inventory/suppliers", { method: "POST", body: formData(e.target) }); reload(); }); };
  ws.onclick = (e) => {
    const mv = e.target.closest("[data-mv]");
    if (!mv) return;
    const ing = inv.ingredients.find((i) => i.id === mv.dataset.mv);
    const box = modal(`<h3>${esc(ing.name)} — mouvement de stock</h3><form id="mf">${field("Type", `<select name="kind"><option value="in">Réception (entrée)</option><option value="out">Sortie</option><option value="loss">Perte</option><option value="count">Inventaire (quantité comptée)</option><option value="adjustment">Correction (+/-)</option></select>`)}
      ${field(`Quantité (${esc(ing.unit)})`, `<input name="quantity" data-type="float" required>`)}${field("Motif", `<input name="reason" data-type="opt">`, "Obligatoire pour sortie, perte et correction.")}<button class="btn btn-primary">Enregistrer</button></form>`);
    $("#mf", box).onsubmit = (ev) => { ev.preventDefault(); busy(ev.submitter, async () => { await api("/api/admin/inventory/movements", { method: "POST", body: { ...formData(ev.target), ingredientId: ing.id } }); box.close(); reload(); }); };
  };
  $("#rp").onchange = async (e) => {
    const pid = e.target.value, box = $("#recipe");
    if (!pid) { box.innerHTML = ""; return; }
    const r = await api(`/api/admin/inventory/recipes/${pid}`);
    let lines = r.lines.map((l) => ({ ingredientId: l.ingredientId ?? l.ingredient_id, quantity: l.quantity }));
    const draw = () => { box.innerHTML = `<p class="small">Coût calculé : <b>${money(r.baseCostCents)}</b></p>${lines.map((l, i) => `<div class="row" style="margin-bottom:6px"><select data-ri="${i}" style="flex:2">${inv.ingredients.map((g) => `<option value="${esc(g.id)}" ${g.id === l.ingredientId ? "selected" : ""}>${esc(g.name)} (${esc(g.unit)})</option>`).join("")}</select><input data-rq="${i}" value="${l.quantity}" inputmode="decimal" style="flex:1"><button class="btn btn-ghost btn-sm" data-rx="${i}">✕</button></div>`).join("")}
      <div class="row"><button class="btn btn-sm" id="radd" ${inv.ingredients.length ? "" : "disabled"}>+ Ingrédient</button><button class="btn btn-sm btn-primary" id="rsave">Enregistrer la recette</button></div>`; };
    draw();
    box.onclick = (ev) => {
      if (ev.target.id === "radd") { lines.push({ ingredientId: inv.ingredients[0].id, quantity: 1 }); draw(); }
      const x = ev.target.closest("[data-rx]"); if (x) { lines.splice(Number(x.dataset.rx), 1); draw(); }
      if (ev.target.id === "rsave") busy(ev.target, async () => { await api("/api/admin/inventory/recipes", { method: "PUT", body: { productId: pid, lines, updateCost: true } }); toast("Recette enregistrée, coût mis à jour"); $("#rp").dispatchEvent(new Event("change")); });
    };
    box.onchange = (ev) => { const s = ev.target.closest("[data-ri]"); if (s) lines[Number(s.dataset.ri)].ingredientId = s.value; };
    box.oninput = (ev) => { const q = ev.target.closest("[data-rq]"); if (q) lines[Number(q.dataset.rq)].quantity = Number(q.value.replace(",", ".")) || 0; };
  };
};

/* ------------------------------------------------------------------ Horaires, exceptions, zones, capacité */
handlers.horaires = async (ws) => {
  const [h, zones] = await Promise.all([api("/api/admin/settings/hours"), api("/api/admin/settings/zones")]);
  const reload = () => handlers.horaires(ws);
  const DAYS = ["Dimanche", "Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi"];
  const svc = (service, label) => `<div class="card"><h3>${label}</h3><form data-hours="${service}">${[1, 2, 3, 4, 5, 6, 0].map((d) => { const r = h.hours.filter((x) => x.service === service && x.weekday === d); return `<div class="row" style="margin-bottom:6px"><span style="width:96px">${DAYS[d]}</span>
      <input type="time" name="o${d}" value="${r[0]?.opens || ""}" style="width:auto"> – <input type="time" name="c${d}" value="${r[0]?.closes || ""}" style="width:auto">${r.length > 1 ? `<span class="small muted">+${r.length - 1} plage(s)</span>` : ""}</div>`; }).join("")}
      <p class="small muted">Laissez vide pour « fermé ». Une fermeture après minuit (ex. 23:00 – 02:00) est acceptée.</p><button class="btn btn-sm btn-primary">Enregistrer</button></form></div>`;
  ws.innerHTML = `<h1>Horaires et capacité</h1><div class="grid cols-3" style="align-items:start">${svc("restaurant", "Restaurant (salle)")}${svc("pickup", "Ramassage")}${svc("delivery", "Livraison")}</div>
    <div class="card" style="margin-top:16px"><h3>Fermetures et horaires exceptionnels</h3>${table(["Date", "Service", "Horaire", "Motif", ""], h.exceptions.map((x) => `<tr><td>${esc(x.date)}</td><td>${esc(x.service)}</td><td>${x.closed ? "Fermé" : `${esc(x.opens)}–${esc(x.closes)}`}</td><td>${esc(x.reason || "")}</td><td><button class="btn btn-ghost btn-sm" data-dex="${esc(x.id)}">✕</button></td></tr>`))}
      <form id="exf" class="form-grid" style="margin-top:10px">${field("Date", `<input type="date" name="date" required>`)}${field("Service", `<select name="service"><option value="all">Tous</option><option value="restaurant">Restaurant</option><option value="pickup">Ramassage</option><option value="delivery">Livraison</option></select>`)}
        ${field("Ouverture", `<input type="time" name="opens" data-type="opt">`)}${field("Fermeture", `<input type="time" name="closes" data-type="opt">`)}${field("Motif", `<input name="reason" data-type="opt">`)}<div class="field"><label class="check"><input type="checkbox" name="closed" checked> Fermé toute la journée</label><button class="btn btn-sm">Ajouter</button></div></form></div>
    <div class="card" style="margin-top:16px"><h3>Capacité d'un créneau précis</h3><p class="small muted">La capacité par défaut se règle dans Paramètres › Commandes. Ici, vous pouvez ajuster un créneau particulier (jamais sous le nombre déjà réservé).</p>
      <form id="capf" class="form-grid">${field("Date", `<input type="date" name="date" value="${todayLocal()}" required>`)}${field("Heure", `<input type="time" name="time" required>`)}${field("Mode", `<select name="fulfillment"><option value="delivery">Livraison</option><option value="pickup">Ramassage</option></select>`)}${field("Capacité", `<input name="capacity" data-type="int" required>`)}<div class="field"><label>&nbsp;</label><button class="btn btn-sm">Enregistrer</button></div></form><div id="caplist"></div></div>
    <div class="card" style="margin-top:16px"><h3>Zones de livraison particulières</h3><p class="small muted">Par défaut : rayon et frais de Paramètres › Livraison. Ajoutez des zones si vous voulez des frais différents selon la distance.</p>
      ${table(["Nom", "Rayon", "Frais", "Minimum", "Active"], zones.zones.map((z) => `<tr><td>${esc(z.name)}</td><td>${z.radius_m / 1000} km</td><td>${money(z.fee_cents)}</td><td>${money(z.min_order_cents)}</td><td><input type="checkbox" data-zone="${esc(z.id)}" ${z.active ? "checked" : ""}></td></tr>`))}
      <form id="zf" class="form-grid" style="margin-top:10px">${field("Nom", `<input name="name" required>`)}${field("Rayon (km)", `<input name="radiusKm" inputmode="decimal" required>`)}${field("Frais ($)", `<input name="feeCents" data-type="money" required>`)}${field("Minimum ($)", `<input name="minOrderCents" data-type="money" value="0">`)}<div class="field"><label>&nbsp;</label><button class="btn btn-sm">Ajouter (centrée sur le restaurant)</button></div></form></div>`;
  ws.addEventListener("submit", (e) => {
    const hf = e.target.closest("[data-hours]");
    if (!hf) return;
    e.preventDefault();
    const f = formData(hf);
    const body = [0, 1, 2, 3, 4, 5, 6].filter((d) => f[`o${d}`] && f[`c${d}`]).map((d) => ({ weekday: d, opens: f[`o${d}`], closes: f[`c${d}`] }));
    // Les plages supplémentaires déjà saisies (ex. midi + soir) sont conservées.
    const extra = h.hours.filter((x) => x.service === hf.dataset.hours).filter((x, i, arr) => arr.findIndex((y) => y.weekday === x.weekday) !== i && body.some((b) => b.weekday === x.weekday)).map((x) => ({ weekday: x.weekday, opens: x.opens, closes: x.closes }));
    busy(e.submitter, async () => { await api(`/api/admin/settings/hours/${hf.dataset.hours}`, { method: "PUT", body: [...body, ...extra] }); toast("Horaires enregistrés"); reload(); });
  });
  $("#exf").onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/admin/settings/exceptions", { method: "POST", body: formData(e.target) }); reload(); }); };
  $("#capf").onsubmit = (e) => { e.preventDefault(); const f = formData(e.target); busy(e.submitter, async () => { await api("/api/admin/settings/capacity", { method: "PUT", body: f }); toast("Capacité enregistrée"); showCap(f.date); }); };
  const showCap = async (date) => { const r = await api(`/api/admin/settings/capacity?date=${date}`); $("#caplist").innerHTML = table(["Heure", "Mode", "Réservé / capacité"], r.slots.map((s) => `<tr><td>${esc(s.time)}</td><td>${esc(s.fulfillment)}</td><td>${s.reserved} / ${s.capacity}</td></tr>`)); };
  $("#capf").date.onchange = (e) => showCap(e.target.value);
  showCap(todayLocal());
  $("#zf").onsubmit = async (e) => {
    e.preventDefault();
    const f = formData(e.target);
    const st = await api("/api/store");
    if (st.address.lat === null) { toast("Positionnez d'abord le restaurant sur la carte (Paramètres › Adresse).", "err"); return; }
    busy(e.submitter, async () => { await api("/api/admin/settings/zones", { method: "POST", body: { name: f.name, centerLat: st.address.lat, centerLng: st.address.lng, radiusM: Math.round(Number(String(f.radiusKm).replace(",", ".")) * 1000), feeCents: f.feeCents, minOrderCents: f.minOrderCents ?? 0 } }); reload(); });
  };
  ws.addEventListener("click", (e) => { const d = e.target.closest("[data-dex]"); if (d) busy(d, async () => { await api(`/api/admin/settings/exceptions/${d.dataset.dex}`, { method: "DELETE" }); reload(); }); });
  ws.addEventListener("change", (e) => { const z = e.target.closest("[data-zone]"); if (z) api(`/api/admin/settings/zones/${z.dataset.zone}`, { method: "PATCH", body: { active: z.checked } }).catch(fail); });
};

/* ------------------------------------------------------------------ Clients, avis, marketing, messages */
handlers.clients = async (ws, q = "") => {
  const r = await api(`/api/admin/customers?q=${encodeURIComponent(q)}`);
  ws.innerHTML = `<h1>Clients</h1><input id="cq" placeholder="Rechercher (nom, courriel, téléphone)" value="${esc(q)}" style="max-width:420px;margin-bottom:12px">
    ${table(["Client", "Contact", "Commandes", "Dépensé", "Points", "Consentements", "Inscrit", ""], r.customers.map((c) => `<tr><td>${esc(c.firstName)} ${esc(c.lastName)}${c.deletionRequestedAt ? '<div class="small" style="color:var(--danger)">Suppression demandée</div>' : ""}</td><td class="small">${esc(c.email)}<br>${esc(c.phone || "")}</td>
      <td>${c.orders}</td><td>${money(c.spent)}</td><td>${c.points ?? 0}</td><td class="small">Courriel ${yes(c.emailConsent)} · SMS ${yes(c.smsConsent)}</td><td>${dateTime(c.createdAt, { dateStyle: "short" })}</td>
      <td>${can("loyalty.manage") ? `<button class="btn btn-ghost btn-sm" data-pts="${esc(c.id)}">Points</button>` : ""}${can("customers.manage") ? `<button class="btn btn-danger btn-sm" data-anon="${esc(c.id)}">Anonymiser</button>` : ""}</td></tr>`))}`;
  let h; $("#cq").oninput = (e) => { clearTimeout(h); h = setTimeout(() => handlers.clients(ws, e.target.value), 350); };
  ws.onclick = (e) => {
    const a = e.target.closest("[data-anon]"), p = e.target.closest("[data-pts]");
    if (a && confirmBox("Anonymiser ce client ? Ses données personnelles seront effacées (les commandes restent pour la comptabilité). Action définitive.")) busy(a, async () => { await api(`/api/admin/customers/${a.dataset.anon}/anonymize`, { method: "POST", body: {} }); handlers.clients(ws, q); });
    if (p) { const pts = prompt("Points à ajouter (négatif pour retirer) :"); const note = pts && prompt("Motif :"); if (note) busy(p, async () => { await api("/api/admin/marketing/loyalty/adjust", { method: "POST", body: { userId: p.dataset.pts, points: Number(pts), note } }); handlers.clients(ws, q); }); }
  };
};
handlers.avis = async (ws, status = "pending") => {
  const r = await api(`/api/admin/reviews?status=${status}`);
  ws.innerHTML = `<h1>Avis clients</h1><div class="chips" style="position:static">${[["pending", "En attente"], ["published", "Publiés"], ["hidden", "Masqués"], ["flagged", "Signalés"]].map(([s, l]) => `<button class="chip ${s === status ? "active" : ""}" data-rs="${s}">${l}</button>`).join("")}</div>
    ${r.reviews.map((v) => `<div class="card" style="margin-bottom:12px"><div class="row between"><span>${"★".repeat(v.rating)} · <b>${esc(v.authorName)}</b> · commande #${v.number}${v.flaggedCount ? ` · <span style="color:var(--danger)">${v.flaggedCount} signalement(s)</span>` : ""}</span><span class="small muted">${dateTime(v.createdAt)}</span></div>
      ${v.comment ? `<p>${esc(v.comment)}</p>` : ""}${JSON.parse(v.photos || "[]").filter(Boolean).length ? `<p class="small">${JSON.parse(v.photos).filter(Boolean).length} photo(s) (visibles après publication)</p>` : ""}
      <textarea data-reply="${esc(v.id)}" placeholder="Réponse publique du restaurant">${esc(v.reply || "")}</textarea>
      <div class="row" style="margin-top:8px"><button class="btn btn-sm btn-primary" data-pub="${esc(v.id)}">Publier</button><button class="btn btn-sm" data-hide="${esc(v.id)}">Masquer</button><button class="btn btn-sm btn-ghost" data-savereply="${esc(v.id)}">Enregistrer la réponse</button></div></div>`).join("") || emptyState("Aucun avis dans cette liste")}`;
  const patch = (id, body, btn) => busy(btn, async () => { await api(`/api/admin/reviews/${id}`, { method: "PATCH", body }); toast("Enregistré"); handlers.avis(ws, status); });
  ws.onclick = (e) => {
    const rs = e.target.closest("[data-rs]"), pub = e.target.closest("[data-pub]"), hide = e.target.closest("[data-hide]"), sr = e.target.closest("[data-savereply]");
    if (rs) handlers.avis(ws, rs.dataset.rs);
    const reply = (id) => $(`[data-reply="${id}"]`).value.trim() || null;
    if (pub) patch(pub.dataset.pub, { status: "published", reply: reply(pub.dataset.pub) }, pub);
    if (hide) patch(hide.dataset.hide, { status: "hidden" }, hide);
    if (sr) patch(sr.dataset.savereply, { reply: reply(sr.dataset.savereply) }, sr);
  };
};
handlers.marketing = async (ws) => {
  const [c, rw, cp] = await Promise.all([api("/api/admin/marketing/coupons"), can("loyalty.manage") ? api("/api/admin/marketing/rewards") : { rewards: [] }, can("marketing.manage") ? api("/api/admin/marketing/campaigns") : { campaigns: [] }]);
  const reload = () => handlers.marketing(ws);
  const valueTxt = (k, v) => (k === "percent" ? `${v / 100} %` : k === "fixed" ? money(v) : "Livraison offerte");
  ws.innerHTML = `<h1>Promotions et fidélité</h1>
    <div class="card"><h3>Codes promo</h3>${table(["Code", "Réduction", "Validité", "Utilisations", "Actif"], c.coupons.map((x) => `<tr><td><b>${esc(x.code)}</b><div class="small muted">${esc(x.description || "")}</div></td><td>${valueTxt(x.kind, x.value)}${x.minSubtotalCents ?? x.min_subtotal_cents ? `<div class="small">min. ${money(x.minSubtotalCents ?? x.min_subtotal_cents)}</div>` : ""}</td>
      <td class="small">${x.startsAt ?? x.starts_at ? dateTime(x.startsAt ?? x.starts_at, { dateStyle: "short" }) : "—"} → ${x.endsAt ?? x.ends_at ? dateTime(x.endsAt ?? x.ends_at, { dateStyle: "short" }) : "∞"}</td><td>${x.used ?? x.redemptions ?? 0}${x.maxRedemptions ?? x.max_redemptions ? ` / ${x.maxRedemptions ?? x.max_redemptions}` : ""}</td><td><input type="checkbox" data-cact="${esc(x.id)}" ${x.active ? "checked" : ""}></td></tr>`))}
      <form id="cpf" class="form-grid" style="margin-top:10px">${field("Code", `<input name="code" required style="text-transform:uppercase">`)}${field("Type", `<select name="kind"><option value="percent">Pourcentage</option><option value="fixed">Montant fixe</option><option value="free_delivery">Livraison offerte</option></select>`)}
        ${field("Valeur", `<input name="val" inputmode="decimal" placeholder="10 (= 10 % ou 10 $)">`)}${field("Achat minimum ($)", `<input name="minSubtotalCents" data-type="money" value="0">`)}${field("Fin (facultatif)", `<input type="date" name="ends">`)}${field("Utilisations max", `<input name="maxRedemptions" data-type="int">`)}${field("Par client", `<input name="perCustomerLimit" data-type="int" value="1">`)}${field("Description", `<input name="description" data-type="opt">`)}<div class="field"><label>&nbsp;</label><button class="btn btn-sm btn-primary">Créer</button></div></form></div>
    ${can("loyalty.manage") ? `<div class="card" style="margin-top:16px"><h3>Récompenses Sparta Rewards</h3><p class="small muted">Activez le programme dans Paramètres › Fidélité.</p>${table(["Récompense", "Points", "Valeur", "Active"], rw.rewards.map((x) => `<tr><td>${esc(x.name_fr)}</td><td>${x.points_cost}</td><td>${valueTxt(x.reward_kind, x.value)}</td><td><input type="checkbox" data-ract="${esc(x.id)}" ${x.active ? "checked" : ""}></td></tr>`))}
      <form id="rwf" class="form-grid" style="margin-top:10px">${field("Nom", `<input name="name_fr" required>`)}${field("Coût en points", `<input name="pointsCost" data-type="int" required>`)}${field("Type", `<select name="kind"><option value="fixed">Montant fixe</option><option value="percent">Pourcentage</option><option value="free_delivery">Livraison offerte</option></select>`)}${field("Valeur", `<input name="val" inputmode="decimal">`)}<div class="field"><label>&nbsp;</label><button class="btn btn-sm">Ajouter</button></div></form></div>` : ""}
    ${can("marketing.manage") ? `<div class="card" style="margin-top:16px"><h3>Campagnes</h3><p class="small muted">Envoyées uniquement aux clients ayant accepté de recevoir des offres (Loi 25 / LCAP).</p>${table(["Nom", "Canal", "Statut", "Destinataires", ""], cp.campaigns.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.channel)}</td><td>${esc(x.status)}</td><td>${x.recipients_count ?? ""}</td><td>${x.status === "draft" ? `<button class="btn btn-sm btn-gold" data-send="${esc(x.id)}">Envoyer</button>` : ""}</td></tr>`))}
      <form id="cmf" style="margin-top:10px"><div class="form-grid">${field("Nom", `<input name="name" required>`)}${field("Canal", `<select name="channel"><option value="email">Courriel</option><option value="sms">SMS</option></select>`)}${field("Objet (courriel)", `<input name="subject" data-type="opt">`)}</div>${field("Message", `<textarea name="body" required minlength="10"></textarea>`)}<button class="btn btn-sm">Créer le brouillon</button></form></div>` : ""}`;
  const amount = (kind, v) => (kind === "percent" ? Math.round(Number(String(v).replace(",", ".")) * 100) : kind === "fixed" ? Math.round(Number(String(v).replace(",", ".")) * 100) : 0);
  $("#cpf").onsubmit = (e) => { e.preventDefault(); const f = formData(e.target); busy(e.submitter, async () => {
    await api("/api/admin/marketing/coupons", { method: "POST", body: { code: f.code, kind: f.kind, value: amount(f.kind, f.val), minSubtotalCents: f.minSubtotalCents ?? 0, maxRedemptions: f.maxRedemptions, perCustomerLimit: f.perCustomerLimit, description: f.description, endsAt: f.ends ? new Date(`${f.ends}T23:59:59-05:00`).getTime() : null } }); reload(); }); };
  $("#rwf")?.addEventListener("submit", (e) => { e.preventDefault(); const f = formData(e.target); busy(e.submitter, async () => { await api("/api/admin/marketing/rewards", { method: "POST", body: { name_fr: f.name_fr, pointsCost: f.pointsCost, kind: f.kind, value: amount(f.kind, f.val) } }); reload(); }); });
  $("#cmf")?.addEventListener("submit", (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/admin/marketing/campaigns", { method: "POST", body: formData(e.target) }); reload(); }); });
  ws.onchange = (e) => {
    const ca = e.target.closest("[data-cact]"), ra = e.target.closest("[data-ract]");
    if (ca) api(`/api/admin/marketing/coupons/${ca.dataset.cact}`, { method: "PATCH", body: { active: ca.checked } }).catch(fail);
    if (ra) api(`/api/admin/marketing/rewards/${ra.dataset.ract}`, { method: "PATCH", body: { active: ra.checked } }).catch(fail);
  };
  ws.onclick = (e) => { const s = e.target.closest("[data-send]"); if (s && confirmBox("Envoyer cette campagne maintenant aux clients consentants ?")) busy(s, async () => { const r = await api(`/api/admin/marketing/campaigns/${s.dataset.send}/send`, { method: "POST", body: {} }); toast(`${r.queued} envoi(s) programmé(s)`); reload(); }); };
};
handlers.messages = async (ws) => {
  const r = await api("/api/admin/logs/messages");
  ws.innerHTML = `<h1>Messages du formulaire de contact</h1>${r.messages.map((m) => `<div class="card" style="margin-bottom:12px"><div class="row between"><b>${esc(m.subject)}</b><span class="small muted">${dateTime(m.created_at)}</span></div>
    <p class="small">${esc(m.name)} · <a href="mailto:${esc(m.email)}">${esc(m.email)}</a> ${esc(m.phone || "")}</p><p style="white-space:pre-line">${esc(m.message)}</p>
    <select data-ms="${esc(m.id)}" style="width:auto">${[["new", "Nouveau"], ["answered", "Répondu"], ["archived", "Archivé"]].map(([s, l]) => `<option value="${s}" ${s === m.status ? "selected" : ""}>${l}</option>`).join("")}</select></div>`).join("") || emptyState("Aucun message")}`;
  ws.onchange = (e) => { const s = e.target.closest("[data-ms]"); if (s) api(`/api/admin/logs/messages/${s.dataset.ms}`, { method: "PATCH", body: { status: s.value } }).then(() => toast("Enregistré")).catch(fail); };
};

/* ------------------------------------------------------------------ Finances */
handlers.finances = async (ws, from = `${todayLocal().slice(0, 8)}01`, to = todayLocal()) => {
  const q = `from=${from}&to=${to}`;
  const [s, pr, ex] = await Promise.all([api(`/api/admin/finance/summary?${q}`), api(`/api/admin/finance/products?${q}`), api(`/api/admin/finance/expenses?${q}`)]);
  const line = (l, v, strong = false) => `<div class="row between" style="padding:6px 0;border-bottom:1px solid var(--line-soft)"><span>${l}</span>${strong ? `<b class="price">${v}</b>` : `<span>${v}</span>`}</div>`;
  const CATS = { rent: "Loyer", salaries: "Salaires", electricity: "Électricité", supplies: "Fournitures", ingredients: "Ingrédients", packaging: "Emballages", delivery: "Livraison", advertising: "Publicité", maintenance: "Entretien", other: "Autre" };
  ws.innerHTML = `<div class="row between"><h1 style="margin:0">Finances</h1><div class="row"><input type="date" id="ff" value="${from}" style="width:auto"> → <input type="date" id="ft" value="${to}" style="width:auto"><button class="btn btn-sm" id="fcsv">Rapport CSV</button></div></div>
    <div class="grid cols-2" style="margin-top:16px;align-items:start">
      <div class="card"><h3>Résultat de la période</h3>${line("Commandes comptabilisées", s.orders)}${line("Sous-total produits", money(s.subtotal))}${line("Réductions", "−" + money(s.discounts))}${line("Frais de livraison", money(s.deliveryFees))}${line("Remboursements", "−" + money(s.refunds))}
        ${line("<b>Ventes nettes</b>", money(s.netSales), true)}${line("TPS perçue (à remettre)", money(s.tps))}${line("TVQ perçue (à remettre)", money(s.tvq))}${line("Pourboires (aux employés)", money(s.tips))}
        ${line("Frais Stripe", money(s.stripeFees) + (s.stripeFeesUnknown ? ` <span class="small" style="color:var(--warn)">(${s.stripeFeesUnknown} inconnu(s))</span>` : ""))}${line("Coût théorique des recettes", money(s.recipeCost) + (s.itemsWithoutCost ? ` <span class="small" style="color:var(--warn)">(${s.itemsWithoutCost} article(s) sans coût)</span>` : ""))}
        ${line("Dépenses", money(s.expenseTotal))}${line("<b>Bénéfice estimé</b>", money(s.estimatedProfit), true)}<ul class="small muted">${s.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>
      <div class="card"><h3>Dépenses</h3>${table(["Date", "Catégorie", "Montant", "Taxes", ""], ex.expenses.map((x) => `<tr><td>${esc(x.incurred_on)}</td><td>${esc(CATS[x.category] || x.category)}<div class="small muted">${esc(x.description || "")} ${esc(x.supplierName || "")}</div></td><td>${money(x.amount_cents)}</td><td class="small">${money(x.tps_cents)} / ${money(x.tvq_cents)}</td><td>${can("finance.manage") ? `<button class="btn btn-ghost btn-sm" data-dexp="${esc(x.id)}">✕</button>` : ""}</td></tr>`))}
        ${can("finance.manage") ? `<form id="exf" class="form-grid" style="margin-top:10px">${field("Date", `<input type="date" name="incurredOn" value="${todayLocal()}" required>`)}${field("Catégorie", `<select name="category">${Object.entries(CATS).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>`)}${field("Montant avant taxes ($)", `<input name="amountCents" data-type="money" required>`)}${field("TPS payée ($)", `<input name="tpsCents" data-type="money" value="0">`)}${field("TVQ payée ($)", `<input name="tvqCents" data-type="money" value="0">`)}${field("Description", `<input name="description" data-type="opt">`)}<div class="field"><label>&nbsp;</label><button class="btn btn-sm">Ajouter</button></div></form>` : ""}</div>
    </div>
    <div class="card" style="margin-top:16px"><h3>Marge par produit</h3>${table(["Produit", "Qté", "Ventes", "Coût", "Marge", "%"], pr.products.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.qty}</td><td>${money(p.revenue)}</td><td>${p.missingCost ? '<span style="color:var(--warn)">inconnu</span>' : money(p.cost)}</td><td>${p.margin === null ? "—" : money(p.margin)}</td><td>${p.marginPct === null ? "—" : p.marginPct + " %"}</td></tr>`))}</div>`;
  const re = () => handlers.finances(ws, $("#ff").value, $("#ft").value);
  $("#ff").onchange = re; $("#ft").onchange = re;
  $("#fcsv").onclick = () => downloadUrl(`/api/admin/finance/report.csv?${q}`);
  $("#exf")?.addEventListener("submit", (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/admin/finance/expenses", { method: "POST", body: { ...formData(e.target), supplierId: null } }); re(); }); });
  ws.onclick = (e) => { const d = e.target.closest("[data-dexp]"); if (d && confirmBox("Supprimer cette dépense ?")) busy(d, async () => { await api(`/api/admin/finance/expenses/${d.dataset.dexp}`, { method: "DELETE" }); re(); }); };
};

/* ------------------------------------------------------------------ Équipe */
handlers.equipe = async (ws) => {
  const [s, r] = await Promise.all([api("/api/admin/staff"), api("/api/admin/staff/roles")]);
  const reload = () => handlers.equipe(ws);
  const roleName = (id) => r.roles.find((x) => x.id === id)?.name_fr || id;
  ws.innerHTML = `<h1>Équipe</h1>${table(["Nom", "Courriel", "Rôle", "Actif", ""], s.staff.map((m) => `<tr><td>${esc(m.displayName)}</td><td>${esc(m.email)}</td>
    <td>${m.role === "owner" ? roleName("owner") : `<select data-role="${esc(m.id)}">${r.roles.filter((x) => x.id !== "owner").map((x) => `<option value="${x.id}" ${x.id === m.role ? "selected" : ""}>${esc(x.name_fr)}</option>`).join("")}</select>`}</td>
    <td>${m.role === "owner" ? "✓" : `<input type="checkbox" data-active="${esc(m.id)}" ${m.active ? "checked" : ""}>`}</td><td><button class="btn btn-ghost btn-sm" data-revoke="${esc(m.id)}">Déconnecter partout</button></td></tr>`))}
    <form id="sf" class="card" style="margin-top:16px"><h3>Ajouter un membre</h3><div class="form-grid">${field("Prénom", `<input name="firstName" required>`)}${field("Nom", `<input name="lastName" required>`)}${field("Courriel", `<input name="email" type="email" required>`)}
      ${field("Rôle", `<select name="role">${r.roles.filter((x) => x.id !== "owner").map((x) => `<option value="${x.id}">${esc(x.name_fr)}</option>`).join("")}</select>`)}${field("Mot de passe provisoire", `<input name="password" type="text" minlength="10" required>`, "Communiquez-le en personne ; demandez de le changer à la première connexion.")}</div><button class="btn btn-primary">Créer le compte</button></form>
    <div class="card" style="margin-top:16px"><h3>Rôles et permissions</h3>${table(["Rôle", "Permissions"], r.roles.map((x) => `<tr><td>${esc(x.name_fr)}</td><td class="small">${x.permissions.map(esc).join(", ")}</td></tr>`))}</div>`;
  $("#sf").onsubmit = (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/admin/staff", { method: "POST", body: formData(e.target) }); toast("Compte créé"); reload(); }); };
  ws.onchange = (e) => {
    const ro = e.target.closest("[data-role]"), ac = e.target.closest("[data-active]");
    if (ro) api(`/api/admin/staff/${ro.dataset.role}`, { method: "PATCH", body: { role: ro.value } }).then(() => toast("Rôle modifié")).catch((er) => { fail(er); reload(); });
    if (ac) api(`/api/admin/staff/${ac.dataset.active}`, { method: "PATCH", body: { active: ac.checked } }).then(() => toast(ac.checked ? "Réactivé" : "Désactivé")).catch((er) => { fail(er); reload(); });
  };
  ws.onclick = (e) => { const rv = e.target.closest("[data-revoke]"); if (rv) busy(rv, async () => { await api(`/api/admin/staff/${rv.dataset.revoke}/revoke-sessions`, { method: "POST", body: {} }); toast("Sessions fermées"); }); };
};

/* ------------------------------------------------------------------ Paramètres (formulaires générés à partir des vraies valeurs) */
const SETTING_INFO = {
  "store.identity": ["Identité du restaurant", { name: "Nom", phone: "Téléphone", email: "Courriel public" }],
  "store.address": ["Adresse", { line: "Adresse", city: "Ville", province: "Province", postalCode: "Code postal", country: "Pays", lat: "Latitude (calculée)", lng: "Longitude (calculée)" }],
  "delivery.rules": ["Livraison", { enabled: "Livraison activée", radiusM: "Rayon maximal (mètres)", feeCents: "Frais de livraison (cents)", minOrderCents: "Commande minimum (cents)", freeOverCents: "Livraison offerte dès (cents, vide = jamais)", avgSpeedKmh: "Vitesse moyenne de repli (km/h)", handoffMinutes: "Minutes de remise au client", driversSelfAssign: "Les livreurs peuvent prendre une livraison eux-mêmes", maxDeliveryMinutes: "Durée de trajet maximale (min)" }],
  "ordering.rules": ["Commandes", { asapEnabled: "Commandes immédiates", scheduledEnabled: "Commandes programmées", maxDaysAhead: "Jours à l'avance maximum", slotIntervalMin: "Intervalle des créneaux (10, 15, 20, 30 ou 60 min)", slotCapacityDelivery: "Commandes par créneau (livraison)", slotCapacityPickup: "Commandes par créneau (ramassage)", minLeadMinutes: "Délai minimum avant un créneau (min)", sameDayCutoff: "Heure limite pour le jour même (HH:MM, vide = aucune)", kitchenCapacityPer15Min: "Capacité cuisine par 15 min", releaseBufferMin: "Marge avant lancement en cuisine (min)", reminderMinutesBefore: "Rappel au client avant l'heure (min)" }],
  "payments.methods": ["Paiements", { card: "Carte bancaire via Stripe (après tests seulement)", cashOnDelivery: "Paiement à la livraison", payAtPickup: "Paiement au ramassage" }],
  "tax.quebec": ["Taxes du Québec", { tpsRateMilliPct: "TPS (millièmes de %, 5000 = 5 %)", tvqRateMilliPct: "TVQ (millièmes de %, 9975 = 9,975 %)", tpsNumber: "N° TPS", tvqNumber: "N° TVQ", taxDeliveryFee: "Taxer les frais de livraison", taxTips: "Taxer les pourboires" }],
  "reservations.rules": ["Réservations", { enabled: "Réservations en ligne", slotIntervalMin: "Intervalle (min)", durationMin: "Durée d'une table (min)", maxPartyAuto: "Confirmation automatique jusqu'à (pers.)", maxPartyOnline: "Taille maximale en ligne", autoConfirm: "Confirmation automatique", maxDaysAhead: "Jours à l'avance", minLeadMinutes: "Délai minimum (min)", lateGraceMin: "Tolérance de retard (min)", reminderHoursBefore: "Rappel (heures avant)" }],
  "group.rules": ["Groupes", { maxItemsDirect: "Articles max en commande directe", maxTotalCentsDirect: "Montant max en commande directe (cents)", minLeadHours: "Préavis minimum (heures)" }],
  "loyalty.rules": ["Fidélité", { enabled: "Programme Sparta Rewards actif", pointsPerDollar: "Points par dollar", welcomePoints: "Points de bienvenue", birthdayPoints: "Points d'anniversaire", milestoneEvery: "Bonus toutes les N commandes", milestonePoints: "Points du bonus" }],
  "assistant.settings": ["Assistant", { enabled: "Assistant visible sur le site", model: "Modèle (facultatif)", handoffEmail: "Courriel de transfert à l'équipe" }],
};
handlers.parametres = async (ws) => {
  const { settings } = await api("/api/admin/settings");
  const input = (key, k, v) => {
    const id = `${key}.${k}`;
    if (typeof v === "boolean") return `<label class="check" style="margin-bottom:10px"><input type="checkbox" name="${k}" data-kind="bool" ${v ? "checked" : ""} id="${id}"> <span>${esc(SETTING_INFO[key][1][k] || k)}</span></label>`;
    if (v !== null && typeof v === "object") return field(esc(SETTING_INFO[key][1][k] || k), `<textarea name="${k}" data-kind="json">${esc(JSON.stringify(v, null, 1))}</textarea>`, "Liens (ex. {\"Instagram\": \"https://…\"}).");
    const numeric = typeof v === "number" || (v === null && /Cents|Min|M$|lat|lng/.test(k));
    return field(esc(SETTING_INFO[key][1][k] || k), `<input name="${k}" data-kind="${numeric ? "num" : "str"}" value="${esc(v ?? "")}" ${k === "lat" || k === "lng" ? "readonly" : ""} inputmode="${numeric ? "decimal" : "text"}">`);
  };
  ws.innerHTML = `<h1>Paramètres</h1><p class="small muted">Chaque modification est vérifiée par le serveur et inscrite au journal.</p>
    ${Object.entries(SETTING_INFO).filter(([k]) => settings[k]).map(([key, [title]]) => `<form class="card" data-setting="${key}" style="margin-bottom:16px"><h3>${title}</h3>
      <div class="form-grid">${Object.entries(settings[key]).filter(([, v]) => typeof v !== "boolean").map(([k, v]) => input(key, k, v)).join("")}</div>
      ${Object.entries(settings[key]).filter(([, v]) => typeof v === "boolean").map(([k, v]) => input(key, k, v)).join("")}
      <div class="row"><button class="btn btn-sm btn-primary">Enregistrer</button>${key === "store.address" ? `<button type="button" class="btn btn-sm btn-gold" id="geo">Positionner le restaurant sur la carte</button>` : ""}</div></form>`).join("")}`;
  ws.addEventListener("submit", (e) => {
    const f = e.target.closest("[data-setting]");
    if (!f) return;
    e.preventDefault();
    const key = f.dataset.setting, out = {};
    try {
      for (const el of f.elements) {
        if (!el.name) continue;
        const kind = el.dataset.kind;
        out[el.name] = kind === "bool" ? el.checked : kind === "json" ? JSON.parse(el.value || "{}") : kind === "num" ? (el.value.trim() === "" ? null : Number(el.value.replace(",", "."))) : el.value.trim() === "" && settings[key][el.name] === null ? null : el.value.trim();
      }
    } catch { toast("Format JSON invalide.", "err"); return; }
    if (key === "payments.methods" && out.card && !settings[key].card && !confirmBox("Activer le paiement par carte ? Faites-le seulement après avoir testé Stripe en mode test (voir Intégrations).")) return;
    busy(e.submitter, async () => { await api(`/api/admin/settings/${key}`, { method: "PUT", body: out }); toast("Paramètres enregistrés"); });
  });
  $("#geo")?.addEventListener("click", (e) => busy(e.currentTarget, async () => { const r = await api("/api/admin/settings/geocode-store", { method: "POST", body: {} }); toast(`Position trouvée : ${r.formatted}`, "ok", 8000); handlers.parametres(ws); }));
};

/* ------------------------------------------------------------------ Pages de contenu et image de marque */
const PAGES = { about: "À propos", faq: "FAQ", privacy: "Politique de confidentialité", terms: "Conditions d'utilisation", refunds: "Remboursements", "delivery-info": "Informations de livraison", allergens: "Allergènes", halal: "Halal" };
handlers.contenu = async (ws) => {
  const [{ pages }, { settings }] = await Promise.all([api("/api/admin/settings/content"), api("/api/admin/settings")]);
  const b = settings.branding;
  ws.innerHTML = `<h1>Pages et image de marque</h1>
    ${can("media.manage") ? `<div class="card"><h3>Logo, vidéo d'accueil et image de remplacement</h3><p class="small muted">Stockés dans Cloudflare R2. Vidéo : MP4 ou WebM, 60 Mo max, sans son de préférence. L'image de remplacement s'affiche si la vidéo ne peut pas être lue.</p>
      <div class="grid cols-4">${[["logoKey", "Logo", "image/png,image/svg+xml,image/webp"], ["logoDarkKey", "Logo (variante)", "image/png,image/svg+xml,image/webp"], ["heroVideoKey", "Vidéo d'accueil", "video/mp4,video/webm"], ["heroPosterKey", "Image de remplacement", "image/jpeg,image/webp,image/avif,image/png"]].map(([slot, label, acc]) => `<div><label>${label}</label>
        ${b[slot] ? (slot === "heroVideoKey" ? `<video src="${mediaUrl(b[slot])}" muted style="width:100%;border-radius:10px"></video>` : `<img src="${mediaUrl(b[slot])}" alt="" style="max-height:90px;border-radius:10px">`) : `<p class="small muted">Aucun fichier</p>`}
        <input type="file" data-brand="${slot}" accept="${acc}"></div>`).join("")}</div></div>` : ""}
    ${can("content.manage") ? `<div class="card" style="margin-top:16px"><h3>Pages d'information</h3><p class="small muted">Texte simple : une ligne vide sépare les paragraphes ; « # » en début de ligne pour un titre. Les pages légales doivent être rédigées ou vérifiées par vous (ou un juriste) : rien n'est inventé ici.</p>
      ${Object.entries(PAGES).map(([slug, label]) => { const p = pages.find((x) => x.slug === slug) || {}; return `<details style="margin-bottom:10px"><summary style="cursor:pointer;padding:10px 0"><b>${label}</b> ${p.published ? '<span class="status ok">Publiée</span>' : '<span class="status warn">Non publiée</span>'}</summary>
        <form data-page="${slug}"><div class="form-grid">${field("Titre (FR)", `<input name="title_fr" required value="${esc(p.title_fr || label)}">`)}${field("Titre (EN)", `<input name="title_en" value="${esc(p.title_en || "")}">`)}${field("Titre (AR)", `<input name="title_ar" dir="rtl" value="${esc(p.title_ar || "")}">`)}</div>
          ${field("Texte (FR)", `<textarea name="body_fr" rows="8">${esc(p.body_fr || "")}</textarea>`)}${field("Texte (EN)", `<textarea name="body_en" rows="5">${esc(p.body_en || "")}</textarea>`)}${field("Texte (AR)", `<textarea name="body_ar" dir="rtl" rows="5">${esc(p.body_ar || "")}</textarea>`)}
          <label class="check"><input type="checkbox" name="published" ${p.published ? "checked" : ""}> <span>Publier sur le site</span></label><button class="btn btn-sm btn-primary" style="margin-top:10px">Enregistrer</button></form></details>`; }).join("")}</div>` : ""}`;
  ws.addEventListener("change", (e) => {
    const inp = e.target.closest("[data-brand]");
    const file = inp?.files?.[0];
    if (!file) return;
    busy(null, async () => { await api(`/api/admin/settings/branding/${inp.dataset.brand}`, { method: "PUT", raw: file, headers: { "Content-Type": file.type } }); toast("Fichier enregistré"); state.store = await api("/api/store"); handlers.contenu(ws); });
  });
  ws.addEventListener("submit", (e) => {
    const f = e.target.closest("[data-page]");
    if (!f) return;
    e.preventDefault();
    busy(e.submitter, async () => { await api(`/api/admin/settings/content/${f.dataset.page}`, { method: "PUT", body: formData(f) }); toast("Page enregistrée"); });
  });
};

/* ------------------------------------------------------------------ Intégrations : « opérationnel » seulement après un vrai test */
const ISTATUS = { not_configured: ["Non configuré", "info"], configured: ["Configuré, non testé", "warn"], tested: ["Testé (mode test)", "gold"], operational: ["Opérationnel", "ok"], error: ["Erreur", "err"] };
handlers.integrations = async (ws) => {
  const r = await api("/api/admin/integrations");
  ws.innerHTML = `<h1>Intégrations</h1><p class="muted">Les clés secrètes se saisissent uniquement dans Cloudflare (Workers › sparta-chicken-platform › Paramètres › Variables et secrets), jamais ici ni dans GitHub.</p>
    <div class="grid cols-2">${r.integrations.map((i) => { const [label, cls] = ISTATUS[i.status] || [i.status, "info"]; return `<div class="card"><div class="row between"><h3 style="margin:0">${esc(i.name)}</h3><span class="status ${cls}">${label}</span></div>
      <p class="small">${esc(i.message)}${i.checkedAt ? ` · ${dateTime(i.checkedAt)}` : ""}</p><p class="small muted">${esc(i.guide)}</p>${i.testable ? `<button class="btn btn-sm" data-test="${esc(i.id)}">Tester la connexion</button>` : ""}</div>`; }).join("")}</div>`;
  ws.onclick = (e) => { const b = e.target.closest("[data-test]"); if (b) busy(b, async () => { const res = await api(`/api/admin/integrations/${b.dataset.test}/test`, { method: "POST", body: {} }); toast(res.message, res.status === "error" ? "err" : "ok", 8000); handlers.integrations(ws); }); };
};

/* ------------------------------------------------------------------ Journal et notifications */
handlers.journal = async (ws) => {
  const [a, n] = await Promise.all([api("/api/admin/logs/audit"), can("notifications.manage") ? api("/api/admin/logs/notifications") : { notifications: [] }]);
  ws.innerHTML = `<h1>Journal et notifications</h1>
    ${can("notifications.manage") ? `<h3>Notifications envoyées</h3>${table(["Date", "Canal", "Modèle", "Destinataire", "Statut", ""], n.notifications.map((x) => `<tr><td>${dateTime(x.created_at ?? x.createdAt)}</td><td>${esc(x.channel)}</td><td>${esc(x.template)}</td><td class="small">${esc(x.recipient || "")}</td><td><span class="status ${x.status === "sent" ? "ok" : x.status === "failed" ? "err" : "warn"}">${esc(x.status)}</span><div class="small muted">${esc(x.last_error || x.lastError || "")}</div></td><td>${x.status === "failed" ? `<button class="btn btn-sm" data-retry="${esc(x.id)}">Réessayer</button>` : ""}</td></tr>`))}` : ""}
    <h3 style="margin-top:24px">Journal d'audit</h3>${table(["Date", "Qui", "Action", "Objet", "Détails"], a.logs.map((l) => `<tr><td>${dateTime(l.created_at ?? l.createdAt)}</td><td class="small">${esc(l.actor_email || l.actorEmail || l.actor_user_id || "système")}</td><td>${esc(l.action)}</td><td class="small">${esc(l.entity || "")} ${esc(l.entity_id || l.entityId || "")}</td><td class="small" style="max-width:300px;overflow-wrap:anywhere">${esc(l.details || "")}</td></tr>`))}`;
  ws.onclick = (e) => { const b = e.target.closest("[data-retry]"); if (b) busy(b, async () => { await api(`/api/admin/logs/notifications/${b.dataset.retry}/retry`, { method: "POST", body: {} }); handlers.journal(ws); }); };
};
