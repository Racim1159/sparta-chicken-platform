// Ambiance : étoiles scintillantes et braises dorées et rouges qui montent lentement.
// Désactivé si l'utilisateur préfère réduire les animations, mis en pause quand l'onglet est caché.
const reduce = matchMedia("(prefers-reduced-motion: reduce)");

export function startFx() {
  const canvas = document.getElementById("fx");
  if (!canvas || reduce.matches) return;
  const ctx = canvas.getContext("2d");
  let w = 0, h = 0, dpr = 1, raf = 0;
  let stars = [], embers = [];
  const rand = (a, b) => a + Math.random() * (b - a);

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const area = (w * h) / 10000;
    stars = Array.from({ length: Math.min(160, Math.round(area * 1.1)) }, () => ({ x: rand(0, w), y: rand(0, h), r: rand(0.3, 1.3), p: rand(0, Math.PI * 2), s: rand(0.004, 0.02) }));
    embers = Array.from({ length: Math.min(46, Math.round(area * 0.35)) }, spawnEmber);
  }
  function spawnEmber() {
    const gold = Math.random() < 0.6;
    return { x: rand(0, w), y: rand(h * 0.4, h + 40), r: rand(0.8, 2.4), vy: rand(0.15, 0.55), vx: rand(-0.15, 0.15), life: rand(0.4, 1), hue: gold ? [241, 210, 122] : [236, 28, 61] };
  }
  function frame() {
    ctx.clearRect(0, 0, w, h);
    for (const s of stars) {
      s.p += s.s;
      const a = 0.25 + Math.sin(s.p) * 0.25 + 0.25;
      ctx.fillStyle = `rgba(238,240,244,${a})`;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2); ctx.fill();
    }
    for (const e of embers) {
      e.y -= e.vy; e.x += e.vx + Math.sin(e.y / 40) * 0.1; e.life -= 0.0012;
      if (e.y < -10 || e.life <= 0) Object.assign(e, spawnEmber(), { y: h + 10 });
      const g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, e.r * 4);
      g.addColorStop(0, `rgba(${e.hue.join(",")},${0.55 * e.life})`);
      g.addColorStop(1, `rgba(${e.hue.join(",")},0)`);
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(e.x, e.y, e.r * 4, 0, Math.PI * 2); ctx.fill();
    }
    raf = requestAnimationFrame(frame);
  }
  resize();
  addEventListener("resize", resize);
  document.addEventListener("visibilitychange", () => { cancelAnimationFrame(raf); if (!document.hidden) raf = requestAnimationFrame(frame); });
  reduce.addEventListener?.("change", () => { if (reduce.matches) { cancelAnimationFrame(raf); ctx.clearRect(0, 0, w, h); } });
  raf = requestAnimationFrame(frame);
}

/** Apparitions au défilement et reflet lumineux qui suit le pointeur sur les cartes. */
let observer;
export function enhance(root = document) {
  if (!observer && "IntersectionObserver" in window) {
    observer = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting) { en.target.classList.add("in"); observer.unobserve(en.target); }
    }, { rootMargin: "0px 0px -8% 0px" });
  }
  root.querySelectorAll(".reveal:not(.in)").forEach((el) => (observer ? observer.observe(el) : el.classList.add("in")));
}
document.addEventListener("pointermove", (e) => {
  const card = e.target.closest?.(".card.glow");
  if (!card) return;
  const r = card.getBoundingClientRect();
  card.style.setProperty("--mx", `${e.clientX - r.left}px`);
  card.style.setProperty("--my", `${e.clientY - r.top}px`);
}, { passive: true });
