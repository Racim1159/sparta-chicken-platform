// Panier : conservé dans le navigateur, synchronisé avec le compte du client lorsqu'il est connecté.
// Les prix affichés ici sont indicatifs ; le serveur recalcule toujours le total réel (/api/quote).
import { $, api, esc, loc, money, state, t, debounce, navigate } from "./core.js";

const KEY = "sc_cart_v1";
let lines = load();
const listeners = new Set();

function load() {
  try { const v = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
}
function persist() {
  localStorage.setItem(KEY, JSON.stringify(lines));
  listeners.forEach((fn) => fn(lines));
  if (state.user?.kind === "customer") pushServer();
}
const pushServer = debounce(() => {
  api("/api/me/cart", { method: "PUT", body: { items: toApiItems() } }).catch(() => { /* le panier local reste la référence */ });
}, 800);

export function onCartChange(fn) { listeners.add(fn); }
export const cartLines = () => lines;
export const cartCount = () => lines.reduce((s, l) => s + l.quantity, 0);
export const cartSubtotal = () => lines.reduce((s, l) => s + l.snapshot.unitCents * l.quantity, 0);
export const cartCalories = () => lines.every((l) => l.snapshot.calories !== null) ? lines.reduce((s, l) => s + (l.snapshot.calories || 0) * l.quantity, 0) : null;
export function toApiItems() {
  return lines.map((l) => ({ productId: l.productId, quantity: l.quantity, optionValueIds: l.optionValueIds, ...(l.instructions ? { instructions: l.instructions } : {}) }));
}
function keyOf(l) { return `${l.productId}|${[...l.optionValueIds].sort().join(",")}|${l.instructions || ""}`; }

export function addLine(line) {
  const k = keyOf(line);
  const existing = lines.find((l) => keyOf(l) === k);
  if (existing) existing.quantity = Math.min(99, existing.quantity + line.quantity);
  else lines.push({ ...line, id: crypto.randomUUID?.() || String(Date.now()) });
  persist();
  bumpBadge();
}
export function setQty(id, q) {
  const l = lines.find((x) => x.id === id);
  if (!l) return;
  if (q <= 0) lines = lines.filter((x) => x.id !== id); else l.quantity = Math.min(99, q);
  persist();
}
export function clearCart() { lines = []; persist(); }

/** Reconstitue l'affichage d'articles venant du serveur (panier sauvegardé, « recommander »). */
export async function hydrateItems(items) {
  const out = [];
  for (const it of items) {
    try {
      const d = await api(`/api/products/${encodeURIComponent(it.productId)}`);
      const vals = d.options.flatMap((o) => o.values.map((v) => ({ ...v, optionName: loc(o, "name") })));
      const chosen = vals.filter((v) => it.optionValueIds.includes(v.id));
      if (chosen.length !== it.optionValueIds.length) continue; // option retirée du menu : ligne ignorée
      const unit = d.product.priceCents + chosen.reduce((s, v) => s + v.priceDeltaCents, 0);
      // Même règle que le serveur : une valeur manquante rend le total de calories inconnu (jamais inventé).
      const kcal = d.product.calories === null || chosen.some((v) => v.calories === null) ? null
        : d.product.calories + chosen.reduce((s, v) => s + (v.calories || 0), 0);
      out.push({ productId: d.product.id, quantity: it.quantity, optionValueIds: it.optionValueIds, instructions: it.instructions,
        snapshot: { name: loc(d.product, "name"), unitCents: unit, calories: kcal, options: chosen.map((v) => loc(v, "name")), imageKey: d.product.imageKey } });
    } catch { /* produit indisponible : ignoré */ }
  }
  return out;
}
export async function addItems(items) {
  const hydrated = await hydrateItems(items);
  for (const l of hydrated) addLine(l);
  return hydrated.length;
}
/** À la connexion : fusionne le panier local avec celui enregistré dans le compte. */
export async function syncAfterLogin() {
  if (state.user?.kind !== "customer") return;
  try {
    const server = await api("/api/me/cart");
    if (!lines.length && server.items.length) { lines = await hydrateItems(server.items); localStorage.setItem(KEY, JSON.stringify(lines)); listeners.forEach((fn) => fn(lines)); }
    else if (lines.length) pushServer();
  } catch { /* sans effet sur le panier local */ }
}

function bumpBadge() {
  const b = $("#cart-count");
  if (!b) return;
  b.classList.remove("bump"); void b.offsetWidth; b.classList.add("bump");
}

/* ------------------------------------------------------------------ Tiroir */
export function openCart() {
  renderDrawer();
  $("#cart-drawer").classList.add("open");
  $("#cart-drawer").setAttribute("aria-hidden", "false");
  $("#drawer-backdrop").classList.add("open");
  setTimeout(() => $("#cart-drawer [data-close-cart]")?.focus(), 50);
}
export function closeCart() {
  $("#cart-drawer").classList.remove("open");
  $("#cart-drawer").setAttribute("aria-hidden", "true");
  $("#drawer-backdrop").classList.remove("open");
}
export function renderDrawer() {
  const d = $("#cart-drawer");
  const kcal = cartCalories();
  d.innerHTML = `
    <header><h2 style="margin:0;font-size:1.3rem">${esc(t("cart.title"))}</h2><button class="icon-btn" data-close-cart aria-label="${esc(t("common.close"))}">✕</button></header>
    <div class="content">${lines.length ? lines.map((l) => `
      <div class="cart-line">
        <div><b>${esc(l.snapshot.name)}</b>${l.snapshot.options.length ? `<div class="opts">${l.snapshot.options.map(esc).join(" · ")}</div>` : ""}${l.instructions ? `<div class="opts">« ${esc(l.instructions)} »</div>` : ""}</div>
        <div class="price" style="font-size:1rem">${money(l.snapshot.unitCents * l.quantity)}</div>
        <div class="qty"><button data-dec="${l.id}" aria-label="−">−</button><span>${l.quantity}</span><button data-inc="${l.id}" aria-label="+">+</button></div>
        <button class="btn btn-ghost btn-sm" data-del="${l.id}">${esc(t("cart.remove"))}</button>
      </div>`).join("") : `<div class="empty"><p>${esc(t("cart.empty"))}</p><a class="btn btn-gold" href="/menu" data-close-cart>${esc(t("nav.menu"))}</a></div>`}
    </div>
    ${lines.length ? `<footer>
      <div class="totals"><div class="row"><span>${esc(t("cart.subtotalEst"))}</span><b class="price">${money(cartSubtotal())}</b></div>
      ${kcal !== null ? `<div class="row small muted"><span>${esc(t("cart.calories", { n: kcal }))}</span></div>` : ""}
      <p class="small muted" style="margin:4px 0 10px">${esc(t("cart.finalNote"))}</p></div>
      <button class="btn btn-primary btn-block" data-checkout>${esc(t("cart.checkout"))}</button>
    </footer>` : ""}`;
}
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-close-cart],[data-inc],[data-dec],[data-del],[data-checkout],#drawer-backdrop");
  if (!el) return;
  if (el.id === "drawer-backdrop" || el.hasAttribute("data-close-cart")) { closeCart(); return; }
  if (el.dataset.inc) { const l = lines.find((x) => x.id === el.dataset.inc); setQty(el.dataset.inc, l.quantity + 1); renderDrawer(); }
  if (el.dataset.dec) { const l = lines.find((x) => x.id === el.dataset.dec); setQty(el.dataset.dec, l.quantity - 1); renderDrawer(); }
  if (el.dataset.del) { setQty(el.dataset.del, 0); renderDrawer(); }
  if (el.hasAttribute("data-checkout")) { closeCart(); navigate("/commander"); }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#cart-drawer")?.classList.contains("open")) closeCart(); });
