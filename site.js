// Pages publiques : accueil, menu, produit, commande, suivi, réservations, groupes, fidélité, compte, avis, contact, pages d'information.
import {
  $, $$, api, busy, can, emptyState, esc, fail, formData, loc, localDateLabel, mediaUrl, money, dateTime, timeOnly, modal,
  mountTurnstile, navigate, onLeave, route, skeleton, stars, state, t, toast, todayLocal, uid, debounce, loadSession,
} from "./core.js";
import { addItems, addLine, cartLines, clearCart, openCart, syncAfterLogin, toApiItems, cartCount } from "./cart.js";
import { enhance } from "./fx.js";
import { DRUMSTICK, MEANDER, STEAM, TILE_ICONS, illustrationFor, ring } from "./illus.js";

/* ------------------------------------------------------------------ Données partagées */
export async function getMenu(force = false) {
  if (!state.menu || force) state.menu = await api("/api/menu");
  return state.menu;
}
const allergenName = (id) => { const a = state.menu?.allergenList?.find((x) => x.id === id); return a ? loc(a, "name") : id; };
const ICON = {
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
  halal: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>`,
  heart: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21s-7-4.4-9.3-9A5.4 5.4 0 0 1 12 6a5.4 5.4 0 0 1 9.3 6c-2.3 4.6-9.3 9-9.3 9Z"/></svg>`,
};
const halalBadge = () => `<span class="halal">${ICON.halal}Halal</span>`;
const isSoldOut = (p) => p.stockStatus === "sold_out" || p.stockStatus === "out_of_stock";

/** Sans photo : illustration dessinée choisie selon la catégorie, sur une couleur propre au plat. */
const toneOf = (id = "") => [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7) % 6;
function noPhoto(p) {
  const cat = state.menu?.categories?.find((c) => c.id === p.categoryId);
  const hint = `${cat ? `${cat.slug} ${cat.name_fr} ${cat.name_en}` : ""} ${p.name_fr || ""} ${p.name_en || ""}`;
  return `<div class="no-photo">${illustrationFor(hint)}<span class="initial" aria-hidden="true">${esc((loc(p, "name") || "S").trim().charAt(0))}</span></div>`;
}
function productCard(p, best = false) {
  const img = mediaUrl(p.imageKey);
  const tags = [
    p.isSignature ? `<span class="tag">${esc(t("menu.signature"))}</span>` : "",
    p.isNew ? `<span class="tag red">${esc(t("menu.new"))}</span>` : "",
    best ? `<span class="tag">${esc(t("menu.bestSeller"))}</span>` : "",
    p.isFamily ? `<span class="tag">${esc(t("menu.family"))}</span>` : "",
    isSoldOut(p) ? `<span class="tag red">${esc(t("menu.soldOut"))}</span>` : "",
  ].join("");
  return `<article class="card glow product-card reveal" data-product="${esc(p.slug)}" tabindex="0" aria-label="${esc(loc(p, "name"))}">
    <div class="media ${img ? "" : `tone-${toneOf(p.id)}`}">${img ? `<img src="${img}" alt="${esc(loc(p, "name"))}" loading="lazy" decoding="async">` : noPhoto(p)}<div class="tags">${tags}</div></div>
    <div class="body">
      <div class="row between"><h3>${esc(loc(p, "name"))}</h3>${p.isHalal ? halalBadge() : ""}</div>
      <p class="desc">${esc(loc(p, "description"))}</p>
      <div class="foot">
        <div><div class="price">${p.hasOptions ? `<small class="muted" style="font-size:.75rem">${esc(t("menu.from"))} </small>` : ""}${money(p.priceCents)}</div>
        ${p.calories !== null && p.calories !== undefined ? `<div class="kcal">${p.calories} kcal${p.nutritionEstimate ? " *" : ""}</div>` : ""}</div>
        ${isSoldOut(p) ? "" : `<button class="add-btn" data-quick-add="${esc(p.id)}" aria-label="${esc(p.hasOptions ? t("menu.customize") : t("menu.add"))} ${esc(loc(p, "name"))}">${ICON.plus}</button>`}
      </div>
    </div></article>`;
}
function bindProductCards(root) {
  root.addEventListener("click", (e) => {
    const add = e.target.closest("[data-quick-add]");
    if (add) { e.stopPropagation(); quickAdd(add.dataset.quickAdd); return; }
    const card = e.target.closest("[data-product]");
    if (card) navigate(`/produit/${card.dataset.product}`);
  });
  root.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("[data-product]")) navigate(`/produit/${e.target.dataset.product}`); });
}
function quickAdd(id) {
  const p = state.menu.products.find((x) => x.id === id);
  if (!p) return;
  if (p.hasOptions) { navigate(`/produit/${p.slug}`); return; }
  addLine({ productId: p.id, quantity: 1, optionValueIds: [], snapshot: { name: loc(p, "name"), unitCents: p.priceCents, calories: p.calories ?? null, options: [], imageKey: p.imageKey } });
  toast(`${loc(p, "name")} — ${t("product.added")}`);
}

/* ------------------------------------------------------------------ Accueil */
route("/", async (app) => {
  const s = state.store;
  const b = s.branding || {};
  const openTxt = !s.hoursConfigured ? t("status.hoursSoon") : s.open?.restaurant || s.open?.pickup || s.open?.delivery ? t("status.open") : t("status.closed");
  const openCls = !s.hoursConfigured ? "info" : s.open?.restaurant || s.open?.pickup || s.open?.delivery ? "ok" : "err";
  const hasMedia = !!(b.heroVideoKey || b.heroPosterKey);

  // Bandeaux défilants : uniquement des informations réelles et activées.
  const words = [t("mq.halal"), t("mq.crispy"), t("mq.fresh"), ...(s.delivery.enabled ? [t("mq.delivery")] : []), t("mq.pickup"),
    ...(s.ordering.scheduledEnabled ? [t("mq.schedule")] : []), t("mq.city")];
  const marquee = (cls, list) => `<div class="marquee ${cls}" aria-hidden="true"><div class="track">${[...list, ...list, ...list, ...list].map((w) => `<span>${esc(w)}</span>`).join("")}</div></div>`;

  // Tuiles d'options : seulement ce que le restaurant a réellement activé.
  const tile = (href, ico, title, text, cls = "") => `<a class="tile reveal ${cls}" href="${href}"><span class="ico">${TILE_ICONS[ico]}</span><h3>${esc(title)}</h3><p>${esc(text)}</p><span class="go">${esc(t("tile.go"))} ${TILE_ICONS.arrow}</span></a>`;
  const tiles = [
    tile("/menu", "order", t("tile.order"), t("tile.orderT"), "feature"),
    s.delivery.enabled ? tile("/commander", "delivery", t("tile.delivery"), t("tile.deliveryT", { fee: money(s.delivery.feeCents) }), "c-red") : "",
    tile("/commander", "pickup", t("tile.pickup"), t("tile.pickupT")),
    s.ordering.scheduledEnabled ? tile("/commander?planifier=1", "schedule", t("tile.schedule"), t("tile.scheduleT"), "c-ink") : "",
    s.reservations.enabled ? tile("/reservation", "table", t("tile.table"), t("tile.tableT"), "c-red") : "",
    tile("/evenements", "group", t("tile.group"), t("tile.groupT")),
    s.loyaltyEnabled ? tile("/fidelite", "rewards", t("tile.rewards"), t("tile.rewardsT"), "c-ink") : "",
    tile("/compte/commandes", "track", t("tile.track"), t("tile.trackT"), "c-green"),
    tile("/menu", "nutrition", t("tile.nutrition"), t("tile.nutritionT")),
    tile("/commander", "card", t("tile.pay"), t("tile.payT"), "c-red"),
    tile("/avis", "reviews", t("tile.reviews"), t("tile.reviewsT"), "c-green"),
  ].join("");

  app.innerHTML = `
  <section class="hero ${hasMedia ? "has-media" : ""}">
    ${b.heroVideoKey ? `<video autoplay muted loop playsinline preload="metadata" ${b.heroPosterKey ? `poster="${mediaUrl(b.heroPosterKey)}"` : ""} aria-hidden="true"><source src="${mediaUrl(b.heroVideoKey)}"></video>`
      : b.heroPosterKey ? `<img class="poster" src="${mediaUrl(b.heroPosterKey)}" alt="" fetchpriority="high">` : ""}
    <div class="container hero-grid">
      <div class="hero-content">
        <div class="eyebrow">${esc(t("hero.eyebrow"))}</div>
        <h1 class="mega" aria-label="Sparta Chicken"><span class="l1">Sparta</span><span class="l2">Chicken<span class="fill" aria-hidden="true">Chicken</span></span></h1>
        <p class="hero-tagline">${esc(t("hero.title"))}</p>
        <p class="lead">${esc(t("hero.lead"))}</p>
        <div class="hero-actions">
          <a class="btn btn-primary btn-xl" href="/menu">${esc(t("hero.order"))} ${TILE_ICONS.arrow}</a>
          ${s.ordering.scheduledEnabled ? `<a class="btn btn-gold btn-xl" href="/commander?planifier=1">${esc(t("hero.schedule"))}</a>` : ""}
          ${s.reservations.enabled ? `<a class="btn btn-xl" href="/reservation">${esc(t("hero.reserve"))}</a>` : ""}
        </div>
        <div class="hero-meta"><span class="status ${openCls}">${esc(openTxt)}</span>${halalBadge()}
          ${s.delivery.enabled ? `<span class="pill">${TILE_ICONS.delivery}${esc(t("co.delivery"))} · ${money(s.delivery.feeCents)}</span>` : ""}</div>
      </div>
      ${hasMedia ? "" : `<div class="hero-art" aria-hidden="true">${ring(`Sparta Chicken ✦ ${t("mq.city")} ✦ ${t("mq.halal")} ✦ ${t("mq.crispy")} ✦ `)}<div class="glow"></div><div class="disc"></div>
        ${b.logoKey ? `<img class="hero-logo-img" src="${mediaUrl(b.logoKey)}" alt="">` : `<div class="illus">${STEAM}${DRUMSTICK}</div>`}
        <div class="sticker halal-s">${esc(t("home.halal"))}</div>
        <div class="sticker fresh-s"><span>${esc(t("home.stickerTop"))}<small>${esc(t("home.stickerSub"))}</small></span></div></div>`}
    </div>
  </section>
  ${MEANDER}<div class="marquees">${marquee("", words)}${marquee("alt", [...words].reverse())}</div>
  <section class="section container">
    <div class="section-head reveal"><div><div class="eyebrow">${esc(t("nav.menu"))}</div><h2><span class="script">${esc(t("home.sigKicker"))}</span>${esc(t("home.signature"))}</h2></div>
      <a class="btn" href="/menu">${esc(t("home.seeMenu"))} ${TILE_ICONS.arrow}</a></div>
    <div id="signature">${skeleton(3)}</div>
  </section>
  <section class="section container" id="best-wrap" hidden><div class="section-head reveal"><h2>${esc(t("home.bestSellers"))}</h2></div><div id="best"></div></section>
  <section class="section container">
    <div class="section-head reveal"><h2><span class="script">${esc(t("home.howKicker"))}</span>${esc(t("home.how"))}</h2></div>
    <div class="steps">
      ${[["1", "home.how1", "home.how1t"], ["2", "home.how2", "home.how2t"], ["3", "home.how3", "home.how3t"]].map(([n, a, b2]) => `
        <div class="card step reveal"><div class="big-num">${n}</div><h3>${esc(t(a))}</h3><p>${esc(t(b2))}</p></div>`).join("")}
    </div>
  </section>
  ${MEANDER}
  <section class="section container">
    <div class="section-head reveal"><h2><span class="script">${esc(t("home.optKicker"))}</span>${esc(t("home.optTitle"))}</h2></div>
    <div class="tiles">${tiles}</div>
  </section>
  <section class="section container"><div class="section-head reveal"><h2>${esc(t("home.reviews"))}</h2></div><div id="home-reviews"></div></section>
  <section class="container reveal">
    <div class="cta-band"><h2><span class="script">${esc(t("home.ctaKicker"))}</span>${esc(t("home.ctaTitle"))}</h2>
      <div class="actions"><a class="btn btn-gold btn-xl" href="/menu">${esc(t("hero.order"))} ${TILE_ICONS.arrow}</a>
        ${s.ordering.scheduledEnabled ? `<a class="btn btn-xl" href="/commander?planifier=1">${esc(t("hero.schedule"))}</a>` : ""}</div></div>
  </section>`;

  const [menu, reviews] = await Promise.all([getMenu().catch(() => null), api("/api/reviews").catch(() => null)]);
  const sig = $("#signature");
  if (!menu || !menu.products.length) sig.innerHTML = emptyState(t("home.menuEmpty"));
  else {
    const picks = menu.products.filter((p) => p.isSignature);
    const list = (picks.length ? picks : menu.products).slice(0, 6);
    sig.innerHTML = `<div class="grid cols-3">${list.map((p) => productCard(p)).join("")}</div>`;
    bindProductCards(sig);
    const best = menu.bestSellerIds.map((id) => menu.products.find((p) => p.id === id)).filter(Boolean).slice(0, 4);
    if (best.length) {
      $("#best-wrap").hidden = false;
      $("#best").innerHTML = `<div class="grid cols-4">${best.map((p) => productCard(p, true)).join("")}</div>`;
      bindProductCards($("#best"));
    }
  }
  $("#home-reviews").innerHTML = reviews?.reviews?.length
    ? `<p class="muted">${esc(t("rev.average", { avg: reviews.average, n: reviews.count }))}</p><div class="grid cols-3">${reviews.reviews.slice(0, 3).map(reviewCard).join("")}</div>`
    : `<div class="empty"><p>${esc(t("home.reviewsEmpty"))}</p></div>`;
  enhance(app);
});

function reviewCard(r) {
  return `<div class="card reveal"><div class="row between">${stars(r.rating)}<span class="small muted">${dateTime(r.createdAt, { dateStyle: "medium" })}</span></div>
    ${r.comment ? `<p>${esc(r.comment)}</p>` : ""}<div class="small"><b>${esc(r.authorName)}</b> ${r.verified ? `<span class="status ok">${esc(t("rev.verified"))}</span>` : ""}</div>
    ${r.reply ? `<div class="alert info" style="margin-top:12px"><b>${esc(t("rev.reply"))}</b><br>${esc(r.reply)}</div>` : ""}</div>`;
}

/* ------------------------------------------------------------------ Menu */
route("/menu", async (app, _p, qs) => {
  app.innerHTML = `<section class="section container" style="padding-top:36px"><div class="eyebrow">Sparta Chicken</div><h1>${esc(t("menu.title"))}</h1><div id="menu-body">${skeleton(6)}</div></section>`;
  const menu = await getMenu(true);
  const body = $("#menu-body");
  if (!menu.products.length) { body.innerHTML = emptyState(t("home.menuEmpty")); return; }
  const cats = menu.categories.filter((c) => menu.products.some((p) => p.categoryId === c.id));
  let active = qs.get("c") || "all", search = "", exclude = "";
  body.innerHTML = `
    <div class="form-grid" style="margin:10px 0 6px">
      <div class="field"><label for="m-search">${esc(t("menu.search"))}</label><input id="m-search" type="search" autocomplete="off"></div>
      <div class="field"><label for="m-allergen">${esc(t("menu.allergenFilter"))}</label><select id="m-allergen"><option value="">—</option>${menu.allergenList.map((a) => `<option value="${esc(a.id)}">${esc(loc(a, "name"))}</option>`).join("")}</select></div>
    </div>
    <nav class="chips" aria-label="Catégories"><button class="chip" data-cat="all">${esc(t("menu.all"))}</button>${cats.map((c) => `<button class="chip" data-cat="${esc(c.slug)}">${esc(loc(c, "name"))}</button>`).join("")}</nav>
    <div id="menu-list"></div><p class="small muted">* ${esc(t("product.estimate"))}</p>`;
  const list = $("#menu-list");
  bindProductCards(list);
  const draw = () => {
    $$(".chip", body).forEach((ch) => ch.classList.toggle("active", ch.dataset.cat === active));
    const q = search.toLowerCase();
    const match = (p) => (!q || `${loc(p, "name")} ${loc(p, "description")} ${p.name_fr}`.toLowerCase().includes(q))
      && (!exclude || !p.allergens.some((a) => a.id === exclude));
    const groups = (active === "all" ? cats : cats.filter((c) => c.slug === active)).map((c) => ({ c, items: menu.products.filter((p) => p.categoryId === c.id && match(p)) })).filter((g) => g.items.length);
    list.innerHTML = groups.length ? groups.map((g) => `<h2 style="margin-top:34px">${esc(loc(g.c, "name"))}</h2>${loc(g.c, "description") ? `<p class="muted">${esc(loc(g.c, "description"))}</p>` : ""}
      <div class="grid cols-3">${g.items.map((p) => productCard(p, menu.bestSellerIds.includes(p.id))).join("")}</div>`).join("") : emptyState(t("menu.noResult"));
    enhance(list);
  };
  body.addEventListener("click", (e) => { const ch = e.target.closest("[data-cat]"); if (ch) { active = ch.dataset.cat; history.replaceState({}, "", active === "all" ? "/menu" : `/menu?c=${active}`); draw(); } });
  $("#m-search").addEventListener("input", debounce((e) => { search = e.target.value.trim(); draw(); }, 200));
  $("#m-allergen").addEventListener("change", (e) => { exclude = e.target.value; draw(); });
  draw();
});

/* ------------------------------------------------------------------ Fiche produit avec prix et nutrition en direct */
route("/produit/:slug", async (app, { slug }) => {
  app.innerHTML = `<section class="section container">${skeleton(2, 380)}</section>`;
  await getMenu().catch(() => null);
  const d = await api(`/api/products/${encodeURIComponent(slug)}`);
  const p = d.product;
  let favs = [];
  if (state.user?.kind === "customer") favs = (await api("/api/me/favorites").catch(() => ({ favorites: [] }))).favorites;
  const sel = new Map(d.options.map((o) => [o.id, new Set(o.values.filter((v) => v.isDefault).slice(0, o.maxSelect).map((v) => v.id))]));
  let qty = 1;
  const img = mediaUrl(p.imageKey);
  app.innerHTML = `<section class="section container" style="padding-top:30px">
    <a href="/menu" class="small">← ${esc(t("nav.menu"))}</a>
    <div class="grid cols-2" style="margin-top:18px;align-items:start">
      <div class="card" style="padding:0;position:sticky;top:calc(var(--header-h) + 16px)">
        <div class="card product-card" style="cursor:default"><div class="media ${img ? "" : `tone-${toneOf(p.id)}`}" style="aspect-ratio:1;border-bottom:0">${img ? `<img src="${img}" alt="${esc(loc(p, "name"))}">` : noPhoto(p)}</div></div>
      </div>
      <div>
        <div class="row between"><h1 style="font-size:clamp(1.8rem,4vw,2.8rem);margin:0">${esc(loc(p, "name"))}</h1>
          ${state.user?.kind === "customer" ? `<button class="icon-btn" id="fav" aria-pressed="${favs.includes(p.id)}" aria-label="${esc(t(favs.includes(p.id) ? "product.unfav" : "product.fav"))}" style="${favs.includes(p.id) ? "color:var(--red-bright)" : ""}">${ICON.heart}</button>` : ""}</div>
        <div class="row" style="margin:10px 0">${p.isHalal ? halalBadge() : ""}${p.prepMinutes ? `<span class="small muted">${esc(t("product.prep", { n: p.prepMinutes }))}</span>` : ""}</div>
        <p class="muted">${esc(loc(p, "description"))}</p>
        <form id="pform">
          ${d.options.map((o) => {
            const single = o.maxSelect === 1;
            const rule = o.minSelect > 0 ? (o.minSelect === o.maxSelect ? t("product.chooseExactly", { n: o.minSelect }) : `${t("product.required")} · ${t("product.chooseUpTo", { n: o.maxSelect })}`) : t("product.chooseUpTo", { n: o.maxSelect });
            return `<fieldset class="opt-group"><legend>${esc(loc(o, "name"))} <span class="small muted">· ${esc(rule)}</span></legend>
              ${o.values.map((v) => `<label class="opt"><input type="${single ? "radio" : "checkbox"}" name="o_${esc(o.id)}" value="${esc(v.id)}" data-opt="${esc(o.id)}" ${sel.get(o.id).has(v.id) ? "checked" : ""}>
                <span class="grow">${esc(loc(v, "name"))}</span>${v.calories !== null ? `<span class="kcal">${v.calories > 0 ? "+" : ""}${v.calories} kcal</span>` : ""}
                ${v.priceDeltaCents ? `<b class="small">${v.priceDeltaCents > 0 ? "+" : ""}${money(v.priceDeltaCents)}</b>` : ""}</label>`).join("")}
            </fieldset>`;
          }).join("")}
          <div class="field"><label for="instr">${esc(t("product.instructions"))}</label><input id="instr" maxlength="300" placeholder="${esc(t("product.instructionsPh"))}"></div>
          <h3>${esc(t("product.nutrition"))}</h3><div id="nutri"></div>
          <h3 style="margin-top:20px">${esc(t("product.allergens"))}</h3><div id="allergens"></div>
          <div class="row buy-bar">
            <div class="qty"><button type="button" id="q-dec" aria-label="−">−</button><span id="q">1</span><button type="button" id="q-inc" aria-label="+">+</button></div>
            ${isSoldOut(p) ? `<button class="btn btn-block" disabled style="flex:1">${esc(t("menu.soldOut"))}</button>` : `<button class="btn btn-primary" id="add" style="flex:1"></button>`}
          </div>
        </form>
      </div>
    </div></section>`;

  const values = d.options.flatMap((o) => o.values.map((v) => ({ ...v, option: o })));
  const KEYS = [["calories", "n.calories", "kcal"], ["proteinG", "n.protein", "g"], ["carbsG", "n.carbs", "g"], ["fatG", "n.fat", "g"], ["fiberG", "n.fiber", "g"], ["sodiumMg", "n.sodium", "mg"]];
  function update() {
    const chosen = values.filter((v) => sel.get(v.option.id).has(v.id));
    const unit = p.priceCents + chosen.reduce((s, v) => s + v.priceDeltaCents, 0);
    const parts = [p, ...chosen];
    let complete = true;
    const tot = {};
    for (const [k] of KEYS) {
      tot[k] = 0;
      for (const part of parts) {
        if (part[k] === null || part[k] === undefined) { if (["calories", "proteinG", "carbsG", "fatG"].includes(k)) complete = false; tot[k] = tot[k] ?? null; }
        else tot[k] += part[k];
      }
    }
    $("#nutri").innerHTML = (p.calories === null || p.calories === undefined) && !chosen.some((v) => v.calories !== null)
      ? `<p class="muted small">${esc(t("product.nutritionMissing"))}</p>`
      : `<div class="nutri">${KEYS.map(([k, label, u], i) => `<div class="n ${i === 0 ? "main" : ""}"><b>${Math.round(tot[k] * qty * 10) / 10}</b><span>${esc(t(label))} (${u})</span></div>`).join("")}</div>
         ${!complete ? `<p class="estimate">${esc(t("product.nutritionMissing"))}</p>` : p.nutritionEstimate ? `<p class="estimate">${esc(t("product.estimate"))}</p>` : ""}`;
    const al = new Map();
    for (const a of p.allergens) al.set(a.id, a.level);
    for (const v of chosen) for (const a of v.allergens) if (al.get(a.id) !== "contains") al.set(a.id, a.level);
    const contains = [...al].filter(([, l]) => l === "contains").map(([id]) => allergenName(id));
    const may = [...al].filter(([, l]) => l === "may_contain").map(([id]) => allergenName(id));
    $("#allergens").innerHTML = !al.size ? `<p class="muted small">${esc(t("product.noAllergen"))}</p>`
      : `${contains.length ? `<p><b>${esc(t("product.contains"))} :</b> ${contains.map(esc).join(", ")}</p>` : ""}${may.length ? `<p class="muted"><b>${esc(t("product.mayContain"))} :</b> ${may.map(esc).join(", ")}</p>` : ""}`;
    $("#q").textContent = qty;
    const btn = $("#add");
    if (btn) btn.textContent = t("product.addToCart", { price: money(unit * qty) });
    return { chosen, unit, kcal: complete ? tot.calories : null };
  }
  $("#pform").addEventListener("change", (e) => {
    const inp = e.target.closest("[data-opt]");
    if (!inp) return;
    const o = d.options.find((x) => x.id === inp.dataset.opt);
    const set = sel.get(o.id);
    if (o.maxSelect === 1) { set.clear(); set.add(inp.value); }
    else if (inp.checked) {
      if (set.size >= o.maxSelect) { inp.checked = false; toast(t("product.chooseUpTo", { n: o.maxSelect }), "err"); return; }
      set.add(inp.value);
    } else set.delete(inp.value);
    update();
  });
  $("#q-inc").onclick = () => { qty = Math.min(qty + 1, p.maxQuantity || 99); update(); };
  $("#q-dec").onclick = () => { qty = Math.max(1, qty - 1); update(); };
  $("#pform").addEventListener("submit", (e) => {
    e.preventDefault();
    for (const o of d.options) if (sel.get(o.id).size < o.minSelect) { toast(`${loc(o, "name")} : ${t("product.chooseExactly", { n: o.minSelect })}`, "err"); return; }
    const { chosen, unit, kcal } = update();
    addLine({ productId: p.id, quantity: qty, optionValueIds: chosen.map((v) => v.id), instructions: $("#instr").value.trim() || undefined,
      snapshot: { name: loc(p, "name"), unitCents: unit, calories: kcal, options: chosen.map((v) => loc(v, "name")), imageKey: p.imageKey } });
    toast(`${loc(p, "name")} — ${t("product.added")}`);
    openCart();
  });
  $("#fav")?.addEventListener("click", async (e) => {
    const b = e.currentTarget; const on = b.getAttribute("aria-pressed") === "true";
    await busy(b, () => api(`/api/me/favorites/${p.id}`, { method: on ? "DELETE" : "PUT" }));
    b.setAttribute("aria-pressed", String(!on)); b.style.color = on ? "" : "var(--red-bright)";
  });
  update();
});

/* ------------------------------------------------------------------ Commande */
const TRACKED = "sc_tracked_v1";
function rememberOrder(token, number) {
  const list = JSON.parse(localStorage.getItem(TRACKED) || "[]").filter((x) => x.token !== token);
  list.unshift({ token, number, at: Date.now() });
  localStorage.setItem(TRACKED, JSON.stringify(list.slice(0, 20)));
}

route("/commander", async (app, _p, qs) => {
  const s = state.store;
  if (!cartLines().length) {
    app.innerHTML = `<section class="section container">${emptyState(t("cart.empty"), "", `<a class="btn btn-primary" href="/menu">${esc(t("nav.menu"))}</a>`)}</section>`;
    return;
  }
  const deliveryOk = s.delivery.enabled && s.delivery.addressCheckAvailable;
  const asapOk = s.ordering.asapEnabled;
  const st = {
    fulfillment: deliveryOk ? "delivery" : "pickup",
    timing: qs.get("planifier") || !asapOk ? "scheduled" : "asap",
    date: null, time: null, tip: 0, coupon: "", quote: null,
    key: sessionStorage.getItem("sc_checkout_key") || uid(),
  };
  sessionStorage.setItem("sc_checkout_key", st.key);
  let profile = null, addresses = [];
  if (state.user?.kind === "customer") {
    [profile, addresses] = await Promise.all([api("/api/account/profile").then((r) => r.profile).catch(() => null), api("/api/account/addresses").then((r) => r.addresses).catch(() => [])]);
  }
  const pm = s.payments;
  const methods = [pm.card && ["card", "co.card"], ["cash_on_delivery", "co.cash"], ["pay_at_pickup", "co.payPickup"]].filter(Boolean);
  app.innerHTML = `<section class="section container" style="padding-top:30px"><h1>${esc(t("co.title"))}</h1>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));align-items:start;gap:24px">
    <form id="co" class="stack" novalidate>
      <div class="card"><h3>${esc(t("co.how"))}</h3>
        <div class="segmented" id="seg-f"><button type="button" data-f="delivery" ${deliveryOk ? "" : "disabled"}>${esc(t("co.delivery"))}</button><button type="button" data-f="pickup">${esc(t("co.pickup"))}</button></div>
        ${deliveryOk ? "" : `<p class="alert warn" style="margin-top:12px">${esc(t("co.deliveryUnavailable"))}</p>`}
      </div>
      <div class="card"><h3>${esc(t("co.when"))}</h3>
        <div class="segmented" id="seg-t"><button type="button" data-t="asap" ${asapOk ? "" : "disabled"}>${esc(t("co.asap"))}</button><button type="button" data-t="scheduled" ${s.ordering.scheduledEnabled ? "" : "disabled"}>${esc(t("co.scheduled"))}</button></div>
        <div id="sched" style="margin-top:16px"></div>
      </div>
      <div class="card" id="addr-card"><h3>${esc(t("co.address"))}</h3>
        ${addresses.length ? `<div class="field"><select id="saved-addr"><option value="">—</option>${addresses.map((a, i) => `<option value="${i}">${esc(`${a.label ? a.label + " · " : ""}${a.streetNumber} ${a.street}, ${a.city}`)}</option>`).join("")}</select></div>` : ""}
        <div class="form-grid">
          <div class="field"><label for="a-num">${esc(t("co.streetNumber"))}</label><input id="a-num" name="streetNumber" autocomplete="address-line1" maxlength="12"></div>
          <div class="field" style="grid-column:span 2"><label for="a-street">${esc(t("co.street"))}</label><input id="a-street" name="street" maxlength="120"></div>
          <div class="field"><label for="a-apt">${esc(t("co.apartment"))} (${esc(t("common.optional"))})</label><input id="a-apt" name="apartment" maxlength="20"></div>
          <div class="field"><label for="a-city">${esc(t("co.city"))}</label><input id="a-city" name="city" value="Montréal" autocomplete="address-level2"></div>
          <div class="field"><label for="a-postal">${esc(t("co.postal"))}</label><input id="a-postal" name="postalCode" autocomplete="postal-code" maxlength="7"></div>
        </div>
        <div class="field"><label for="a-instr">${esc(t("co.instructionsDelivery"))} (${esc(t("common.optional"))})</label><input id="a-instr" name="addrInstructions" maxlength="300"></div>
      </div>
      <div class="card"><h3>${esc(t("co.contact"))}</h3>
        <div class="form-grid">
          <div class="field"><label for="c-name">${esc(t("co.name"))}</label><input id="c-name" name="name" required autocomplete="name" value="${esc(profile ? `${profile.firstName} ${profile.lastName}` : "")}"></div>
          <div class="field"><label for="c-email">${esc(t("co.email"))}</label><input id="c-email" name="email" type="email" required autocomplete="email" value="${esc(profile?.email || "")}"></div>
          <div class="field"><label for="c-phone">${esc(t("co.phone"))}</label><input id="c-phone" name="phone" type="tel" required autocomplete="tel" value="${esc(profile?.phone || "")}"></div>
        </div>
        <div class="field"><label for="c-notes">${esc(t("co.notes"))} (${esc(t("common.optional"))})</label><textarea id="c-notes" name="notes" maxlength="500"></textarea></div>
      </div>
      <div class="card"><h3>${esc(t("co.tip"))}</h3><div class="segmented" id="tips">${[0, 10, 15, 18].map((p) => `<button type="button" data-tip="${p}">${p ? p + " %" : esc(t("co.noTip"))}</button>`).join("")}</div></div>
      <div class="card"><h3>${esc(t("co.payment"))}</h3>
        <div id="pay-methods" class="stack">${methods.map(([v, k]) => `<label class="check" data-pm="${v}"><input type="radio" name="paymentMethod" value="${v}"> <span>${esc(t(k))}</span></label>`).join("")}</div>
        ${pm.card ? `<p class="small muted" style="margin-top:10px">🔒 ${esc(t("co.secure"))}</p>` : `<p class="small muted">${esc(t("co.cardUnavailable"))}</p>`}
        <div id="ts" style="margin-top:12px"></div>
        <label class="check" style="margin-top:14px"><input type="checkbox" id="consent"> <span>${esc(t("co.consent"))} <a href="/page/terms" target="_blank">${esc(t("ft.terms"))}</a> · <a href="/page/privacy" target="_blank">${esc(t("ft.privacy"))}</a></span></label>
      </div>
    </form>
    <aside class="card gold-border" style="position:sticky;top:calc(var(--header-h) + 16px)">
      <h3>${esc(t("co.summary"))}</h3>
      <div id="sum-lines" class="small"></div>
      <div class="row" style="margin:14px 0"><input id="coupon" placeholder="${esc(t("co.coupon"))}" style="flex:1" maxlength="40"><button class="btn btn-sm" type="button" id="coupon-btn">${esc(t("co.apply"))}</button></div>
      <div id="sum"></div>
      <div id="pay-zone"></div>
      <button class="btn btn-primary btn-block" id="place" style="margin-top:14px">${esc(t("co.place"))}</button>
    </aside>
  </div></section>`;

  const getTs = await mountTurnstile($("#ts"));
  const form = $("#co");
  const refreshQuote = debounce(quote, 400);
  function syncUi() {
    $$("#seg-f button").forEach((b) => b.classList.toggle("active", b.dataset.f === st.fulfillment));
    $$("#seg-t button").forEach((b) => b.classList.toggle("active", b.dataset.t === st.timing));
    $$("#tips button").forEach((b) => b.classList.toggle("active", Number(b.dataset.tip) === st.tip));
    $("#addr-card").hidden = st.fulfillment !== "delivery";
    $$("#pay-methods [data-pm]").forEach((l) => {
      const hide = (l.dataset.pm === "cash_on_delivery" && (st.fulfillment !== "delivery" || !pm.cashOnDelivery)) || (l.dataset.pm === "pay_at_pickup" && (st.fulfillment !== "pickup" || !pm.payAtPickup));
      l.hidden = hide;
      if (hide) l.querySelector("input").checked = false;
    });
    if (!form.querySelector("[name=paymentMethod]:checked")) form.querySelector("[data-pm]:not([hidden]) input")?.click();
  }
  let schedSeq = 0;
  async function loadSched() {
    const seq = ++schedSeq;
    const box = $("#sched");
    if (st.timing !== "scheduled") { box.innerHTML = !s.open?.[st.fulfillment] && s.hoursConfigured ? `<p class="alert warn">${esc(t("co.closedAsap"))}</p>` : ""; return; }
    box.innerHTML = `<p class="small muted">${esc(t("common.loading"))}</p>`;
    const r = await api(`/api/slots?fulfillment=${st.fulfillment}`).catch((e) => { fail(e); return { days: [] }; });
    if (seq !== schedSeq) return; // une demande plus récente a pris le relais
    if (!r.days.some((d) => d.available)) { box.innerHTML = `<p class="alert warn">${esc(t("co.noSlot"))}</p>`; return; }
    if (!st.date || !r.days.find((d) => d.date === st.date && d.available)) st.date = r.days.find((d) => d.available).date;
    box.innerHTML = `<label>${esc(t("co.chooseDay"))}</label><div class="days">${r.days.map((d) => `<button type="button" class="day ${d.date === st.date ? "active" : ""}" data-day="${d.date}" ${d.available ? "" : "disabled"}>
      <span class="small">${esc(localDateLabel(d.date, { weekday: "short" }))}</span><b>${Number(d.date.slice(8))}</b><span class="small">${esc(localDateLabel(d.date, { month: "short" }))}</span></button>`).join("")}</div>
      <label style="margin-top:14px">${esc(t("co.chooseTime"))}</label><div class="slots" id="slots"></div>`;
    await loadSlots();
  }
  async function loadSlots() {
    const box = $("#slots");
    if (!box) return;
    const want = st.date;
    const r = await api(`/api/slots?fulfillment=${st.fulfillment}&date=${st.date}`).catch((e) => { fail(e); return { slots: [] }; });
    if (want !== st.date || !box.isConnected) return;
    if (!r.slots.find((x) => x.time === st.time)) st.time = null;
    box.innerHTML = r.slots.length ? r.slots.map((x) => `<button type="button" class="slot ${x.time === st.time ? "active" : ""}" data-slot="${x.time}">${x.time}</button>`).join("") : `<p class="muted">${esc(t("co.noSlot"))}</p>`;
    refreshQuote();
  }
  function addressBody() {
    const f = formData(form);
    if (st.fulfillment !== "delivery") return undefined;
    if (!f.streetNumber || !f.street || !f.postalCode) return undefined;
    return { streetNumber: f.streetNumber, street: f.street, apartment: f.apartment || undefined, city: f.city || "Montréal", postalCode: f.postalCode, instructions: f.addrInstructions || undefined };
  }
  function quoteBody() {
    const sub = cartLines().reduce((a, l) => a + l.snapshot.unitCents * l.quantity, 0);
    return {
      items: toApiItems(), fulfillment: st.fulfillment, timing: st.timing, locale: state.lang,
      ...(st.timing === "scheduled" && st.date && st.time ? { scheduledDate: st.date, scheduledTime: st.time } : {}),
      address: addressBody(), couponCode: st.coupon || undefined, tipCents: Math.round((sub * st.tip) / 100),
    };
  }
  async function quote() {
    const sum = $("#sum");
    const lines = cartLines();
    $("#sum-lines").innerHTML = lines.map((l) => `<div class="row between"><span>${l.quantity} × ${esc(l.snapshot.name)}</span><span>${money(l.snapshot.unitCents * l.quantity)}</span></div>`).join("");
    if (st.timing === "scheduled" && !st.time) { sum.innerHTML = `<p class="muted small">${esc(t("co.needSlot"))}</p>`; st.quote = null; return; }
    if (st.fulfillment === "delivery" && !addressBody()) { sum.innerHTML = `<p class="muted small">${esc(t("co.needAddress"))}</p>`; st.quote = null; return; }
    try {
      const q = await api("/api/quote", { method: "POST", body: quoteBody() });
      st.quote = q;
      const T = q.totals;
      $("#sum-lines").innerHTML = q.lines.map((l) => `<div class="row between"><span>${l.quantity} × ${esc(l.name)}${l.options?.length ? `<br><span class="muted">${l.options.map((o) => esc(o.valueName ?? o.name ?? o)).join(", ")}</span>` : ""}</span><span>${money(l.lineTotalCents)}</span></div>`).join("");
      sum.innerHTML = `<div class="totals">
        <div class="row"><span>${esc(t("co.subtotal"))}</span><span>${money(T.subtotalCents)}</span></div>
        ${T.discountCents ? `<div class="row" style="color:var(--ok)"><span>${esc(t("co.discount"))}${q.coupon ? ` (${esc(q.coupon.code)})` : ""}</span><span>−${money(T.discountCents)}</span></div>` : ""}
        ${st.fulfillment === "delivery" ? `<div class="row"><span>${esc(t("co.deliveryFee"))}</span><span>${money(T.deliveryFeeCents)}</span></div>` : ""}
        <div class="row"><span>${esc(t("co.tps"))}</span><span>${money(T.tpsCents)}</span></div>
        <div class="row"><span>${esc(t("co.tvq"))}</span><span>${money(T.tvqCents)}</span></div>
        ${T.tipCents ? `<div class="row"><span>${esc(t("co.tip"))}</span><span>${money(T.tipCents)}</span></div>` : ""}
        <div class="row grand"><span>${esc(t("co.total"))}</span><span class="price">${money(T.totalCents)}</span></div>
        ${q.lines.every((l) => l.nutritionComplete) ? `<div class="small muted">${esc(t("cart.calories", { n: Math.round(q.lines.reduce((a, l) => a + (l.lineNutrition.calories || 0), 0)) }))}</div>` : ""}
        ${q.promisedAt ? `<div class="small" style="margin-top:6px">${esc(t("co.promised", { when: dateTime(q.promisedAt, { weekday: "long", hour: "2-digit", minute: "2-digit" }) }))}</div>` : ""}
        ${q.delivery?.etaMinutes ? `<div class="small muted">${esc(t("co.eta", { n: q.delivery.etaMinutes }))}</div>` : ""}</div>`;
    } catch (e) {
      st.quote = null;
      sum.innerHTML = `<p class="alert err">${esc(e.message)}</p>`;
    }
  }
  form.addEventListener("click", (e) => {
    const f = e.target.closest("[data-f]"), tm = e.target.closest("[data-t]"), tip = e.target.closest("[data-tip]"), day = e.target.closest("[data-day]"), slot = e.target.closest("[data-slot]");
    if (f && !f.disabled) { st.fulfillment = f.dataset.f; st.time = null; syncUi(); loadSched(); refreshQuote(); }
    if (tm && !tm.disabled) { st.timing = tm.dataset.t; syncUi(); loadSched(); refreshQuote(); }
    if (tip) { st.tip = Number(tip.dataset.tip); syncUi(); refreshQuote(); }
    if (day && !day.disabled) { st.date = day.dataset.day; st.time = null; $$(".day").forEach((d) => d.classList.toggle("active", d === day)); loadSlots(); }
    if (slot) { st.time = slot.dataset.slot; $$(".slot").forEach((d) => d.classList.toggle("active", d === slot)); refreshQuote(); }
  });
  form.addEventListener("input", (e) => { if (e.target.closest("#addr-card")) refreshQuote(); });
  $("#saved-addr")?.addEventListener("change", (e) => {
    const a = addresses[Number(e.target.value)];
    if (!a) return;
    $("#a-num").value = a.streetNumber; $("#a-street").value = a.street; $("#a-apt").value = a.apartment || ""; $("#a-city").value = a.city; $("#a-postal").value = a.postalCode; $("#a-instr").value = a.instructions || "";
    refreshQuote();
  });
  $("#coupon-btn").onclick = () => { st.coupon = $("#coupon").value.trim(); quote(); };
  $("#place").onclick = async (e) => {
    const btn = e.currentTarget;
    const f = formData(form);
    if (!st.quote) { toast(st.timing === "scheduled" && !st.time ? t("co.needSlot") : st.fulfillment === "delivery" && !addressBody() ? t("co.needAddress") : t("co.fixErrors"), "err"); return; }
    if (!f.name || !f.email || !f.phone || !f.paymentMethod) { toast(t("co.fixErrors"), "err"); return; }
    if (!$("#consent").checked) { toast(t("co.consent"), "err"); return; }
    await busy(btn, async () => {
      const r = await api("/api/orders", { method: "POST", body: { ...quoteBody(), customer: { name: f.name, email: f.email, phone: f.phone }, paymentMethod: f.paymentMethod, notes: f.notes || undefined, idempotencyKey: st.key, turnstileToken: getTs() } });
      rememberOrder(r.trackingToken, r.order.number);
      if (r.payment?.clientSecret) {
        sessionStorage.setItem("sc_pending_clear", r.trackingToken);
        await startCardPayment(r, btn);
      } else {
        sessionStorage.removeItem("sc_checkout_key");
        clearCart();
        navigate(`/suivi/${r.trackingToken}`);
      }
    });
  };
  syncUi();
  await loadSched();
  quote();
});

let stripePromise = null;
function loadStripe(key) {
  if (!stripePromise) stripePromise = new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://js.stripe.com/v3/"; s.onload = () => res(window.Stripe(key)); s.onerror = () => { stripePromise = null; rej(new Error(t("err.network"))); };
    document.head.append(s);
  });
  return stripePromise;
}
/** Paiement par carte avec Stripe Payment Element. La confirmation définitive vient du webhook signé, jamais de la redirection. */
async function startCardPayment(r, placeBtn) {
  const stripe = await loadStripe(state.store.payments.stripePublishableKey);
  const zone = $("#pay-zone");
  placeBtn.hidden = true;
  $$("#co input, #co button, #co select, #co textarea").forEach((el) => (el.disabled = true));
  zone.innerHTML = `<hr class="divider"><h3>${esc(t("co.cardStep"))}</h3><div id="pe"></div><button class="btn btn-primary btn-block" id="pay-btn" style="margin-top:14px">${esc(t("co.pay", { total: money(r.order.totalCents) }))}</button><p class="small muted">🔒 ${esc(t("co.secure"))}</p>`;
  const elements = stripe.elements({ clientSecret: r.payment.clientSecret, locale: state.lang === "ar" ? "ar" : state.lang, appearance: {
    theme: "night", variables: { colorPrimary: "#ec1c3d", colorBackground: "#141418", colorText: "#f5f2ec", borderRadius: "12px", fontSizeBase: "16px" } } });
  elements.create("payment").mount("#pe");
  $("#pay-btn").onclick = (e) => busy(e.currentTarget, async () => {
    const { error } = await stripe.confirmPayment({ elements, confirmParams: { return_url: `${location.origin}/suivi/${r.trackingToken}` } });
    if (error) toast(error.message || t("co.paymentFailed"), "err", 8000);
  });
}

/* ------------------------------------------------------------------ Suivi */
const FLOW = {
  delivery: ["received", "accepted", "preparing", "ready", "picked_up", "en_route", "delivered"],
  pickup: ["received", "accepted", "preparing", "ready", "completed"],
};
async function trackingPage(app, loader, { token = null } = {}) {
  app.innerHTML = `<section class="section container">${skeleton(1, 300)}</section>`;
  const qs = new URLSearchParams(location.search);
  let reviewOpen = false;
  async function draw() {
    let d;
    try { d = await loader(); } catch (e) { app.innerHTML = `<section class="section container">${emptyState(e.message)}</section>`; return; }
    if (token && sessionStorage.getItem("sc_pending_clear") === token && d.order.paymentStatus === "paid") { clearCart(); sessionStorage.removeItem("sc_pending_clear"); sessionStorage.removeItem("sc_checkout_key"); }
    const o = d.order;
    const reached = new Set(d.events.map((e) => e.status));
    reached.add(o.status);
    const flow = FLOW[o.fulfillment];
    const idx = Math.max(...flow.map((s, i) => (reached.has(s) || (s === "accepted" && reached.has("preparing")) ? i : -1)), o.status === "completed" ? flow.length - 1 : -1);
    const dead = ["cancelled", "rejected"].includes(o.status);
    const cardPending = o.paymentMethod === "card" && o.paymentStatus !== "paid" && !dead;
    const scrollY = scrollY0();
    app.innerHTML = `<section class="section container" style="padding-top:30px;max-width:900px">
      <div class="eyebrow">${esc(t("track.title"))}</div><h1>${esc(t("track.order", { n: o.number }))}</h1>
      <p class="small muted">${esc(t("track.refresh"))} · ${token ? esc(t("track.saveLink")) : ""}</p>
      ${qs.get("redirect_status") === "failed" ? `<p class="alert err">${esc(t("co.paymentFailed"))}</p>` : ""}
      ${cardPending ? `<p class="alert warn">${esc(t("track.paymentPending"))}</p>` : ""}
      ${o.paymentMethod === "card" && o.paymentStatus === "paid" ? `<p class="status ok">${esc(t("track.paid"))}</p>` : ""}
      ${o.timing === "scheduled" && !dead && o.promisedAt ? `<p class="alert info">${esc(t("track.scheduledInfo", { when: dateTime(o.promisedAt, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) }))}</p>` : ""}
      <div class="grid cols-2" style="align-items:start;margin-top:20px">
        <div class="card">${dead ? `<h3 style="color:var(--danger)">${esc(t("track.cancelled"))}</h3>${o.cancelReason ? `<p>${esc(t("track.reason", { r: o.cancelReason }))}</p>` : ""}`
          : `<ol class="timeline">${flow.map((s, i) => {
              const ev = d.events.find((e) => e.status === s);
              return `<li class="${i <= idx ? "done" : ""} ${i === idx ? "current" : ""}"><b>${esc(t(`st.${s}`))}</b>${ev ? `<div class="small">${timeOnly(ev.at)}</div>` : ""}</li>`;
            }).join("")}</ol>`}
          ${o.promisedAt && !dead ? `<p class="small">${esc(t("co.promised", { when: dateTime(o.promisedAt, { weekday: "short", hour: "2-digit", minute: "2-digit" }) }))}</p>` : ""}
          ${d.driver ? `<p>${esc(t("track.driver", { name: d.driver.name || "" }))}</p>` : ""}
          ${d.driverLocation ? `<p class="small">${esc(t("track.location", { time: timeOnly(d.driverLocation.at) }))} · ${esc(t("track.viewMap"))} :</p>${mapButtons(`${d.driverLocation.lat},${d.driverLocation.lng}`, true)}` : ""}
        </div>
        <div class="card"><h3>${esc(t("track.items"))}</h3>
          ${d.items.map((i) => `<div class="row between small" style="padding:6px 0;border-bottom:1px solid var(--line-soft)"><span>${i.quantity} × ${esc(i.name)}${i.options.length ? `<br><span class="muted">${i.options.map(esc).join(", ")}</span>` : ""}</span><span>${money(i.lineTotalCents)}</span></div>`).join("")}
          <div class="totals" style="margin-top:10px">
            <div class="row"><span>${esc(t("co.subtotal"))}</span><span>${money(o.subtotalCents)}</span></div>
            ${o.discountCents ? `<div class="row"><span>${esc(t("co.discount"))}</span><span>−${money(o.discountCents)}</span></div>` : ""}
            ${o.fulfillment === "delivery" ? `<div class="row"><span>${esc(t("co.deliveryFee"))}</span><span>${money(o.deliveryFeeCents)}</span></div>` : ""}
            <div class="row"><span>TPS</span><span>${money(o.tpsCents)}</span></div><div class="row"><span>TVQ</span><span>${money(o.tvqCents)}</span></div>
            ${o.tipCents ? `<div class="row"><span>${esc(t("co.tip"))}</span><span>${money(o.tipCents)}</span></div>` : ""}
            <div class="row grand"><span>${esc(t("co.total"))}</span><span class="price">${money(o.totalCents)}</span></div>
            ${o.totalCalories !== null ? `<div class="small muted">${esc(t("cart.calories", { n: o.totalCalories }))}${o.nutritionIncomplete ? " *" : ""}</div>` : ""}
          </div>
        </div>
      </div>
      ${["delivered", "completed", "picked_up"].includes(o.status) ? `<div class="card" style="margin-top:20px" id="review-box"><button class="btn btn-gold" id="open-review">${esc(t("track.review"))}</button></div>` : ""}
    </section>`;
    window.scrollTo(0, scrollY);
    $("#open-review")?.addEventListener("click", () => { reviewOpen = true; reviewForm($("#review-box"), { token, orderId: o.id }); });
    if (reviewOpen) reviewForm($("#review-box"), { token, orderId: o.id });
    return o;
  }
  const scrollY0 = () => window.scrollY;
  const o = await draw();
  if (!o) return;
  const timer = setInterval(() => { if (!document.hidden && !reviewOpen) draw(); }, 10000);
  onLeave(() => clearInterval(timer));
}
route("/suivi/:token", (app, { token }) => trackingPage(app, () => api(`/api/track/${encodeURIComponent(token)}`), { token }));

function reviewForm(box, { token, orderId }) {
  if (!box) return;
  const starInput = (name) => `<div class="row" role="radiogroup">${[1, 2, 3, 4, 5].map((n) => `<label class="check" style="gap:4px"><input type="radio" name="${name}" value="${n}" data-type="int">${n}★</label>`).join("")}</div>`;
  box.innerHTML = `<h3>${esc(t("rev.write"))}</h3><form id="rev-form">
    <div class="field"><label>${esc(t("rev.rating"))}</label>${starInput("rating")}</div>
    <div class="field"><label>${esc(t("rev.food"))}</label>${starInput("foodRating")}</div>
    <div class="field"><label>${esc(t("rev.deliveryR"))}</label>${starInput("deliveryRating")}</div>
    <div class="field"><label for="rv-c">${esc(t("rev.comment"))}</label><textarea id="rv-c" name="comment" maxlength="1500"></textarea></div>
    ${state.user?.kind === "customer" ? `<div class="field"><label for="rv-p">Photos (3 max · JPEG, PNG, WebP)</label><input id="rv-p" type="file" accept="image/jpeg,image/png,image/webp" multiple></div>` : ""}
    <button class="btn btn-primary">${esc(t("rev.send"))}</button></form>`;
  $("#rev-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = formData(e.target);
    if (!f.rating) { toast(t("rev.rating"), "err"); return; }
    busy(e.submitter, async () => {
      const body = { rating: Number(f.rating), foodRating: f.foodRating ? Number(f.foodRating) : undefined, deliveryRating: f.deliveryRating ? Number(f.deliveryRating) : undefined, comment: f.comment || undefined };
      const r = await api("/api/reviews", { method: "POST", body: token ? { ...body, trackingToken: token } : { ...body, orderId } });
      const files = [...($("#rv-p")?.files || [])].slice(0, 3);
      for (const file of files) await api(`/api/reviews/${r.id}/photos`, { method: "POST", raw: file, headers: { "Content-Type": file.type } }).catch(fail);
      box.innerHTML = `<p class="alert ok">${esc(r.message)}</p>`;
    });
  });
}

/* ------------------------------------------------------------------ Réservations */
route("/reservation", async (app) => {
  const rules = state.store.reservations;
  if (!rules.enabled) { app.innerHTML = `<section class="section container">${emptyState(t("res.disabled"), "", `<a class="btn" href="/evenements">${esc(t("nav.events"))}</a>`)}</section>`; return; }
  const today = todayLocal();
  const key = uid();
  app.innerHTML = `<section class="section container" style="max-width:820px;padding-top:30px"><div class="eyebrow">Sparta</div><h1>${esc(t("res.title"))}</h1><p class="muted">${esc(t("res.lead"))}</p>
    <form id="rf" class="card" novalidate>
      <div class="form-grid">
        <div class="field"><label for="r-date">${esc(t("res.date"))}</label><input id="r-date" name="date" type="date" min="${today}" value="${today}" required></div>
        <div class="field"><label for="r-party">${esc(t("res.party"))}</label><input id="r-party" name="partySize" type="number" min="1" max="${rules.maxPartyOnline}" value="2" data-type="int" required></div>
      </div>
      <p class="small muted">${esc(t("res.big", { n: rules.maxPartyOnline }))} <a href="/evenements">${esc(t("nav.events"))}</a></p>
      <label>${esc(t("res.time"))}</label><div class="slots" id="r-times"></div><input type="hidden" name="time" id="r-time">
      <hr class="divider">
      <div class="form-grid">
        <div class="field"><label for="r-name">${esc(t("co.name"))}</label><input id="r-name" name="name" required autocomplete="name" value="${esc(state.user ? `${state.user.firstName} ${state.user.lastName}` : "")}"></div>
        <div class="field"><label for="r-email">${esc(t("co.email"))}</label><input id="r-email" name="email" type="email" required autocomplete="email" value="${esc(state.user?.email || "")}"></div>
        <div class="field"><label for="r-phone">${esc(t("co.phone"))}</label><input id="r-phone" name="phone" type="tel" required autocomplete="tel"></div>
      </div>
      <label class="check"><input type="checkbox" name="special"> <span>${esc(t("res.special"))}</span></label>
      <div class="field" style="margin-top:12px"><label for="r-req">${esc(t("res.request"))} (${esc(t("common.optional"))})</label><textarea id="r-req" name="specialRequest" maxlength="500"></textarea></div>
      <div id="r-ts"></div>
      <button class="btn btn-primary">${esc(t("res.submit"))}</button>
    </form></section>`;
  const getTs = await mountTurnstile($("#r-ts"));
  const loadTimes = debounce(async () => {
    const date = $("#r-date").value, party = $("#r-party").value;
    $("#r-time").value = "";
    if (!date || !party) return;
    const r = await api(`/api/reservations/availability?date=${date}&partySize=${party}`).catch((e) => { fail(e); return { times: [] }; });
    $("#r-times").innerHTML = r.times.some((x) => x.available) ? r.times.map((x) => `<button type="button" class="slot" data-time="${x.time}" ${x.available ? "" : "disabled style='opacity:.35'"}>${x.time}</button>`).join("") : `<p class="muted">${esc(t("res.noTime"))}</p>`;
  }, 250);
  $("#r-date").addEventListener("change", loadTimes); $("#r-party").addEventListener("input", loadTimes);
  $("#r-times").addEventListener("click", (e) => { const b = e.target.closest("[data-time]"); if (!b) return; $("#r-time").value = b.dataset.time; $$("#r-times .slot").forEach((x) => x.classList.toggle("active", x === b)); });
  $("#rf").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = formData(e.target);
    if (!f.time) { toast(t("co.needSlot"), "err"); return; }
    busy(e.submitter, async () => {
      const r = await api("/api/reservations", { method: "POST", body: { date: f.date, time: f.time, partySize: f.partySize, name: f.name, email: f.email, phone: f.phone, specialRequest: f.specialRequest || undefined, kind: f.special ? "special" : "standard", locale: state.lang, idempotencyKey: key, turnstileToken: getTs() } });
      if (r.token) navigate(`/reservation/${r.token}`); else toast(t("res.done"));
    });
  });
  loadTimes();
});
route("/reservation/:token", async (app, { token }) => {
  const draw = async () => {
    const { reservation: r } = await api(`/api/reservations/manage/${encodeURIComponent(token)}`);
    const active = !["cancelled", "completed", "no_show"].includes(r.status);
    app.innerHTML = `<section class="section container" style="max-width:720px"><div class="eyebrow">${esc(t("res.manage"))}</div><h1>${esc(t("res.done"))}</h1>
      <div class="card"><p><b>${esc(r.name)}</b> · ${r.partySize} pers.</p><p class="display" style="font-size:1.4rem">${esc(localDateLabel(r.date))} · ${esc(r.time)}</p>
      <p><span class="status ${r.status === "confirmed" ? "ok" : r.status === "cancelled" ? "err" : "warn"}">${esc(r.status)}</span></p>
      <p class="muted">${esc(r.status === "confirmed" ? t("res.confirmed") : r.status === "cancelled" ? t("res.cancelled") : t("res.pending"))}</p>
      ${r.specialRequest ? `<p class="small">« ${esc(r.specialRequest)} »</p>` : ""}
      ${active ? `<div class="row"><button class="btn" id="mod">${esc(t("res.modify"))}</button><button class="btn btn-danger" id="cancel">${esc(t("res.cancel"))}</button></div>` : ""}
      <p class="small muted" style="margin-top:14px">${esc(t("track.saveLink"))}</p></div></section>`;
    $("#cancel")?.addEventListener("click", (e) => { if (confirm(t("res.cancel") + " ?")) busy(e.currentTarget, async () => { await api(`/api/reservations/manage/${encodeURIComponent(token)}/cancel`, { method: "POST", body: {} }); toast(t("res.cancelled")); draw(); }); });
    $("#mod")?.addEventListener("click", () => {
      const box = modal(`<h3>${esc(t("res.modify"))}</h3><form id="mf"><div class="form-grid"><div class="field"><label>${esc(t("res.date"))}</label><input type="date" name="date" value="${r.date}" min="${todayLocal()}"></div>
        <div class="field"><label>${esc(t("res.party"))}</label><input type="number" name="partySize" data-type="int" value="${r.partySize}" min="1"></div></div><div class="slots" id="mt"></div><input type="hidden" name="time"><button class="btn btn-primary" style="margin-top:14px">${esc(t("acc.save"))}</button></form>`);
      const mf = $("#mf", box);
      const lt = async () => { const f = formData(mf); const a = await api(`/api/reservations/availability?date=${f.date}&partySize=${f.partySize}`).catch(() => ({ times: [] })); $("#mt", box).innerHTML = a.times.filter((x) => x.available).map((x) => `<button type="button" class="slot" data-time="${x.time}">${x.time}</button>`).join("") || `<p class="muted">${esc(t("res.noTime"))}</p>`; };
      mf.addEventListener("change", lt);
      $("#mt", box).addEventListener("click", (e) => { const b = e.target.closest("[data-time]"); if (b) { mf.time.value = b.dataset.time; $$(".slot", box).forEach((x) => x.classList.toggle("active", x === b)); } });
      mf.addEventListener("submit", (e) => { e.preventDefault(); const f = formData(mf); if (!f.time) return toast(t("co.needSlot"), "err"); busy(e.submitter, async () => { await api(`/api/reservations/manage/${encodeURIComponent(token)}/modify`, { method: "POST", body: f }); box.close(); draw(); }); });
      lt();
    });
  };
  await draw();
});

/* ------------------------------------------------------------------ Groupes et événements */
route("/evenements", async (app) => {
  const types = ["birthday", "corporate", "meeting", "family", "event", "bulk"];
  app.innerHTML = `<section class="section container" style="max-width:820px;padding-top:30px"><div class="eyebrow">Sparta</div><h1>${esc(t("grp.title"))}</h1><p class="muted">${esc(t("grp.lead"))}</p>
    <form id="gf" class="card"><div class="form-grid">
      <div class="field"><label for="g-type">${esc(t("grp.type"))}</label><select id="g-type" name="eventType">${types.map((x) => `<option value="${x}">${esc(t(`grp.${x}`))}</option>`).join("")}</select></div>
      <div class="field"><label for="g-guests">${esc(t("grp.guests"))}</label><input id="g-guests" name="guests" type="number" min="1" max="2000" data-type="int" required></div>
      <div class="field"><label for="g-date">${esc(t("grp.date"))}</label><input id="g-date" name="eventDate" type="date" min="${todayLocal()}" required></div>
      <div class="field"><label for="g-time">${esc(t("grp.time"))} (${esc(t("common.optional"))})</label><input id="g-time" name="eventTime" type="time" data-type="opt"></div>
      <div class="field"><label for="g-f">${esc(t("grp.fulfillment"))}</label><select id="g-f" name="fulfillment"><option value="delivery">${esc(t("co.delivery"))}</option><option value="pickup">${esc(t("co.pickup"))}</option><option value="on_site">${esc(t("grp.onsite"))}</option></select></div>
      <div class="field"><label for="g-name">${esc(t("co.name"))}</label><input id="g-name" name="name" required></div>
      <div class="field"><label for="g-email">${esc(t("co.email"))}</label><input id="g-email" name="email" type="email" required></div>
      <div class="field"><label for="g-phone">${esc(t("co.phone"))}</label><input id="g-phone" name="phone" type="tel" required></div>
      <div class="field"><label for="g-co">${esc(t("grp.company"))}</label><input id="g-co" name="company" data-type="opt"></div>
    </div><div class="field"><label for="g-d">${esc(t("grp.details"))}</label><textarea id="g-d" name="details" minlength="10" maxlength="3000" required></textarea></div>
    <div id="g-ts"></div><button class="btn btn-primary">${esc(t("grp.submit"))}</button></form></section>`;
  const getTs = await mountTurnstile($("#g-ts"));
  $("#gf").addEventListener("submit", (e) => {
    e.preventDefault();
    busy(e.submitter, async () => {
      const r = await api("/api/groups", { method: "POST", body: { ...formData(e.target), turnstileToken: getTs() } });
      navigate(`/evenements/${r.token}`);
      toast(t("grp.sent"));
    });
  });
});
route("/evenements/:token", async (app, { token }) => {
  const draw = async () => {
    const { request: g } = await api(`/api/groups/${encodeURIComponent(token)}`);
    app.innerHTML = `<section class="section container" style="max-width:720px"><h1>${esc(t("grp.title"))}</h1><div class="card">
      <p>${esc(t(`grp.${g.eventType}`))} · ${esc(localDateLabel(g.eventDate))} · ${g.guests} pers.</p><p><span class="status gold">${esc(g.status)}</span></p>
      ${g.status === "new" ? `<p class="muted">${esc(t("grp.sent"))}</p>` : ""}
      ${g.quoteCents ? `<h3>${esc(t("grp.quote", { amount: money(g.quoteCents) }))}</h3>${g.quoteMessage ? `<p style="white-space:pre-line">${esc(g.quoteMessage)}</p>` : ""}` : ""}
      ${g.status === "quoted" ? `<div class="row"><button class="btn btn-primary" data-resp="1">${esc(t("grp.accept"))}</button><button class="btn btn-danger" data-resp="0">${esc(t("grp.decline"))}</button></div>` : ""}
      <p class="small muted" style="margin-top:14px">${esc(t("track.saveLink"))}</p></div></section>`;
    app.querySelectorAll("[data-resp]").forEach((b) => b.addEventListener("click", () => busy(b, async () => { await api(`/api/groups/${encodeURIComponent(token)}/respond`, { method: "POST", body: { accept: b.dataset.resp === "1" } }); draw(); })));
  };
  await draw();
});

/* ------------------------------------------------------------------ Fidélité */
route("/fidelite", async (app) => {
  const r = await api("/api/loyalty/rewards");
  const me = state.user?.kind === "customer" ? await api("/api/loyalty/me").catch(() => null) : null;
  app.innerHTML = `<section class="section container" style="padding-top:30px"><div class="eyebrow">Sparta</div><h1 class="gold-text">${esc(t("loy.title"))}</h1><p class="muted">${esc(t("loy.lead"))}</p>
    ${!r.enabled ? `<div class="card">${emptyState(t("loy.disabled"))}</div>` : `
    <p>${esc(t("loy.perDollar", { n: r.pointsPerDollar }))}</p>
    ${me ? `<div class="card gold-border kpi" style="max-width:360px"><div class="label">${esc(t("loy.balance"))}</div><div class="value gold">${esc(t("loy.points", { n: me.account.balance }))}</div></div>` : `<p class="alert info">${esc(t("loy.join"))} <a href="/compte">${esc(t("acc.register"))}</a></p>`}
    <div class="grid cols-3" style="margin-top:20px">${r.rewards.map((w) => `<div class="card glow"><h3>${esc(loc(w, "name"))}</h3><p class="price">${esc(t("loy.points", { n: w.pointsCost }))}</p>
      ${me ? `<button class="btn btn-gold btn-sm" data-redeem="${esc(w.id)}" ${me.account.balance < w.pointsCost ? "disabled" : ""}>${esc(t("loy.redeem"))}</button>` : ""}</div>`).join("") || emptyState("—")}</div>
    ${me ? `<h2 style="margin-top:40px">${esc(t("loy.coupons"))}</h2>${me.coupons.length ? `<div class="table-wrap"><table><tr><th>Code</th><th></th><th></th></tr>${me.coupons.map((c) => `<tr><td><b>${esc(c.code)}</b></td><td>${esc(c.description || "")}</td><td>${c.used ? "✓" : ""}</td></tr>`).join("")}</table></div>` : `<p class="muted">—</p>`}
      <h2 style="margin-top:30px">${esc(t("loy.history"))}</h2><div class="table-wrap"><table>${me.history.map((h) => `<tr><td>${dateTime(h.createdAt, { dateStyle: "medium" })}</td><td>${esc(h.note || h.kind)}</td><td style="text-align:end"><b>${h.points > 0 ? "+" : ""}${h.points}</b></td></tr>`).join("") || "<tr><td>—</td></tr>"}</table></div>` : ""}`}
  </section>`;
  app.querySelectorAll("[data-redeem]").forEach((b) => b.addEventListener("click", () => busy(b, async () => {
    const res = await api(`/api/loyalty/redeem/${b.dataset.redeem}`, { method: "POST", body: {} });
    toast(t("loy.redeemed", { code: res.code ?? res.couponCode ?? "" }), "ok", 9000);
    navigate("/fidelite", true);
  })));
});

/* ------------------------------------------------------------------ Compte client */
async function afterLogin() {
  await loadSession();
  await syncAfterLogin();
  window.dispatchEvent(new Event("sc:session"));
  if (state.user?.kind === "staff") navigate(can("kitchen.use") && !can("dashboard.read") ? "/restaurant" : can("delivery.drive") && !can("dashboard.read") ? "/livreur" : "/admin");
  else navigate(new URLSearchParams(location.search).get("retour") || "/compte/commandes");
}
route("/compte", async (app) => {
  if (state.user) { navigate(state.user.kind === "staff" ? "/admin" : "/compte/commandes", true); return; }
  const tracked = JSON.parse(localStorage.getItem(TRACKED) || "[]");
  app.innerHTML = `<section class="section container" style="max-width:980px;padding-top:30px"><div class="grid cols-2" style="align-items:start">
    <form id="lf" class="card"><h2>${esc(t("acc.login"))}</h2>
      <div class="field"><label for="l-e">${esc(t("acc.email"))}</label><input id="l-e" name="email" type="email" autocomplete="username" required></div>
      <div class="field"><label for="l-p">${esc(t("acc.password"))}</label><input id="l-p" name="password" type="password" autocomplete="current-password" required></div>
      <div id="l-ts"></div><button class="btn btn-primary btn-block">${esc(t("acc.login"))}</button>
      <p style="margin-top:12px"><a href="#" id="forgot">${esc(t("acc.forgot"))}</a></p></form>
    <form id="sf" class="card"><h2>${esc(t("acc.register"))}</h2><div class="form-grid">
      <div class="field"><label for="s-f">${esc(t("acc.firstName"))}</label><input id="s-f" name="firstName" autocomplete="given-name" required></div>
      <div class="field"><label for="s-l">${esc(t("acc.lastName"))}</label><input id="s-l" name="lastName" autocomplete="family-name" required></div></div>
      <div class="field"><label for="s-e">${esc(t("acc.email"))}</label><input id="s-e" name="email" type="email" autocomplete="email" required></div>
      <div class="field"><label for="s-ph">${esc(t("co.phone"))} (${esc(t("common.optional"))})</label><input id="s-ph" name="phone" type="tel" autocomplete="tel" data-type="opt"></div>
      <div class="field"><label for="s-p">${esc(t("acc.password"))}</label><input id="s-p" name="password" type="password" autocomplete="new-password" minlength="10" required><div class="hint">${esc(t("acc.passwordRules"))}</div></div>
      <label class="check"><input type="checkbox" name="marketingEmail"> <span>${esc(t("acc.marketingEmail"))}</span></label>
      <label class="check" style="margin:10px 0 16px"><input type="checkbox" name="marketingSms"> <span>${esc(t("acc.marketingSms"))}</span></label>
      <div id="s-ts"></div><button class="btn btn-gold btn-block">${esc(t("acc.register"))}</button></form>
  </div>
  ${tracked.length ? `<div class="card" style="margin-top:24px"><h3>${esc(t("acc.orders"))}</h3>${tracked.map((x) => `<a href="/suivi/${esc(x.token)}" style="display:block;padding:6px 0">#${esc(x.number)} · ${dateTime(x.at)}</a>`).join("")}</div>` : ""}</section>`;
  const [tsL, tsS] = await Promise.all([mountTurnstile($("#l-ts")), mountTurnstile($("#s-ts"))]);
  $("#lf").addEventListener("submit", (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/auth/login", { method: "POST", body: { ...formData(e.target), turnstileToken: tsL() } }); await afterLogin(); }); });
  $("#sf").addEventListener("submit", (e) => { e.preventDefault(); busy(e.submitter, async () => {
    const r = await api("/api/auth/register", { method: "POST", body: { ...formData(e.target), locale: state.lang, turnstileToken: tsS() } });
    toast(t("acc.welcome", { name: r.user.firstName })); await afterLogin(); }); });
  $("#forgot").addEventListener("click", (e) => {
    e.preventDefault();
    const box = modal(`<h3>${esc(t("acc.forgot"))}</h3><form id="ff"><div class="field"><label>${esc(t("acc.email"))}</label><input name="email" type="email" required></div><div id="f-ts"></div><button class="btn btn-primary">${esc(t("acc.send"))}</button></form>`);
    mountTurnstile($("#f-ts", box)).then((ts) => $("#ff", box).addEventListener("submit", (ev) => { ev.preventDefault(); busy(ev.submitter, async () => { const r = await api("/api/auth/password/forgot", { method: "POST", body: { ...formData(ev.target), turnstileToken: ts() } }); box.innerHTML = `<p class="alert ok">${esc(r.message)}</p>`; }); }));
  });
});
route("/compte/reinitialiser", async (app, _p, qs) => {
  app.innerHTML = `<section class="section container" style="max-width:520px"><form id="rp" class="card"><h2>${esc(t("acc.reset"))}</h2>
    <div class="field"><label for="rp-p">${esc(t("acc.password"))}</label><input id="rp-p" name="password" type="password" autocomplete="new-password" minlength="10" required><div class="hint">${esc(t("acc.passwordRules"))}</div></div>
    <button class="btn btn-primary btn-block">${esc(t("acc.save"))}</button></form></section>`;
  $("#rp").addEventListener("submit", (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/auth/password/reset", { method: "POST", body: { token: qs.get("token") || "", password: formData(e.target).password } }); toast("OK"); navigate("/compte"); }); });
});

function accountShell(active, inner) {
  const tabs = [["/compte/commandes", "acc.orders"], ["/compte/favoris", "acc.favorites"], ["/fidelite", "acc.rewards"], ["/compte/preferences", "acc.prefs"]];
  return `<section class="section container" style="padding-top:30px"><div class="row between"><h1 style="margin:0">${esc(t("acc.welcome", { name: state.user.firstName }))}</h1><button class="btn btn-ghost btn-sm" data-logout>${esc(t("acc.logout"))}</button></div>
    <nav class="chips" style="margin:18px 0;position:static">${tabs.map(([h, k]) => `<a class="chip ${h === active ? "active" : ""}" href="${h}">${esc(t(k))}</a>`).join("")}</nav>${inner}</section>`;
}
function requireCustomer(app) {
  if (!state.user) { navigate(`/compte?retour=${encodeURIComponent(location.pathname)}`, true); return false; }
  return true;
}
route("/compte/commandes", async (app) => {
  if (!requireCustomer(app)) return;
  const { orders } = await api("/api/me/orders");
  const rec = await api("/api/loyalty/recurring").catch(() => ({ recurring: [] }));
  app.innerHTML = accountShell("/compte/commandes", orders.length ? `<div class="table-wrap"><table><tr><th>#</th><th>Date</th><th></th><th>${esc(t("co.total"))}</th><th></th></tr>
    ${orders.map((o) => `<tr><td><a href="/compte/commandes/${esc(o.id)}">#${o.number}</a></td><td>${dateTime(o.createdAt)}</td><td><span class="status ${["cancelled", "rejected"].includes(o.status) ? "err" : ["completed", "delivered"].includes(o.status) ? "ok" : "warn"}">${esc(t(`st.${o.status}`))}</span></td>
      <td>${money(o.totalCents)}</td><td class="row"><button class="btn btn-sm" data-reorder="${esc(o.id)}">${esc(t("acc.reorder"))}</button><button class="btn btn-ghost btn-sm" data-recur="${esc(o.id)}">${esc(t("acc.makeRecurring"))}</button></td></tr>`).join("")}</table></div>`
    : emptyState(t("acc.noOrders"), "", `<a class="btn btn-primary" href="/menu">${esc(t("nav.menu"))}</a>`))
    + (rec.recurring.length ? `<h2 style="margin-top:30px">${esc(t("acc.recurring"))}</h2><div class="table-wrap"><table>${rec.recurring.map((r) => `<tr><td>${esc(r.frequency)}</td><td>${esc(r.nextRunDate || "")} ${esc(r.time)}</td><td>${r.active ? "✓" : "—"}${r.lastError ? ` <span class="small" style="color:var(--danger)">${esc(r.lastError)}</span>` : ""}</td><td>${r.active ? `<button class="btn btn-ghost btn-sm" data-stop="${esc(r.id)}">✕</button>` : ""}</td></tr>`).join("")}</table></div>` : "");
  app.addEventListener("click", async (e) => {
    const re = e.target.closest("[data-reorder]"), rc = e.target.closest("[data-recur]"), stop = e.target.closest("[data-stop]");
    if (re) busy(re, async () => { const r = await api(`/api/me/orders/${re.dataset.reorder}/reorder`); const n = await addItems(r.items); toast(`${n} ✓`); openCart(); });
    if (stop) busy(stop, async () => { await api(`/api/loyalty/recurring/${stop.dataset.stop}`, { method: "DELETE" }); navigate("/compte/commandes", true); });
    if (rc) {
      const box = modal(`<h3>${esc(t("acc.makeRecurring"))}</h3><p class="small muted">Paiement sur place uniquement : aucune carte n'est débitée automatiquement.</p><form id="rcf"><div class="form-grid">
        <div class="field"><label>Fréquence</label><select name="frequency"><option value="weekly">Chaque semaine</option><option value="monthly">Chaque mois</option></select></div>
        <div class="field"><label>Premier jour</label><input type="date" name="startDate" min="${todayLocal()}" required></div><div class="field"><label>Heure</label><input type="time" name="time" required></div></div>
        <button class="btn btn-primary">${esc(t("acc.save"))}</button></form>`);
      $("#rcf", box).addEventListener("submit", (ev) => { ev.preventDefault(); busy(ev.submitter, async () => { await api("/api/loyalty/recurring", { method: "POST", body: { ...formData(ev.target), sourceOrderId: rc.dataset.recur } }); box.close(); navigate("/compte/commandes", true); }); });
    }
  });
});
route("/compte/commandes/:id", (app, { id }) => { if (requireCustomer(app)) return trackingPage(app, () => api(`/api/me/orders/${encodeURIComponent(id)}`)); });
route("/compte/favoris", async (app) => {
  if (!requireCustomer(app)) return;
  const [{ favorites }, menu] = await Promise.all([api("/api/me/favorites"), getMenu()]);
  const list = favorites.map((id) => menu.products.find((p) => p.id === id)).filter(Boolean);
  app.innerHTML = accountShell("/compte/favoris", list.length ? `<div class="grid cols-3" id="fav-list">${list.map((p) => productCard(p)).join("")}</div>` : emptyState("—", "", `<a class="btn" href="/menu">${esc(t("nav.menu"))}</a>`));
  if (list.length) { bindProductCards($("#fav-list")); enhance(app); }
});
route("/compte/preferences", async (app) => {
  if (!requireCustomer(app)) return;
  const [{ profile: p }, { addresses }] = await Promise.all([api("/api/account/profile"), api("/api/account/addresses")]);
  app.innerHTML = accountShell("/compte/preferences", `<div class="grid cols-2" style="align-items:start">
    <form id="pf" class="card"><h3>${esc(t("acc.prefs"))}</h3><div class="form-grid">
      <div class="field"><label>${esc(t("acc.firstName"))}</label><input name="firstName" value="${esc(p.firstName)}"></div>
      <div class="field"><label>${esc(t("acc.lastName"))}</label><input name="lastName" value="${esc(p.lastName)}"></div>
      <div class="field"><label>${esc(t("co.phone"))}</label><input name="phone" type="tel" value="${esc(p.phone || "")}"></div>
      <div class="field"><label>${esc(t("acc.birthday"))}</label><input name="birthday" placeholder="07-14" value="${esc(p.birthday || "")}" pattern="(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])"></div>
      <div class="field"><label>Langue / Language / اللغة</label><select name="locale">${["fr", "en", "ar"].map((l) => `<option value="${l}" ${p.locale === l ? "selected" : ""}>${l.toUpperCase()}</option>`).join("")}</select></div></div>
      <label class="check"><input type="checkbox" name="marketingEmail" ${p.marketingEmail ? "checked" : ""}> <span>${esc(t("acc.marketingEmail"))}</span></label>
      <label class="check" style="margin:10px 0 16px"><input type="checkbox" name="marketingSms" ${p.marketingSms ? "checked" : ""}> <span>${esc(t("acc.marketingSms"))}</span></label>
      <button class="btn btn-primary">${esc(t("acc.save"))}</button></form>
    <div class="stack">
      <div class="card"><h3>${esc(t("acc.addresses"))}</h3>${addresses.map((a) => `<div class="row between" style="padding:6px 0;border-bottom:1px solid var(--line-soft)"><span>${esc(`${a.label ? a.label + " · " : ""}${a.streetNumber} ${a.street}${a.apartment ? " #" + a.apartment : ""}, ${a.city} ${a.postalCode}`)}</span><button class="btn btn-ghost btn-sm" data-deladdr="${esc(a.id)}">✕</button></div>`).join("") || `<p class="muted">—</p>`}
        <form id="af" style="margin-top:14px"><div class="form-grid"><div class="field"><label>Libellé</label><input name="label" data-type="opt" placeholder="Maison"></div><div class="field"><label>${esc(t("co.streetNumber"))}</label><input name="streetNumber" required></div>
          <div class="field"><label>${esc(t("co.street"))}</label><input name="street" required></div><div class="field"><label>${esc(t("co.apartment"))}</label><input name="apartment" data-type="opt"></div>
          <div class="field"><label>${esc(t("co.city"))}</label><input name="city" value="Montréal" required></div><div class="field"><label>${esc(t("co.postal"))}</label><input name="postalCode" required></div></div>
          <button class="btn btn-sm">${esc(t("acc.addAddress"))}</button></form></div>
      <form id="cpf" class="card"><h3>${esc(t("acc.changePassword"))}</h3><div class="field"><label>${esc(t("acc.current"))}</label><input type="password" name="currentPassword" autocomplete="current-password" required></div>
        <div class="field"><label>${esc(t("acc.reset"))}</label><input type="password" name="newPassword" autocomplete="new-password" minlength="10" required><div class="hint">${esc(t("acc.passwordRules"))}</div></div><button class="btn btn-sm">${esc(t("acc.save"))}</button></form>
      <div class="card">${p.deletionRequestedAt ? `<p class="alert warn">Suppression demandée le ${dateTime(p.deletionRequestedAt)}.</p>` : `<button class="btn btn-danger btn-sm" id="del-acc">${esc(t("acc.delete"))}</button>`}</div>
    </div></div>`);
  $("#pf").addEventListener("submit", (e) => { e.preventDefault(); const f = formData(e.target); busy(e.submitter, async () => { await api("/api/account/profile", { method: "PATCH", body: { ...f, phone: f.phone || null, birthday: f.birthday || null } }); toast("✓"); }); });
  $("#af").addEventListener("submit", (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/account/addresses", { method: "POST", body: formData(e.target) }); navigate("/compte/preferences", true); }); });
  $("#cpf").addEventListener("submit", (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/auth/password/change", { method: "POST", body: formData(e.target) }); toast("✓"); e.target.reset(); }); });
  app.addEventListener("click", (e) => { const d = e.target.closest("[data-deladdr]"); if (d) busy(d, async () => { await api(`/api/account/addresses/${d.dataset.deladdr}`, { method: "DELETE" }); navigate("/compte/preferences", true); }); });
  $("#del-acc")?.addEventListener("click", (e) => { if (confirm(t("acc.deleteConfirm"))) busy(e.currentTarget, async () => { await api("/api/account/delete-request", { method: "POST", body: {} }); navigate("/compte/preferences", true); }); });
});

/* ------------------------------------------------------------------ Avis, contact, pages d'information */
route("/avis", async (app) => {
  const r = await api("/api/reviews");
  app.innerHTML = `<section class="section container" style="padding-top:30px"><h1>${esc(t("rev.title"))}</h1><p class="muted">${esc(t("rev.lead"))}</p>
    ${r.count ? `<p class="display gold-text" style="font-size:1.6rem">${esc(t("rev.average", { avg: r.average, n: r.count }))}</p><div class="grid cols-3">${r.reviews.map(reviewCard).join("")}</div>` : emptyState(t("rev.none"))}</section>`;
  enhance(app);
});
export function hoursTable() {
  const h = state.store.hours;
  if (!state.store.hoursConfigured || !h) return `<p class="muted">${esc(t("status.hoursSoon"))}</p>`;
  const list = h.some((x) => x.service === "restaurant") ? h.filter((x) => x.service === "restaurant") : h.filter((x) => x.service === "pickup");
  return `<table>${[1, 2, 3, 4, 5, 6, 0].map((d) => { const hs = list.filter((x) => x.weekday === d); return `<tr><td>${esc(t(`day.${d}`))}</td><td style="text-align:end">${hs.length ? hs.map((x) => `${x.opens}–${x.closes}`).join(", ") : esc(t("day.closed"))}</td></tr>`; }).join("")}</table>`;
}
/** Boutons Google Maps et Apple Plans (liens publics, aucune clé). `q` est « lat,lng » ou une adresse déjà encodée. */
function mapButtons(q, pin = false) {
  const g = pin ? `https://www.google.com/maps/search/?api=1&query=${q}` : `https://www.google.com/maps/dir/?api=1&destination=${q}`;
  const a = pin ? `https://maps.apple.com/?q=${q}` : `https://maps.apple.com/?daddr=${q}`;
  return `<div class="row" style="gap:8px;flex-wrap:wrap"><a class="btn btn-sm" target="_blank" rel="noopener" href="${g}">Google Maps</a><a class="btn btn-sm" target="_blank" rel="noopener" href="${a}">Apple Plans</a></div>`;
}
route("/contact", async (app) => {
  const s = state.store;
  app.innerHTML = `<section class="section container" style="padding-top:30px"><h1>${esc(t("ct.title"))}</h1><div class="grid cols-2" style="align-items:start">
    <div class="stack"><div class="card"><h3>${esc(t("ct.address"))}</h3><p>${esc(s.address.line)}<br>${esc(s.address.city)}, ${esc(s.address.province)} ${esc(s.address.postalCode || "")}</p>
      ${s.identity.phone ? `<p><a href="tel:${esc(s.identity.phone)}">${esc(s.identity.phone)}</a></p>` : ""}${s.identity.email ? `<p><a href="mailto:${esc(s.identity.email)}">${esc(s.identity.email)}</a></p>` : ""}
      ${mapButtons(s.address.lat != null ? `${s.address.lat},${s.address.lng}` : encodeURIComponent(`${s.address.line}, ${s.address.city}, ${s.address.province} ${s.address.postalCode || ""}`))}</div>
      <div class="card"><h3>${esc(t("ct.hours"))}</h3>${hoursTable()}</div></div>
    <form id="cf" class="card"><div class="form-grid"><div class="field"><label>${esc(t("co.name"))}</label><input name="name" required></div><div class="field"><label>${esc(t("co.email"))}</label><input name="email" type="email" required></div>
      <div class="field"><label>${esc(t("co.phone"))} (${esc(t("common.optional"))})</label><input name="phone" type="tel" data-type="opt"></div><div class="field"><label>${esc(t("ct.subject"))}</label><input name="subject" required></div></div>
      <div class="field"><label>${esc(t("ct.message"))}</label><textarea name="message" minlength="10" required></textarea></div><div id="c-ts"></div><button class="btn btn-primary">${esc(t("ct.send"))}</button></form></div></section>`;
  const ts = await mountTurnstile($("#c-ts"));
  $("#cf").addEventListener("submit", (e) => { e.preventDefault(); busy(e.submitter, async () => { await api("/api/contact", { method: "POST", body: { ...formData(e.target), turnstileToken: ts() } }); e.target.innerHTML = `<p class="alert ok">${esc(t("ct.sent"))}</p>`; }); });
});
/** Texte simple publié par le restaurant : paragraphes et titres « # ». Aucun HTML n'est interprété. */
function renderText(body) {
  return body.split(/\n{2,}/).map((block) => block.startsWith("# ") ? `<h2>${esc(block.slice(2))}</h2>` : block.startsWith("## ") ? `<h3>${esc(block.slice(3))}</h3>` : `<p>${esc(block).replace(/\n/g, "<br>")}</p>`).join("");
}
route("/page/:slug", async (app, { slug }) => {
  try {
    const { page } = await api(`/api/content/${encodeURIComponent(slug)}`);
    app.innerHTML = `<section class="section container" style="max-width:820px;padding-top:30px"><h1>${esc(loc(page, "title"))}</h1><div class="card">${renderText(loc(page, "body"))}</div>
      <p class="small muted">${dateTime(page.updatedAt, { dateStyle: "long" })}</p></section>`;
  } catch {
    app.innerHTML = `<section class="section container">${emptyState(t("page.unpublished"))}</section>`;
  }
});
route("/etat", async (app) => {
  const h = await fetch("/api/health").then((r) => r.json()).catch(() => null);
  const s = state.store;
  app.innerHTML = `<section class="section container" style="max-width:720px"><h1>${esc(t("ft.status"))}</h1><div class="card"><table>
    <tr><td>Site et base de données</td><td><span class="status ${h?.status === "ok" ? "ok" : "err"}">${h?.status === "ok" ? "OK" : "Indisponible"}</span></td></tr>
    <tr><td>${esc(t("co.delivery"))}</td><td><span class="status ${s.delivery.enabled && s.delivery.addressCheckAvailable ? "ok" : "warn"}">${s.delivery.enabled && s.delivery.addressCheckAvailable ? "OK" : "Indisponible"}</span></td></tr>
    <tr><td>${esc(t("co.card"))}</td><td><span class="status ${s.payments.card ? "ok" : "warn"}">${s.payments.card ? "OK" : "Non activé"}</span></td></tr>
    <tr><td>Commandes programmées</td><td><span class="status ${s.ordering.scheduledEnabled ? "ok" : "warn"}">${s.ordering.scheduledEnabled ? "OK" : "Non activé"}</span></td></tr>
    </table></div></section>`;
});

/* ------------------------------------------------------------------ Création du compte propriétaire (une seule fois) */
route("/installation", async (app) => {
  const st = await api("/api/setup/status");
  if (!st.needsSetup) {
    app.innerHTML = `<section class="section container" style="max-width:640px"><h1>Récupérer l'accès propriétaire</h1>
      <p>Le compte propriétaire existe déjà. <a href="/compte">Se connecter</a> si vous avez vos identifiants.</p>
      ${st.setupTokenConfigured ? "" : `<p class="alert err">Le secret SETUP_TOKEN n'est pas configuré dans Cloudflare. Ajoutez-le (Paramètres › Variables et secrets), puis rechargez cette page.</p>`}
      <form id="rec" class="card"><p class="small muted">Identifiants perdus ? Entrez la valeur du secret SETUP_TOKEN enregistré dans Cloudflare, puis le courriel et le nouveau mot de passe à utiliser. Toutes les sessions ouvertes du propriétaire seront fermées.</p>
        <div class="field"><label>Jeton d'installation (SETUP_TOKEN)</label><input name="setupToken" type="password" required></div>
        <div class="field"><label>Courriel de connexion</label><input name="email" type="email" autocomplete="username" required></div>
        <div class="field"><label>Nouveau mot de passe</label><input name="password" type="password" autocomplete="new-password" minlength="10" required><div class="hint">${esc(t("acc.passwordRules"))}</div></div>
        <button class="btn btn-gold btn-block">Récupérer l'accès</button></form></section>`;
    $("#rec").addEventListener("submit", (e) => { e.preventDefault(); const f = formData(e.target); busy(e.submitter, async () => {
      await api("/api/setup/recover", { method: "POST", body: f });
      await api("/api/auth/login", { method: "POST", body: { email: f.email, password: f.password } });
      await afterLogin();
    }); });
    return;
  }
  app.innerHTML = `<section class="section container" style="max-width:640px"><h1>Création du compte propriétaire</h1>
    ${st.setupTokenConfigured ? "" : `<p class="alert err">Le secret SETUP_TOKEN n'est pas configuré dans Cloudflare. Suivez INSTALLATION.md, étape « Secrets ».</p>`}
    <form id="own" class="card"><p class="small muted">Cette page ne fonctionne qu'une seule fois. Le jeton d'installation est la valeur que vous avez enregistrée comme secret SETUP_TOKEN.</p>
      <div class="field"><label>Jeton d'installation</label><input name="setupToken" type="password" required></div>
      <div class="form-grid"><div class="field"><label>Prénom</label><input name="firstName" required></div><div class="field"><label>Nom</label><input name="lastName" required></div></div>
      <div class="field"><label>Courriel</label><input name="email" type="email" autocomplete="username" required></div>
      <div class="field"><label>Téléphone (facultatif)</label><input name="phone" type="tel" data-type="opt"></div>
      <div class="field"><label>Mot de passe</label><input name="password" type="password" autocomplete="new-password" minlength="10" required><div class="hint">${esc(t("acc.passwordRules"))}</div></div>
      <button class="btn btn-gold btn-block">Créer le compte propriétaire</button></form></section>`;
  $("#own").addEventListener("submit", (e) => { e.preventDefault(); const f = formData(e.target); busy(e.submitter, async () => {
    await api("/api/setup/owner", { method: "POST", body: f });
    await api("/api/auth/login", { method: "POST", body: { email: f.email, password: f.password } });
    await afterLogin();
  }); });
});

export { cartCount };
