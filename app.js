// Démarrage : session, informations du restaurant, en-tête, pied de page, assistant et routeur.
import { $, api, busy, can, esc, initLang, loadSession, mediaUrl, navigate, render, setAfterRender, setLang, startRouter, state, t, toast } from "./core.js";
import { cartCount, onCartChange, openCart } from "./cart.js";
import { startFx, enhance } from "./fx.js";
import "./site.js";
import "./admin.js";
import "./ops.js";

const CART_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 7h12l-1 13H7L6 7Z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg>`;
const USER_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>`;
const BURGER = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`;

function header(area) {
  const s = state.store;
  const logo = s?.branding?.logoKey ? mediaUrl(s.branding.logoKey) : "/assets/logo.svg";
  const staff = state.user?.kind === "staff";
  const links = area === "public"
    ? [["/", "nav.home"], ["/menu", "nav.menu"], ["/reservation", "nav.reserve"], ["/evenements", "nav.events"], ...(s?.loyaltyEnabled ? [["/fidelite", "nav.rewards"]] : []), ["/avis", "nav.reviews"], ["/contact", "nav.contact"]]
    : [...(can("dashboard.read") ? [["/admin", "nav.admin"]] : []), ...(can("kitchen.use") || can("orders.manage") ? [["/restaurant", "nav.kitchen"]] : []), ...(can("delivery.drive") ? [["/livreur", "nav.driver"]] : []), ["/", "nav.home"]];
  $("#header").innerHTML = `<div class="container">
    <a class="brand" href="${area === "public" ? "/" : "/admin"}" aria-label="${esc(s?.identity?.name || "Sparta Chicken")}"><img src="${logo}" alt="" width="40" height="44"><span class="word">Sparta<small>Chicken</small></span></a>
    <nav class="nav" id="nav">${links.map(([h, k]) => `<a href="${h}" class="${location.pathname === h ? "active" : ""}">${esc(t(k))}</a>`).join("")}</nav>
    <div class="header-actions">
      ${area === "public" ? `<select class="lang-select" id="lang" aria-label="Langue">${["fr", "en", "ar"].map((l) => `<option value="${l}" ${state.lang === l ? "selected" : ""}>${l === "ar" ? "ع" : l.toUpperCase()}</option>`).join("")}</select>` : ""}
      ${staff && area === "public" ? `<a class="btn btn-sm btn-gold" href="/admin">${esc(t("nav.admin"))}</a>` : ""}
      <a class="icon-btn" href="${state.user ? (staff ? "/admin" : "/compte/commandes") : "/compte"}" aria-label="${esc(state.user ? t("nav.account") : t("nav.login"))}">${USER_ICON}</a>
      ${area === "public" ? `<button class="icon-btn" id="cart-btn" aria-label="${esc(t("nav.cart"))}">${CART_ICON}<span class="badge-count" id="cart-count" ${cartCount() ? "" : "hidden"}>${cartCount()}</span></button>` : `<button class="btn btn-ghost btn-sm" data-logout>${esc(t("acc.logout"))}</button>`}
      <button class="icon-btn menu-toggle" id="menu-toggle" aria-label="${esc(t("nav.openMenu"))}" aria-expanded="false" aria-controls="nav">${BURGER}</button>
    </div></div>`;
  $("#cart-btn")?.addEventListener("click", openCart);
  $("#lang")?.addEventListener("change", async (e) => {
    setLang(e.target.value);
    if (state.user?.kind === "customer") api("/api/account/profile", { method: "PATCH", body: { locale: e.target.value } }).catch(() => {});
    render();
  });
  $("#menu-toggle").addEventListener("click", (e) => {
    const nav = $("#nav"); const open = !nav.classList.contains("open");
    nav.classList.toggle("open", open); e.currentTarget.setAttribute("aria-expanded", String(open));
  });
}

function footer(area) {
  if (area !== "public") { $("#footer").innerHTML = ""; return; }
  const s = state.store;
  const year = new Date().getFullYear();
  const social = Object.entries(s.identity?.social || {}).filter(([, u]) => u);
  $("#footer").innerHTML = `<div class="foot-mega" aria-hidden="true">Sparta <span>Chicken</span></div><div class="container grid cols-4">
    <div><img src="/assets/logo.svg" alt="" width="60" style="margin-bottom:10px"><p class="muted small">${esc(t("ft.tagline"))}</p>
      <p class="small">${esc(s.address.line)}<br>${esc(s.address.city)}, ${esc(s.address.province)}</p>${s.identity?.phone ? `<a href="tel:${esc(s.identity.phone)}">${esc(s.identity.phone)}</a>` : ""}</div>
    <div><h3 class="small eyebrow">Sparta</h3><a href="/menu">${esc(t("nav.menu"))}</a><a href="/commander?planifier=1">${esc(t("hero.schedule"))}</a><a href="/reservation">${esc(t("nav.reserve"))}</a><a href="/evenements">${esc(t("nav.events"))}</a><a href="/fidelite">${esc(t("nav.rewards"))}</a><a href="/avis">${esc(t("nav.reviews"))}</a></div>
    <div><h3 class="small eyebrow">${esc(t("ft.legal"))}</h3>${[["about", "ft.about"], ["faq", "ft.faq"], ["delivery-info", "ft.delivery"], ["allergens", "ft.allergens"], ["halal", "ft.halal"], ["privacy", "ft.privacy"], ["terms", "ft.terms"], ["refunds", "ft.refunds"]].map(([sl, k]) => `<a href="/page/${sl}">${esc(t(k))}</a>`).join("")}</div>
    <div><h3 class="small eyebrow">${esc(t("nav.contact"))}</h3><a href="/contact">${esc(t("nav.contact"))}</a><a href="/etat">${esc(t("ft.status"))}</a>${social.map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>`).join("")}</div>
  </div><div class="container small muted" style="margin-top:30px">© ${year} ${esc(s.identity?.name || "Sparta Chicken")}. ${esc(t("ft.rights"))}</div>`;
}

/* ------------------------------------------------------------------ Assistant (réponses tirées des vraies données du restaurant) */
function assistant(area) {
  document.querySelector(".assistant-fab")?.remove();
  document.querySelector(".assistant-panel")?.remove();
  if (area !== "public" || !state.store?.assistantEnabled) return;
  const fab = document.createElement("button");
  fab.className = "assistant-fab"; fab.setAttribute("aria-label", t("ai.title"));
  fab.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 5h16v11H8l-4 4Z"/></svg>`;
  const panel = document.createElement("div");
  panel.className = "assistant-panel card gold-border";
  panel.innerHTML = `<header style="padding:14px 16px;border-bottom:1px solid var(--line-soft)" class="row between"><b>${esc(t("ai.title"))}</b><button class="icon-btn" data-x aria-label="${esc(t("common.close"))}">✕</button></header>
    <div class="msgs" aria-live="polite"><div class="bubble bot">${esc(t("ai.hello"))}</div></div>
    <form class="row" style="padding:12px;border-top:1px solid var(--line-soft)"><input name="q" placeholder="${esc(t("ai.ph"))}" maxlength="500" style="flex:1" required><button class="btn btn-primary btn-sm">${esc(t("ai.send"))}</button></form>`;
  document.body.append(fab, panel);
  const msgs = panel.querySelector(".msgs");
  const add = (cls, text) => { const b = document.createElement("div"); b.className = `bubble ${cls}`; b.textContent = text; msgs.append(b); msgs.scrollTop = msgs.scrollHeight; return b; };
  fab.onclick = () => panel.classList.toggle("open");
  panel.querySelector("[data-x]").onclick = () => panel.classList.remove("open");
  panel.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim(); if (!q) return;
    add("me", q); e.target.q.value = "";
    busy(e.submitter, async () => {
      const r = await api("/api/assistant/ask", { method: "POST", body: { question: q } });
      add("bot", r.answer);
      if (r.handoff) {
        const b = document.createElement("button"); b.className = "btn btn-sm btn-gold"; b.textContent = t("ai.handoff"); msgs.append(b);
        b.onclick = () => {
          const name = prompt(t("co.name")); const email = name && prompt(t("co.email"));
          if (!email) return;
          busy(b, async () => { const res = await api("/api/assistant/handoff", { method: "POST", body: { question: q, name, email } }); add("bot", res.message); b.remove(); });
        };
      }
    });
  });
}

let lastArea = null;
setAfterRender((opts) => {
  const area = opts.area || "public";
  header(area);
  if (area !== lastArea) { footer(area); assistant(area); lastArea = area; }
  enhance();
  $("#nav")?.classList.remove("open");
});
document.addEventListener("click", (e) => {
  const lo = e.target.closest("[data-logout]");
  if (!lo) return;
  busy(lo, async () => { await api("/api/auth/logout", { method: "POST", body: {} }); state.user = null; state.csrf = null; toast("✓"); navigate("/"); });
});
window.addEventListener("sc:session", () => { lastArea = null; });
onCartChange(() => { const b = $("#cart-count"); if (b) { b.textContent = cartCount(); b.hidden = !cartCount(); } });

async function boot() {
  initLang();
  try {
    [state.store] = await Promise.all([api("/api/store"), loadSession().catch(() => null)]);
    if (state.user?.locale && !localStorage.getItem("sc_lang")) setLang(state.user.locale, false);
  } catch (e) {
    $("#app").innerHTML = `<section class="section container"><div class="empty"><div class="display">Sparta Chicken</div><p>${esc(e.message)}</p><button class="btn btn-primary" id="reload">↻</button></div></section>`;
    $("#reload").addEventListener("click", () => location.reload());
    $("#loader").classList.add("done");
    return;
  }
  startRouter();
  await render();
  $("#loader").classList.add("done");
  startFx();
}
boot();
