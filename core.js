// Noyau : appels API, session, traductions, formatage, routeur et petits utilitaires d'interface.
import { DICT } from "./i18n.js";

export const state = { user: null, csrf: null, store: null, lang: "fr", menu: null };

/* ------------------------------------------------------------------ Langue */
const SUPPORTED = ["fr", "en", "ar"];
export function initLang() {
  const saved = localStorage.getItem("sc_lang");
  const nav = (navigator.language || "fr").slice(0, 2);
  setLang(SUPPORTED.includes(saved) ? saved : SUPPORTED.includes(nav) ? nav : "fr", false);
}
export function setLang(lang, persist = true) {
  state.lang = lang;
  if (persist) localStorage.setItem("sc_lang", lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
}
/** Traduction avec remplacement {variables}. Retombe sur le français si une clé manque. */
export function t(key, vars) {
  let s = DICT[state.lang]?.[key] ?? DICT.fr[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}
/** Champ multilingue d'une ligne D1 (name_fr / name_en / name_ar) avec repli sur le français. */
export function loc(row, field) {
  return (row && (row[`${field}_${state.lang}`] || row[`${field}_fr`])) || "";
}

/* ------------------------------------------------------------------ Formatage */
const LOCALE = () => (state.lang === "en" ? "en-CA" : state.lang === "ar" ? "ar-u-nu-latn" : "fr-CA");
export const TZ = "America/Montreal";
export function money(cents) {
  if (cents === null || cents === undefined) return "—";
  return new Intl.NumberFormat(LOCALE(), { style: "currency", currency: "CAD" }).format(cents / 100);
}
export function dateTime(ms, opts = { dateStyle: "medium", timeStyle: "short" }) {
  if (!ms) return "—";
  return new Intl.DateTimeFormat(LOCALE(), { timeZone: TZ, ...opts }).format(new Date(ms));
}
export const timeOnly = (ms) => dateTime(ms, { hour: "2-digit", minute: "2-digit" });
export function localDateLabel(isoDate, opts = { weekday: "long", day: "numeric", month: "long" }) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat(LOCALE(), { timeZone: "UTC", ...opts }).format(new Date(Date.UTC(y, m - 1, d, 12)));
}
export function todayLocal() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return p; // AAAA-MM-JJ
}
export function relMinutes(ms) {
  const m = Math.round((ms - Date.now()) / 60000);
  return m;
}

/** Échappement HTML : toute donnée dynamique passe par ici avant d'entrer dans le DOM. */
export function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function mediaUrl(key) { return key ? `/api/media/${key.split("/").map(encodeURIComponent).join("/")}` : null; }
export function uid() { return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`; }

/* ------------------------------------------------------------------ API */
export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}
export async function api(path, { method = "GET", body, raw, headers = {}, signal } = {}) {
  const h = { Accept: "application/json", ...headers };
  if (method !== "GET" && state.csrf) h["X-CSRF-Token"] = state.csrf;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(path, { method, headers: h, body: payload, credentials: "same-origin", signal });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new ApiError(0, "network", t("err.network"));
  }
  const type = res.headers.get("Content-Type") || "";
  const data = type.includes("application/json") ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const err = data?.error;
    const msg = typeof err === "object" ? err.message : t("err.generic");
    throw new ApiError(res.status, typeof err === "object" ? err.code : String(err ?? "error"), msg, err?.details);
  }
  return data ?? res;
}
export async function loadSession() {
  const r = await api("/api/auth/me");
  state.user = r.user;
  state.csrf = r.csrfToken;
  return r.user;
}
export function can(perm) { return !!state.user?.permissions?.includes(perm); }

/* ------------------------------------------------------------------ Retours visuels */
export function toast(message, kind = "ok", ms = 4200) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = `toast ${kind === "err" ? "err" : ""}`;
  el.textContent = message;
  box.append(el);
  setTimeout(() => el.remove(), ms);
}
/** Affiche l'erreur d'une action et renvoie false (pratique dans les gestionnaires). */
export function fail(e) {
  console.error(e);
  const extra = e?.details?.fieldErrors ? " " + Object.entries(e.details.fieldErrors).map(([k, v]) => `${k} : ${v}`).join(" · ") : "";
  toast((e?.message || t("err.generic")) + extra, "err", 7000);
  return false;
}
/** Exécute une action asynchrone en désactivant le bouton pendant l'opération. */
export async function busy(btn, fn) {
  if (btn) { btn.classList.add("loading"); btn.disabled = true; }
  try { return await fn(); } catch (e) { fail(e); return undefined; } finally { if (btn) { btn.classList.remove("loading"); btn.disabled = false; } }
}
/** Lit un formulaire en objet ; les champs data-type="int|money|bool|float" sont convertis. */
export function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    const type = el.dataset.type;
    let v;
    if (el.type === "checkbox") v = el.checked;
    else if (el.type === "radio") { if (!el.checked) continue; v = el.value; }
    else v = el.value.trim();
    if (type === "int") v = v === "" ? null : Math.round(Number(v));
    else if (type === "float") v = v === "" ? null : Number(String(v).replace(",", "."));
    else if (type === "money") v = v === "" ? null : Math.round(Number(String(v).replace(",", ".")) * 100);
    else if (type === "opt" && v === "") v = undefined;
    out[el.name] = v;
  }
  return out;
}
export function skeleton(n = 6, h = 260) {
  return `<div class="grid cols-3">${Array.from({ length: n }, () => `<div class="skeleton" style="height:${h}px"></div>`).join("")}</div>`;
}
export function emptyState(title, text = "", action = "") {
  return `<div class="empty"><div class="display">${esc(title)}</div>${text ? `<p>${esc(text)}</p>` : ""}${action}</div>`;
}
export function stars(n) {
  const r = Math.round(n || 0);
  return `<span aria-label="${r}/5" class="stars-on">${"★".repeat(r)}</span><span class="stars-off">${"★".repeat(5 - r)}</span>`;
}

/* ------------------------------------------------------------------ Routeur */
const routes = [];
let currentCleanup = null;
export function route(pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }).replace(/\*$/, "(.*)") + "/?$");
  routes.push({ re, keys, handler, opts });
}
export function navigate(path, replace = false) {
  if (replace) history.replaceState({}, "", path); else history.pushState({}, "", path);
  render();
}
/** Les gestionnaires de page peuvent enregistrer une fonction de nettoyage (minuteries, écouteurs). */
export function onLeave(fn) { const prev = currentCleanup; currentCleanup = () => { prev?.(); fn(); }; }
export let afterRender = () => {};
export function setAfterRender(fn) { afterRender = fn; }
export async function render() {
  currentCleanup?.();
  currentCleanup = null;
  const url = new URL(location.href);
  // Nouvel élément à chaque page : les écouteurs d'une page précédente ne peuvent pas se cumuler.
  const old = $("#app");
  const app = old.cloneNode(false);
  old.replaceWith(app);
  for (const r of routes) {
    const m = r.re.exec(url.pathname);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    document.body.dataset.area = r.opts.area || "public";
    app.classList.remove("page-enter");
    void app.offsetWidth;
    app.classList.add("page-enter");
    try {
      await r.handler(app, params, url.searchParams);
    } catch (e) {
      console.error(e);
      app.innerHTML = `<section class="section container">${emptyState(t("err.page"), e.message || "")}</section>`;
    }
    afterRender(r.opts);
    if (!url.hash) window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
    app.focus({ preventScroll: true });
    return;
  }
  app.innerHTML = `<section class="section container">${emptyState(t("err.404"), "", `<a class="btn btn-primary" href="/">${esc(t("nav.home"))}</a>`)}</section>`;
  afterRender({});
}
export function startRouter() {
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[href]");
    if (!a || a.target || a.hasAttribute("download") || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const href = a.getAttribute("href");
    if (!href.startsWith("/") || href.startsWith("/api/") || href.startsWith("//")) return;
    e.preventDefault();
    navigate(href);
  });
  window.addEventListener("popstate", render);
}

/* ------------------------------------------------------------------ Divers */
export function debounce(fn, ms = 350) {
  let h;
  return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); };
}
/** Cloudflare Turnstile : chargé seulement si la clé de site est publiée par le serveur. Renvoie une fonction qui donne le jeton. */
export async function mountTurnstile(container) {
  const key = state.store?.turnstileSiteKey;
  if (!key || state.user) return () => undefined;
  if (!window.turnstile) {
    await new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.onload = res; s.onerror = rej;
      document.head.append(s);
    }).catch(() => null);
  }
  if (!window.turnstile) return () => undefined;
  let token;
  window.turnstile.render(container, { sitekey: key, theme: "dark", callback: (tk) => { token = tk; } });
  return () => token;
}
export function downloadUrl(url) {
  const a = document.createElement("a");
  a.href = url; a.download = ""; document.body.append(a); a.click(); a.remove();
}
/** Fenêtre modale simple, fermée par Échap ou clic extérieur. Renvoie l'élément de contenu. */
export function modal(html, { wide = false } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "drawer-backdrop open";
  wrap.style.cssText = "display:grid;place-items:center;padding:16px;z-index:150";
  wrap.innerHTML = `<div class="card gold-border" role="dialog" aria-modal="true" style="width:min(${wide ? 920 : 560}px,100%);max-height:90vh;overflow:auto">
    <button class="icon-btn" data-close style="float:inline-end" aria-label="${esc(t("common.close"))}">✕</button>${html}</div>`;
  const close = () => { wrap.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", onKey);
  document.body.append(wrap);
  const box = wrap.firstElementChild;
  box.close = close;
  box.querySelector("input:not([type=file]),select,textarea")?.focus({ preventScroll: true });
  return box;
}
export function confirmBox(message) { return window.confirm(message); }
