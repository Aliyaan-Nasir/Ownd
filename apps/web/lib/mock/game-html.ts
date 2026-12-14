/**
 * Stand-in games for mock mode: a small canvas toy per slug plus an inline copy of the pause shim's
 * protocol (ready, input every 5 s at most, frame every 2 s while visible, pause/resume, hello).
 * Served from <slug>.games.localhost by the dev server so the frame really is another origin.
 * The real games and shim are served by apps/gamehost.
 */
import { SHIM_PROTOCOL } from "@ownd/core";

const THEMES: Record<string, { bg: string; title: string }> = {
  "elevator-saga": { bg: "#0f1620", title: "Elevator Saga" },
  "cube-composer": { bg: "#16121f", title: "Cube Composer" },
  "lantern-drift": { bg: "#0b1324", title: "Lantern Drift" },
};

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

export function mockGameHtml(slug: string): string {
  const theme = THEMES[slug] ?? { bg: "#141018", title: slug.replace(/-/g, " ") };
  const kind = THEMES[slug] ? slug : "generic";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(theme.title)} (stand-in)</title>
<style>
html,body{margin:0;height:100%;background:${theme.bg};overflow:hidden;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif}
canvas{display:block;width:100vw;height:100vh;cursor:crosshair}
.tag{position:fixed;left:14px;bottom:12px;padding:5px 10px;border-radius:999px;background:rgba(0,0,0,.45);color:rgba(244,237,226,.72);font-size:12px;letter-spacing:.01em;pointer-events:none}
.hud{position:fixed;right:16px;top:14px;color:rgba(244,237,226,.75);font:600 13px ui-monospace,Menlo,monospace;pointer-events:none}
</style></head>
<body><canvas id="c"></canvas><div class="tag">Stand-in for ${escapeHtml(theme.title)} - mock mode</div><div class="hud" id="hud"></div>
<script>
(() => {
  // ---- shim protocol (${SHIM_PROTOCOL}) ----
  const PROTO = ${JSON.stringify(SHIM_PROTOCOL)};
  const anc = location.ancestorOrigins && location.ancestorOrigins.length ? location.ancestorOrigins[0] : null;
  let parentOrigin = anc || (document.referrer ? new URL(document.referrer).origin : "*");
  let paused = false, lastInput = 0;
  const post = (m) => { try { parent.postMessage(Object.assign({ proto: PROTO }, m), parentOrigin); } catch (e) {} };
  addEventListener("message", (e) => {
    if (e.source !== parent) return;
    if (parentOrigin !== "*" && e.origin !== parentOrigin) return;
    const d = e.data;
    if (!d || d.proto !== PROTO) return;
    if (d.type === "hello") post({ type: "ready", shim: "mock-1" });
    else if (d.type === "pause") paused = true;
    else if (d.type === "resume") paused = false;
  });
  const onInput = () => { const now = Date.now(); if (now - lastInput >= 5000) { lastInput = now; post({ type: "input" }); } };
  ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"].forEach((t) => addEventListener(t, onInput, { passive: true }));
  setInterval(() => { if (document.visibilityState === "visible") post({ type: "frame" }); }, 2000);
  window.__owndShim = { isPaused: () => paused };

  // ---- the toy ----
  const KIND = ${JSON.stringify(kind)};
  const cv = document.getElementById("c"), cx = cv.getContext("2d"), hud = document.getElementById("hud");
  let W = 0, H = 0, t = 0, last = performance.now(), score = 0;
  const fit = () => { const d = devicePixelRatio || 1; W = innerWidth; H = innerHeight; cv.width = W * d; cv.height = H * d; cx.setTransform(d, 0, 0, d, 0, 0); };
  addEventListener("resize", fit); fit();
  const rnd = (a, b) => a + Math.random() * (b - a);
  const cars = [0, 1, 2].map((i) => ({ x: i, y: rnd(0, 5), to: Math.floor(rnd(0, 6)) }));
  const people = [];
  const colors = ["#e76f51", "#f4a261", "#e9c46a", "#2a9d8f", "#4d8fd1"];
  const stacks = Array.from({ length: 6 }, () => Array.from({ length: 1 + Math.floor(rnd(0, 4)) }, () => colors[Math.floor(rnd(0, 5))]));
  const lanterns = Array.from({ length: 9 }, () => ({ x: rnd(0, 1), y: rnd(0.45, 0.9), s: rnd(0.6, 1.3), v: rnd(0.01, 0.03) }));
  const blobs = Array.from({ length: 7 }, () => ({ x: rnd(0, 1), y: rnd(0, 1), vx: rnd(-0.1, 0.1), vy: rnd(-0.1, 0.1), r: rnd(20, 60) }));

  // Where input lands, in the game's own CSS pixels: browser tests check taps and drags reach the right
  // spot through the play page's fit-to-screen scaling.
  const input = window.__owndInput = { taps: [], drags: [], size: null };
  let dragFrom = null;
  const at = (e) => ({ x: Math.round(e.clientX), y: Math.round(e.clientY) });
  addEventListener("pointerdown", (e) => { input.taps.push(at(e)); input.size = { width: innerWidth, height: innerHeight }; dragFrom = at(e); });
  addEventListener("pointerup", (e) => { const to = at(e); if (dragFrom && Math.hypot(to.x - dragFrom.x, to.y - dragFrom.y) > 8) input.drags.push({ from: dragFrom, to }); dragFrom = null; });

  addEventListener("pointerdown", (e) => {
    score += 1;
    if (KIND === "elevator-saga") { const floor = Math.max(0, Math.min(5, Math.floor((1 - e.clientY / H) * 6))); cars.sort((a, b) => Math.abs(a.y - floor) - Math.abs(b.y - floor))[0].to = floor; }
    else if (KIND === "cube-composer") { const s = stacks[Math.floor(rnd(0, stacks.length))]; s.reverse(); s.push(colors[Math.floor(rnd(0, 5))]); if (s.length > 5) s.shift(); }
    else if (KIND === "lantern-drift") lanterns.push({ x: e.clientX / W, y: e.clientY / H, s: rnd(0.8, 1.4), v: rnd(0.015, 0.03) });
    else blobs.push({ x: e.clientX / W, y: e.clientY / H, vx: rnd(-0.1, 0.1), vy: rnd(-0.1, 0.1), r: rnd(20, 50) });
  });

  function update(dt) {
    t += dt;
    if (KIND === "elevator-saga") {
      for (const c of cars) { const d = c.to - c.y; if (Math.abs(d) < 0.02) { c.y = c.to; if (Math.random() < 0.01) c.to = Math.floor(rnd(0, 6)); } else c.y += Math.sign(d) * Math.min(Math.abs(d), dt * 1.4); }
      if (Math.random() < dt * 0.8 && people.length < 14) people.push({ f: Math.floor(rnd(0, 6)), side: Math.random() < 0.5 ? 0 : 1, k: people.length });
      for (const c of cars) for (let i = people.length - 1; i >= 0; i--) if (Math.abs(c.y - people[i].f) < 0.05) { people.splice(i, 1); score += 1; }
    } else if (KIND === "lantern-drift") {
      for (const l of lanterns) { l.x += l.v * dt * 3; l.y += Math.sin(t * 0.8 + l.s * 5) * 0.0006; if (l.x > 1.1) l.x = -0.1; }
    } else if (KIND === "generic") {
      for (const b of blobs) { b.x += b.vx * dt; b.y += b.vy * dt; if (b.x < 0 || b.x > 1) b.vx *= -1; if (b.y < 0 || b.y > 1) b.vy *= -1; }
    }
  }

  function draw() {
    cx.clearRect(0, 0, W, H);
    if (KIND === "elevator-saga") {
      const left = W * 0.2, right = W * 0.8, fh = H / 6.4, base = H - 20;
      cx.strokeStyle = "#263445"; cx.lineWidth = 2;
      for (let f = 0; f <= 6; f++) { const y = base - f * fh; cx.beginPath(); cx.moveTo(left, y); cx.lineTo(right, y); cx.stroke(); }
      const shaftW = (right - left) / 7;
      cars.forEach((c, i) => {
        const x = left + shaftW * (2 + i * 1.5);
        cx.fillStyle = "#0b1118"; cx.fillRect(x, base - 6 * fh, shaftW, 6 * fh);
        cx.fillStyle = i === 1 ? "#7cc5bb" : "#f2b544"; const y = base - (c.y + 1) * fh + 6;
        cx.beginPath(); cx.roundRect(x + 6, y, shaftW - 12, fh - 12, 8); cx.fill();
      });
      cx.fillStyle = "#cfe7f3";
      people.forEach((p, i) => { const x = p.side ? right - 30 - (i % 4) * 22 : left + 20 + (i % 4) * 22; const y = base - p.f * fh - 18; cx.beginPath(); cx.arc(x, y, 7, 0, Math.PI * 2); cx.fill(); });
    } else if (KIND === "cube-composer") {
      const size = Math.min(W / 14, H / 9), gap = size * 0.15, x0 = W / 2 - (stacks.length * (size + gap)) / 2, base = H * 0.72;
      cx.strokeStyle = "#3a3149"; cx.lineWidth = 3; cx.beginPath(); cx.moveTo(x0 - 20, base + 6); cx.lineTo(x0 + stacks.length * (size + gap) + 10, base + 6); cx.stroke();
      stacks.forEach((s, i) => s.forEach((col, j) => { cx.fillStyle = col; const bob = Math.sin(t * 2 + i + j) * 2; cx.beginPath(); cx.roundRect(x0 + i * (size + gap), base - (j + 1) * (size + gap) + bob, size, size, size * 0.14); cx.fill(); }));
    } else if (KIND === "lantern-drift") {
      const g = cx.createLinearGradient(0, H * 0.5, 0, H); g.addColorStop(0, "#18294a"); g.addColorStop(1, "#0a1222"); cx.fillStyle = g; cx.fillRect(0, H * 0.5, W, H * 0.5);
      for (const l of lanterns) {
        const x = l.x * W, y = l.y * H, r = 46 * l.s;
        const glow = cx.createRadialGradient(x, y, 0, x, y, r * 2); glow.addColorStop(0, "rgba(255,216,144,.55)"); glow.addColorStop(1, "rgba(246,169,74,0)");
        cx.fillStyle = glow; cx.beginPath(); cx.arc(x, y, r * 2, 0, Math.PI * 2); cx.fill();
        cx.fillStyle = "#ffd27c"; cx.fillRect(x - r * 0.3, y - r * 0.35, r * 0.6, r * 0.7);
      }
    } else {
      for (const b of blobs) { cx.fillStyle = "rgba(242,181,68,.55)"; cx.beginPath(); cx.arc(b.x * W, b.y * H, b.r, 0, Math.PI * 2); cx.fill(); }
    }
    hud.textContent = (paused ? "paused  " : "") + "score " + score;
  }

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (!paused) update(dt);
    draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  post({ type: "ready", shim: "mock-1" });
})();
</script></body></html>`;
}
