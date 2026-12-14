// Écran cuisine (/restaurant) et espace livreur (/livreur) : pensés pour tablette et téléphone, mis à jour automatiquement.
import { $, $$, api, busy, can, emptyState, esc, fail, loc, modal, money, navigate, onLeave, route, state, t, timeOnly, toast, dateTime } from "./core.js";

export function requireStaff(perms) {
  if (!state.user) { navigate(`/compte?retour=${encodeURIComponent(location.pathname)}`, true); return false; }
  if (state.user.kind !== "staff" || !perms.some(can)) {
    $("#app").innerHTML = `<section class="section container">${emptyState("Accès réservé", "Votre compte n'a pas l'autorisation d'ouvrir cet espace.")}</section>`;
    return false;
  }
  return true;
}
const STATUS_FR = { received: "Reçue", payment_confirmed: "Payée", accepted: "Acceptée", preparing: "En préparation", ready: "Prête", driver_assigned: "Livreur assigné", picked_up: "Récupérée", en_route: "En route", delivered: "Livrée", completed: "Terminée", cancelled: "Annulée", rejected: "Refusée" };
export const statusFr = (s) => STATUS_FR[s] || s;

/* ------------------------------------------------------------------ Son d'alerte (activé par un geste de l'utilisateur, exigence des navigateurs) */
let audio = null;
function beep() {
  if (!audio) return;
  const now = audio.currentTime;
  for (const [i, f] of [[0, 880], [0.18, 1175], [0.36, 1568]]) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = f; o.type = "triangle";
    g.gain.setValueAtTime(0.0001, now + i); g.gain.exponentialRampToValueAtTime(0.4, now + i + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, now + i + 0.16);
    o.connect(g).connect(audio.destination); o.start(now + i); o.stop(now + i + 0.2);
  }
}

/* ------------------------------------------------------------------ Cuisine */
const COLS = [["scheduled", "Programmées"], ["new", "Nouvelles"], ["accepted", "Acceptées"], ["preparing", "En préparation"], ["ready", "Prêtes"]];
function ticketHtml(o, now) {
  const late = o.promisedAt && o.promisedAt < now && !["ready", "picked_up", "completed"].includes(o.status);
  const mins = o.promisedAt ? Math.round((o.promisedAt - now) / 60000) : null;
  const actions = {
    new: `<button class="btn btn-primary btn-sm" data-st="accepted" data-id="${o.id}">Accepter</button><button class="btn btn-danger btn-sm" data-reject="${o.id}">Refuser</button>`,
    accepted: `<button class="btn btn-primary btn-sm" data-st="preparing" data-id="${o.id}">Commencer</button>`,
    preparing: `<button class="btn btn-gold btn-sm" data-st="ready" data-id="${o.id}">Prête</button>`,
    ready: o.fulfillment === "pickup" ? `<button class="btn btn-gold btn-sm" data-st="picked_up" data-id="${o.id}">Remise au client${o.paymentMethod === "pay_at_pickup" && o.paymentStatus !== "paid" ? ` · encaisser ${money(o.totalCents)}` : ""}</button>` : `<span class="small muted">${o.status === "driver_assigned" ? "Livreur assigné" : "En attente d'un livreur"}</span>`,
    scheduled: `<span class="small">Lancement automatique à <b>${timeOnly(o.releaseAt)}</b></span>`,
  }[o.column] || "";
  return `<div class="ticket ${late ? "late" : ""}" data-ticket="${o.id}">
    <div class="row between"><span class="no">#${o.number}</span><span class="status ${o.fulfillment === "delivery" ? "gold" : "info"}">${o.fulfillment === "delivery" ? "Livraison" : "Ramassage"}</span></div>
    <div class="small">${esc(o.customerName)} · ${o.timing === "scheduled" ? `programmée ${esc(o.scheduledDate || "")} ${esc(o.scheduledTime || "")}` : "dès que possible"}</div>
    ${mins !== null ? `<div class="timer" style="color:${late ? "var(--danger)" : mins < 10 ? "var(--warn)" : "var(--ok)"}">${late ? `En retard de ${-mins} min` : `À servir dans ${mins} min`} (${timeOnly(o.promisedAt)})</div>` : ""}
    <ul>${o.items.map((i) => `<li><b>${i.quantity} ×</b> ${esc(i.name)}${i.options.length ? `<div class="small muted">${i.options.map(esc).join(" · ")}</div>` : ""}${i.instructions ? `<div class="small" style="color:var(--gold-2)">« ${esc(i.instructions)} »</div>` : ""}${i.allergens.length ? `<div class="allergy">⚠ ${i.allergens.map(esc).join(", ")}</div>` : ""}</li>`).join("")}</ul>
    ${o.notes ? `<div class="alert warn small">${esc(o.notes)}</div>` : ""}
    <div class="row">${actions}</div>
    ${["new", "accepted", "preparing"].includes(o.column) ? `<div class="row" style="margin-top:8px"><button class="btn btn-ghost btn-sm" data-delay="${o.id}">+ Retard</button><button class="btn btn-ghost btn-sm" data-print="${o.id}">Imprimer</button></div>` : ""}
  </div>`;
}
function printTicket(o) {
  const w = window.open("", "_blank", "width=380,height=600");
  if (!w) return toast("Autorisez les fenêtres pour imprimer.", "err");
  w.document.write(`<!doctype html><title>#${o.number}</title><style>body{font:14px monospace;padding:10px}h1{font-size:22px;margin:0}li{margin:6px 0}</style>
    <h1>#${o.number}</h1><p>${esc(o.fulfillment === "delivery" ? "LIVRAISON" : "RAMASSAGE")} · ${esc(o.customerName)}<br>Pour : ${esc(dateTime(o.promisedAt))}</p>
    <ul>${o.items.map((i) => `<li><b>${i.quantity} × ${esc(i.name)}</b>${i.options.length ? `<br>${i.options.map(esc).join("<br>")}` : ""}${i.instructions ? `<br>« ${esc(i.instructions)} »` : ""}${i.allergens.length ? `<br>ALLERGÈNES : ${i.allergens.map(esc).join(", ")}` : ""}</li>`).join("")}</ul>${o.notes ? `<p>NOTE : ${esc(o.notes)}</p>` : ""}`);
  w.document.close(); w.focus(); w.print();
}

route("/restaurant", async (app) => {
  if (!requireStaff(["kitchen.use", "orders.manage"])) return;
  let orders = [], known = null, serverOffset = 0;
  app.innerHTML = `<section class="workspace">
    <div class="row between no-print"><h1 style="margin:0">Cuisine</h1>
      <div class="row"><span id="k-clock" class="display"></span><span id="k-conn" class="status info">Connexion…</span>
      <button class="btn btn-sm" id="k-sound">🔔 Activer le son</button><button class="btn btn-sm" id="k-soldout">Ruptures</button><button class="btn btn-sm btn-ghost" id="k-full">Plein écran</button></div></div>
    <div class="board" id="board" style="margin-top:16px">${COLS.map(([id, label]) => `<div class="col" data-col="${id}"><h3>${label} <span class="badge-count" style="position:static" data-count="${id}">0</span></h3><div data-list="${id}"></div></div>`).join("")}</div></section>`;
  function draw() {
    const now = Date.now() + serverOffset;
    for (const [id] of COLS) {
      const list = orders.filter((o) => o.column === id);
      $(`[data-list="${id}"]`).innerHTML = list.map((o) => ticketHtml(o, now)).join("") || `<p class="small muted">—</p>`;
      $(`[data-count="${id}"]`).textContent = list.length;
    }
  }
  async function poll() {
    try {
      const r = await api("/api/kitchen/board");
      serverOffset = r.serverTime - Date.now();
      orders = r.orders.filter((o) => COLS.some(([c]) => c === o.column));
      const newIds = orders.filter((o) => o.column === "new").map((o) => o.id);
      if (known && newIds.some((id) => !known.has(id))) { beep(); toast("Nouvelle commande !"); }
      known = new Set(newIds);
      $("#k-conn").className = "status ok"; $("#k-conn").textContent = `À jour ${timeOnly(Date.now())}`;
      draw();
    } catch (e) {
      $("#k-conn").className = "status err"; $("#k-conn").textContent = e.status === 401 || e.status === 403 ? "Session expirée" : "Hors ligne — nouvel essai…";
    }
  }
  const timer = setInterval(() => { if (!document.hidden) poll(); }, 5000);
  const clock = setInterval(() => { $("#k-clock").textContent = timeOnly(Date.now()); draw(); }, 30000);
  onLeave(() => { clearInterval(timer); clearInterval(clock); });
  $("#k-clock").textContent = timeOnly(Date.now());
  $("#k-sound").onclick = (e) => { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); beep(); e.currentTarget.textContent = "🔔 Son activé"; };
  $("#k-full").onclick = () => document.documentElement.requestFullscreen?.().catch(() => {});
  $("#k-soldout").onclick = async () => {
    const menu = await api("/api/menu");
    const box = modal(`<h3>Produits en rupture</h3><p class="small muted">Un produit en rupture ne peut plus être commandé en ligne.</p>
      ${menu.products.map((p) => `<label class="check" style="padding:8px 0"><input type="checkbox" data-so="${esc(p.id)}" ${p.stockStatus === "sold_out" ? "checked" : ""}> <span>${esc(loc(p, "name"))}</span></label>`).join("") || "<p>—</p>"}`);
    box.addEventListener("change", (e) => { const c = e.target.closest("[data-so]"); if (c) api(`/api/kitchen/products/${c.dataset.so}/sold-out`, { method: "POST", body: { soldOut: c.checked } }).then(() => toast(c.checked ? "Marqué en rupture" : "De nouveau disponible")).catch((err) => { c.checked = !c.checked; fail(err); }); });
  };
  app.addEventListener("click", (e) => {
    const st = e.target.closest("[data-st]"), rej = e.target.closest("[data-reject]"), del = e.target.closest("[data-delay]"), pr = e.target.closest("[data-print]");
    const find = (id) => orders.find((o) => o.id === id);
    if (st) {
      const o = find(st.dataset.id);
      if (st.dataset.st === "picked_up" && o.paymentMethod === "pay_at_pickup" && o.paymentStatus !== "paid" && !confirm(`Confirmer l'encaissement de ${money(o.totalCents)} et la remise au client ?`)) return;
      busy(st, async () => { await api(`/api/kitchen/orders/${o.id}/status`, { method: "POST", body: { status: st.dataset.st, expectedUpdatedAt: o.updatedAt } }); await poll(); });
    }
    if (rej) {
      const reason = prompt("Motif du refus (envoyé au client) :");
      if (reason) busy(rej, async () => { await api(`/api/kitchen/orders/${rej.dataset.reject}/status`, { method: "POST", body: { status: "rejected", note: reason } }); await poll(); });
    }
    if (del) {
      const box = modal(`<h3>Signaler un retard</h3><p class="small muted">Le client est prévenu de la nouvelle heure.</p><div class="row">${[5, 10, 15, 20, 30].map((m) => `<button class="btn" data-m="${m}">+${m} min</button>`).join("")}</div>`);
      box.addEventListener("click", (ev) => { const b = ev.target.closest("[data-m]"); if (b) busy(b, async () => { await api(`/api/kitchen/orders/${del.dataset.delay}/delay`, { method: "POST", body: { minutes: Number(b.dataset.m) } }); box.close(); await poll(); }); });
    }
    if (pr) printTicket(find(pr.dataset.print));
  });
  await poll();
}, { area: "staff" });

/* ------------------------------------------------------------------ Livreur */
const NEXT = {
  assigned: [["accepted", "Accepter", "btn-primary"]], accepted: [["picked_up", "Commande récupérée", "btn-primary"]],
  picked_up: [["en_route", "En route", "btn-primary"]], en_route: [["arrived", "Arrivé", "btn-gold"], ["delivered", "Livrée", "btn-primary"]],
  arrived: [["delivered", "Livrée", "btn-primary"]], problem: [["accepted", "Problème réglé", "btn"]],
};
route("/livreur", async (app) => {
  if (!requireStaff(["delivery.drive"])) return;
  let data = null, watchId = null, lastPos = null, lastSent = 0;
  function startGps() {
    if (watchId !== null || !navigator.geolocation) return;
    watchId = navigator.geolocation.watchPosition((p) => {
      lastPos = { lat: p.coords.latitude, lng: p.coords.longitude };
      const active = data?.mine.some((d) => ["picked_up", "en_route", "arrived"].includes(d.status));
      if (active && Date.now() - lastSent > 20000) { lastSent = Date.now(); api("/api/driver/location", { method: "POST", body: lastPos }).catch(() => {}); }
    }, () => toast("Position indisponible. Vérifiez l'autorisation de localisation du téléphone.", "err"), { enableHighAccuracy: true, maximumAge: 15000 });
  }
  function stopGps() { if (watchId !== null) navigator.geolocation.clearWatch(watchId); watchId = null; lastPos = null; }
  async function load() {
    try { data = await api("/api/driver/deliveries"); } catch (e) { fail(e); return; }
    if (data.gpsConsent) startGps(); else stopGps();
    const dest = (d) => d.lat ? `${d.lat},${d.lng}` : encodeURIComponent(`${d.addressLine}, ${d.city} ${d.postalCode}`);
    const mapsLink = (d) => `https://www.google.com/maps/dir/?api=1&destination=${dest(d)}`;
    const appleLink = (d) => `https://maps.apple.com/?daddr=${dest(d)}&dirflg=d`;
    app.innerHTML = `<section class="workspace" style="max-width:760px;margin:auto">
      <div class="row between"><h1 style="margin:0">Mes livraisons</h1><button class="btn btn-sm" id="d-refresh">↻</button></div>
      <div class="card" style="margin:16px 0"><label class="check"><input type="checkbox" id="gps" ${data.gpsConsent ? "checked" : ""}>
        <span><b>Partager ma position pendant mes livraisons</b><br><span class="small muted">Le client voit votre dernière position (moins de 3 minutes) uniquement entre la récupération et la livraison. Désactivable à tout moment.</span></span></label></div>
      ${data.mine.length ? data.mine.map((d) => `<div class="card" style="margin-bottom:14px">
        <div class="row between"><span class="display gold-text" style="font-size:1.5rem">#${d.number}</span><span class="status ${d.status === "problem" ? "err" : d.status === "delivered" ? "ok" : "warn"}">${esc(d.status)}</span></div>
        <p style="margin:8px 0"><b>${esc(d.customerName)}</b><br>${esc(d.addressLine || "")}${d.apartment ? `, app. ${esc(d.apartment)}` : ""}<br>${esc(d.city || "")} ${esc(d.postalCode || "")}</p>
        ${d.instructions ? `<p class="alert info small">${esc(d.instructions)}</p>` : ""}
        <p class="small">Prévue à ${timeOnly(d.promisedAt)} · ${d.paymentMethod === "cash_on_delivery" ? `<b style="color:var(--warn)">À encaisser : ${money(d.totalCents)}</b>${d.paymentStatus === "paid" ? " ✓ encaissé" : ""}` : "Déjà payée"}</p>
        ${d.status !== "delivered" ? `<div class="row" style="margin:10px 0"><a class="btn btn-sm" href="tel:${esc(d.customerPhone)}">Appeler</a><a class="btn btn-sm" target="_blank" rel="noopener" href="${mapsLink(d)}">Google Maps</a><a class="btn btn-sm" target="_blank" rel="noopener" href="${appleLink(d)}">Apple Plans</a></div>
        <div class="row">${(NEXT[d.status] || []).map(([s, label, cls]) => `<button class="btn ${cls}" data-step="${s}" data-a="${d.id}" ${s === "picked_up" && !["ready", "driver_assigned"].includes(d.orderStatus) ? "disabled title='La cuisine n’a pas encore terminé'" : ""}>${label}</button>`).join("")}
          ${d.paymentMethod === "cash_on_delivery" && d.paymentStatus !== "paid" ? `<button class="btn btn-gold" data-cash="${d.id}">Argent reçu</button>` : ""}
          ${d.status !== "problem" ? `<button class="btn btn-danger btn-sm" data-problem="${d.id}">Problème</button>` : ""}</div>
        ${d.orderStatus && !["ready", "driver_assigned", "picked_up", "en_route", "delivered", "completed"].includes(d.orderStatus) ? `<p class="small muted">Cuisine : ${esc(statusFr(d.orderStatus))}</p>` : ""}` : ""}
      </div>`).join("") : emptyState("Aucune livraison assignée")}
      ${data.selfAssign ? `<h2 style="margin-top:30px">Livraisons disponibles</h2>${data.open.length ? data.open.map((o) => `<div class="card row between" style="margin-bottom:10px"><span><b>#${o.number}</b> · ${esc(o.city || "")} ${esc(o.postalCode || "")} · ${timeOnly(o.promisedAt)} · ${esc(statusFr(o.orderStatus))}</span><button class="btn btn-gold btn-sm" data-claim="${o.id}">Prendre</button></div>`).join("") : `<p class="muted">Aucune pour le moment.</p>`}` : ""}
    </section>`;
  }
  app.addEventListener("click", (e) => {
    const step = e.target.closest("[data-step]"), cash = e.target.closest("[data-cash]"), pb = e.target.closest("[data-problem]"), claim = e.target.closest("[data-claim]");
    if (e.target.closest("#d-refresh")) load();
    if (step) {
      if (step.dataset.step === "delivered" && !confirm("Confirmer que la commande a été remise au client ?")) return;
      busy(step, async () => { await api(`/api/driver/deliveries/${step.dataset.a}/status`, { method: "POST", body: { status: step.dataset.step, ...(data.gpsConsent && lastPos ? lastPos : {}) } }); await load(); });
    }
    if (cash && confirm("Confirmer que vous avez reçu le paiement en argent comptant ?")) busy(cash, async () => { await api(`/api/driver/deliveries/${cash.dataset.cash}/cash-collected`, { method: "POST", body: {} }); await load(); });
    if (pb) { const note = prompt("Décrivez le problème (adresse introuvable, client absent…) :"); if (note) busy(pb, async () => { await api(`/api/driver/deliveries/${pb.dataset.problem}/status`, { method: "POST", body: { status: "problem", note } }); await load(); }); }
    if (claim) busy(claim, async () => { await api(`/api/driver/deliveries/${claim.dataset.claim}/claim`, { method: "POST", body: {} }); toast("Livraison prise"); await load(); });
  });
  app.addEventListener("change", (e) => {
    if (e.target.id !== "gps") return;
    const on = e.target.checked;
    api("/api/driver/gps-consent", { method: "POST", body: { consent: on } }).then(load).catch((err) => { e.target.checked = !on; fail(err); });
  });
  const timer = setInterval(() => { if (!document.hidden) load(); }, 15000);
  onLeave(() => { clearInterval(timer); stopGps(); });
  await load();
}, { area: "staff" });
