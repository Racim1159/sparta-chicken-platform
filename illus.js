// Illustrations originales (SVG dessinés à la main pour Sparta Chicken) : elles remplacent les photos
// tant que le restaurant n'a pas téléversé les siennes. Aucune image externe, aucune photo inventée.
const INK = "#17120f";
const S = `stroke="${INK}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"`;

export const DRUMSTICK = `<svg viewBox="0 0 200 200" aria-hidden="true">
  <g ${S}>
    <path d="M62 140 34 168" stroke-width="26"/>
    <path d="M62 140 34 168" stroke="#fff7ec" stroke-width="14"/>
    <circle cx="25" cy="164" r="12" fill="#fff7ec"/><circle cx="38" cy="177" r="12" fill="#fff7ec"/>
    <path d="M34 168 44 158" stroke="#fff7ec" stroke-width="14"/>
    <path d="M66 152c-30-22-24-78 22-106 18-11 37-17 56-14 30 5 46 33 37 66-8 29-31 48-58 58-22 8-43 8-57-4Z" fill="#e8891a"/>
    <path d="M86 128c-14-16-8-50 20-70 16-11 34-14 48-8" fill="none" stroke="#ffc35a" stroke-width="9"/>
  </g>
  <g fill="#b85c0b"><circle cx="120" cy="70" r="5"/><circle cx="150" cy="96" r="6"/><circle cx="104" cy="112" r="4"/><circle cx="134" cy="128" r="5"/><circle cx="160" cy="64" r="4"/><circle cx="92" cy="86" r="3.5"/></g>
</svg>`;

export const FRIES = `<svg viewBox="0 0 200 200" aria-hidden="true">
  <g ${S}>
    <g fill="#e9c46a"><rect x="58" y="34" width="16" height="78" rx="3" transform="rotate(-10 66 73)"/><rect x="82" y="24" width="16" height="88" rx="3"/><rect x="104" y="28" width="16" height="84" rx="3" transform="rotate(6 112 70)"/><rect x="124" y="38" width="16" height="74" rx="3" transform="rotate(14 132 75)"/><rect x="94" y="44" width="16" height="70" rx="3" transform="rotate(-4 102 79)"/></g>
    <path d="M46 92h108l-14 86H60Z" fill="#7a2533"/>
    <path d="M46 92c18 16 36 16 54 0 18 16 36 16 54 0" fill="#7a2533"/>
  </g>
  <path d="M84 132l16 14 16-14" fill="none" stroke="#fff7ec" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

export const DRINK = `<svg viewBox="0 0 200 200" aria-hidden="true">
  <g ${S}>
    <path d="M118 16 106 66" fill="none" stroke-width="12"/><path d="M118 16 106 66" stroke="#1e7f4e" stroke-width="5"/>
    <path d="M52 66h96l-12 116H64Z" fill="#fff7ec"/>
    <path d="M56 104h88l-6 54H62Z" fill="#7a2533"/>
    <rect x="44" y="54" width="112" height="18" rx="9" fill="#17120f"/>
  </g>
  <circle cx="100" cy="131" r="13" fill="#d6b26f" stroke="${INK}" stroke-width="4"/>
</svg>`;

export const SAUCE = `<svg viewBox="0 0 200 200" aria-hidden="true">
  <g ${S}>
    <path d="M40 96h120l-14 70c-2 8-8 12-16 12H70c-8 0-14-4-16-12Z" fill="#fff7ec"/>
    <ellipse cx="100" cy="96" rx="60" ry="16" fill="#7a2533"/>
    <path d="M70 90c12 6 22-8 34-2s22 4 30-2" fill="none" stroke="#b8505d" stroke-width="6"/>
  </g>
  <path d="M60 128h80" stroke="#d6b26f" stroke-width="10" stroke-linecap="round"/>
</svg>`;

export const BOWL = `<svg viewBox="0 0 200 200" aria-hidden="true">
  <g ${S}>
    <path d="M70 92c-2-26 18-46 40-44 18 2 30 18 28 40" fill="#e8891a"/>
    <circle cx="74" cy="88" r="18" fill="#6fbf4a"/><circle cx="130" cy="84" r="16" fill="#7a2533"/>
    <path d="M28 96h144c0 44-32 76-72 76S28 140 28 96Z" fill="#d6b26f"/>
  </g>
  <path d="M54 124c14 14 30 20 46 20" fill="none" stroke="#fff7ec" stroke-width="7" stroke-linecap="round"/>
</svg>`;

/** Choisit l'illustration selon la catégorie ou le nom du plat (frites, boissons, sauces, salades…). */
export function illustrationFor(text = "") {
  const s = text.toLowerCase();
  if (/frite|fries|poutine|بطاط/.test(s)) return FRIES;
  if (/boisson|drink|soda|jus|juice|eau|water|café|coffee|thé|tea|مشروب|عصير/.test(s)) return DRINK;
  if (/sauce|dip|trempette|صلص/.test(s)) return SAUCE;
  if (/salade|salad|bol|bowl|riz|rice|assiette|plate|سلط|طبق|أرز/.test(s)) return BOWL;
  return DRUMSTICK;
}

/** Rayons de soleil du héros (alternance rouge / crème). */
export function rays(n = 18) {
  const parts = [];
  for (let i = 0; i < n; i++) {
    const a1 = (i / n) * Math.PI * 2, a2 = ((i + 0.5) / n) * Math.PI * 2;
    const p = (a) => `${(100 + Math.cos(a) * 100).toFixed(1)},${(100 + Math.sin(a) * 100).toFixed(1)}`;
    parts.push(`<polygon points="100,100 ${p(a1)} ${p(a2)}" fill="${i % 2 ? "#c9cdd3" : "#d6b26f"}" opacity="${i % 2 ? 0.75 : 0.6}"/>`);
  }
  return `<svg class="rays" viewBox="0 0 200 200" aria-hidden="true">${parts.join("")}</svg>`;
}

/** Petites icônes des tuiles d'options. */
export const TILE_ICONS = {
  order: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 7h12l-1 13H7L6 7Z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg>`,
  delivery: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="17" r="2.5"/><circle cx="18" cy="17" r="2.5"/><path d="M8.5 17h7M3 12h9l2-5h3l3 6v4"/></svg>`,
  pickup: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10 5.5 4h13L20 10"/><path d="M4 10h16v10H4Z"/><path d="M9 20v-5h6v5"/></svg>`,
  schedule: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
  table: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h18M5 9v11M19 9v11M8 4v5M16 4v5"/></svg>`,
  group: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20c.8-3.5 3.2-5 6-5s5.2 1.5 6 5M15 15c2.6 0 4.6 1.3 5.5 4"/></svg>`,
  rewards: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z"/></svg>`,
  track: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/></svg>`,
  nutrition: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 3c-4 4-6 7.5-6 11a6 6 0 0 0 12 0c0-3.5-2-7-6-11Z"/><path d="M12 11v7"/></svg>`,
  card: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 10h18M7 15h3"/></svg>`,
  reviews: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M4 5h16v11H9l-5 4Z"/><path d="M8 9.5h8M8 12.5h5"/></svg>`,
  lang: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/></svg>`,
  arrow: `<svg class="arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
};

/** Anneau de texte qui tourne autour du héros (texte réel : nom, ville, halal). */
export function ring(text) {
  const t = String(text).replace(/[<>&"]/g, "");
  return `<svg class="ring" viewBox="0 0 200 200" aria-hidden="true"><defs><path id="ringPath" d="M100,100 m-90,0 a90,90 0 1,1 180,0 a90,90 0 1,1 -180,0"/></defs>
    <text class="ring-text"><textPath href="#ringPath" textLength="562" lengthAdjust="spacingAndGlyphs">${t}</textPath></text></svg>`;
}

/** Vapeur au-dessus du plat (animation douce, désactivée si mouvement réduit). */
export const STEAM = `<svg class="steam" viewBox="0 0 120 80" aria-hidden="true" fill="none" stroke-linecap="round" stroke-width="6">
  <path d="M30 74c-12-14 12-22 0-36s10-22 0-34"/><path d="M60 74c-12-14 12-22 0-36s10-22 0-34"/><path d="M90 74c-12-14 12-22 0-36s10-22 0-34"/></svg>`;

/** Frise grecque (méandre), motif spartiate. */
export const MEANDER = `<div class="meander" aria-hidden="true"></div>`;
