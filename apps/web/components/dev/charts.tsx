"use client";

/**
 * Hand-rolled SVG charts for the developer dashboard. One axis per chart, hairline grids, thin marks
 * with 4 px rounded data ends, 2 px surface gaps, values in text inks (never the series colour),
 * a hover and keyboard readout, and a table view for every chart.
 * Series A is deep gold and series B dark grey (3:1 against each other and against white); every bar
 * value also names its series, so nothing depends on colour alone.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ui } from "../ui";
import c from "./charts.module.css";

type Series = "a" | "b";
const FILL: Record<Series, string | undefined> = { a: c.fillA, b: c.fillB };

function useWidth(fallback = 640): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width) setW(Math.max(220, Math.round(width)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Clean axis ticks (1, 2, 5 x 10^n) from 0 to at least `max`. */
export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const top = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

function fmtCount(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 100) / 10}K` : n.toLocaleString("en-US");
}

/** Bar with a 4 px rounded data end and a square baseline end. */
function hBar(x0: number, x1: number, y: number, h: number, r = 4): string {
  const w = Math.max(0, x1 - x0);
  const rr = Math.min(r, w, h / 2);
  return `M${x0} ${y}H${x0 + w - rr}Q${x0 + w} ${y} ${x0 + w} ${y + rr}V${y + h - rr}Q${x0 + w} ${y + h} ${x0 + w - rr} ${y + h}H${x0}Z`;
}

function vBar(x: number, w: number, yTop: number, yBase: number, r = 4): string {
  const h = Math.max(0, yBase - yTop);
  const rr = Math.min(r, h, w / 2);
  return `M${x} ${yBase}V${yTop + rr}Q${x} ${yTop} ${x + rr} ${yTop}H${x + w - rr}Q${x + w} ${yTop} ${x + w} ${yTop + rr}V${yBase}Z`;
}

export function ChartCard({
  title,
  sub,
  legend,
  table,
  children,
  testId,
}: {
  title: string;
  sub?: ReactNode;
  legend?: ReactNode;
  table: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  const id = useId();
  return (
    <figure className={`${ui.panel} ${c.card}`} aria-labelledby={id} data-testid={testId}>
      <div className={c.head}>
        <figcaption>
          <h2 id={id} className={ui.panelTitle}>
            {title}
          </h2>
          {sub && <p className={c.sub}>{sub}</p>}
        </figcaption>
        <button type="button" className={c.toggle} aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
          {asTable ? "Chart" : "Table"}
        </button>
      </div>
      {legend}
      {asTable ? <div className={c.tableWrap}>{table}</div> : children}
    </figure>
  );
}

export function Legend({ items }: { items: { label: string; series: Series }[] }) {
  return (
    <ul className={c.legend}>
      {items.map((i) => (
        <li key={i.label} className={c.legendItem}>
          <span className={`${c.swatch} ${FILL[i.series]}`} aria-hidden="true" />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- drop-off

export function DropOffChart({ data, freeMinutes, minutesToOwn, readOnly = false }: { data: { minute: number; players: number }[]; freeMinutes: number; minutesToOwn: number; readOnly?: boolean }) {
  const [ref, width] = useWidth();
  const fade = `${useId().replace(/:/g, "")}-fade`;
  const [active, setActive] = useState<number | null>(null);
  const H = 248;
  const m = { top: 26, right: 14, bottom: 30, left: 44 };
  const pw = Math.max(10, width - m.left - m.right);
  const ph = H - m.top - m.bottom;
  const maxMinute = Math.max(minutesToOwn, data.at(-1)?.minute ?? 1, 1);
  const maxPlayers = Math.max(1, ...data.map((d) => d.players));
  const ticks = niceTicks(maxPlayers, 4);
  const top = ticks.at(-1) ?? maxPlayers;
  const x = (min: number) => m.left + (min / maxMinute) * pw;
  const y = (v: number) => m.top + ph - (v / top) * ph;
  const empty = data.every((d) => d.players === 0);

  if (empty) return <div className={c.emptyPlot}>No plays yet. The curve appears as soon as players start {readOnly ? "this" : "your"} game.</div>;

  const line = data.map((d, i) => `${i ? "L" : "M"}${x(d.minute).toFixed(1)} ${y(d.players).toFixed(1)}`).join("");
  const area = `${line}L${x(data.at(-1)?.minute ?? 0).toFixed(1)} ${y(0)}L${x(data[0]?.minute ?? 0).toFixed(1)} ${y(0)}Z`;
  const xTicks = niceTicks(maxMinute, width < 480 ? 3 : 6).filter((t) => t <= maxMinute);
  const at = active !== null ? data[active] : null;
  const atFree = data.find((d) => d.minute === freeMinutes)?.players ?? 0;
  const atOwn = data.find((d) => d.minute === minutesToOwn)?.players ?? 0;
  const label = `Players still playing by minute: ${data[0]?.players ?? 0} at the start, ${atFree} at minute ${freeMinutes} when the free minutes end, ${atOwn} at minute ${minutesToOwn} when they own it.`;

  const pick = (clientX: number, rect: DOMRect) => {
    const min = ((clientX - rect.left - m.left) / pw) * maxMinute;
    let best = 0;
    for (let i = 0; i < data.length; i++) if (Math.abs((data[i]?.minute ?? 0) - min) < Math.abs((data[best]?.minute ?? 0) - min)) best = i;
    setActive(best);
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    const last = data.length - 1;
    const cur = active ?? -1;
    const next = e.key === "ArrowRight" ? Math.min(last, cur + 1) : e.key === "ArrowLeft" ? Math.max(0, cur < 0 ? 0 : cur - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (e.key === "Escape") setActive(null);
    if (next !== null) {
      e.preventDefault();
      setActive(next);
    }
  };
  const freeX = x(freeMinutes);
  const ownX = x(minutesToOwn);
  const close = ownX - freeX < 150;

  return (
    <div ref={ref} className={c.plot}>
      <svg width={width} height={H} role="img" aria-label={label} tabIndex={0} onKeyDown={onKey} onBlur={() => setActive(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line className={t === 0 ? c.axisLine : c.gridLine} x1={m.left} x2={m.left + pw} y1={Math.round(y(t)) + 0.5} y2={Math.round(y(t)) + 0.5} />
            <text className={c.tick} x={m.left - 8} y={y(t)} dy="0.32em" textAnchor="end">
              {fmtCount(t)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t} className={c.tick} x={x(t)} y={H - 10} textAnchor="middle">
            {t === 0 ? "0 min" : t}
          </text>
        ))}
        <defs>
          <linearGradient id={fade} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" className={c.fadeTop} />
            <stop offset="100%" className={c.fadeBottom} />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#${fade})`} />
        <path d={line} className={c.line} />
        <line className={c.refLine} x1={Math.round(freeX) + 0.5} x2={Math.round(freeX) + 0.5} y1={m.top - 8} y2={m.top + ph} />
        <text className={c.tick} x={freeX + 6} y={m.top - 12}>
          Free minutes end
        </text>
        {minutesToOwn <= maxMinute && (
          <>
            <line className={c.refLine} x1={Math.round(ownX) + 0.5} x2={Math.round(ownX) + 0.5} y1={m.top - 8} y2={m.top + ph} />
            <text className={c.tick} x={close ? ownX - 6 : ownX - 6} y={close ? m.top + 12 : m.top - 12} textAnchor="end">
              Owned at {minutesToOwn} min
            </text>
          </>
        )}
        {at && (
          <>
            <line className={c.crosshair} x1={Math.round(x(at.minute)) + 0.5} x2={Math.round(x(at.minute)) + 0.5} y1={m.top} y2={m.top + ph} />
            <circle cx={x(at.minute)} cy={y(at.players)} r={4} className={c.dot} />
          </>
        )}
        <rect
          x={m.left}
          y={m.top}
          width={pw}
          height={ph}
          fill="transparent"
          onPointerMove={(e) => pick(e.clientX, (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect())}
          onPointerLeave={() => setActive(null)}
        />
      </svg>
      {at && (
        <div className={c.tooltip} style={{ left: Math.min(Math.max(x(at.minute), 80), width - 80), top: y(at.players) }} role="status">
          <div className={c.tooltipTitle}>Minute {at.minute}</div>
          <div className={c.tooltipRow}>
            <span className={`${c.lineKey} ${c.fillA}`} />
            <strong>{at.players.toLocaleString("en-US")}</strong> still playing
          </div>
        </div>
      )}
    </div>
  );
}

export function DropOffTable({ data }: { data: { minute: number; players: number }[] }) {
  return (
    <table className={c.table}>
      <thead>
        <tr>
          <th scope="col">Minute</th>
          <th scope="col">Players still playing</th>
        </tr>
      </thead>
      <tbody>
        {data.map((d) => (
          <tr key={d.minute}>
            <td>{d.minute}</td>
            <td>{d.players.toLocaleString("en-US")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------- funnel

export interface FunnelRow {
  stage: string;
  label: string;
  a: number;
  b: number;
}

export function FunnelChart({ rows }: { rows: FunnelRow[] }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<{ row: number; arm: "a" | "b" } | null>(null);
  const narrow = width < 480;
  const labelW = narrow ? 112 : 150;
  const tipW = narrow ? 88 : 112;
  const barH = 12;
  const gap = 2;
  const groupGap = 18;
  const top = 4;
  const H = top + rows.length * (barH * 2 + gap + groupGap);
  const pw = Math.max(20, width - labelW - tipW);
  const openedA = rows[0]?.a || 1;
  const openedB = rows[0]?.b || 1;
  const max = Math.max(1, ...rows.flatMap((r) => [r.a, r.b]));
  const x = (v: number) => labelW + (v / max) * pw;
  const pct = (v: number, base: number) => `${Math.round((v / base) * 100)}%`;
  const at = active ? rows[active.row] : null;
  const label = `Funnel by game page headline: ${rows.map((r) => `${r.label} A ${r.a}, B ${r.b}`).join("; ")}.`;

  return (
    <div ref={ref} className={`${c.plot} ${active ? c.dim : ""}`}>
      <svg width={width} height={H} role="img" aria-label={label}>
        <line className={c.axisLine} x1={labelW + 0.5} x2={labelW + 0.5} y1={0} y2={H - groupGap + 4} />
        {rows.map((r, i) => {
          const gy = top + i * (barH * 2 + gap + groupGap);
          return (
            <g key={r.stage}>
              <text className={c.label} x={0} y={gy + barH + gap / 2} dy="0.32em">
                {r.label}
              </text>
              {(["a", "b"] as const).map((arm, k) => {
                const v = r[arm];
                const by = gy + k * (barH + gap);
                const isActive = active?.row === i && active.arm === arm;
                return (
                  <g key={arm}>
                    <path className={`${c.bar} ${FILL[arm]} ${isActive ? c.barActive : ""}`} d={hBar(labelW + 1, Math.max(labelW + 2, x(v)), by, barH)} />
                    <text className={c.tick} x={x(v) + 6} y={by + barH / 2} dy="0.32em">
                      {arm.toUpperCase()} {fmtCount(v)} ({pct(v, arm === "a" ? openedA : openedB)})
                    </text>
                    <rect
                      className={c.barHit}
                      x={labelW}
                      y={by - 1}
                      width={pw + tipW}
                      height={barH + gap}
                      onPointerEnter={() => setActive({ row: i, arm })}
                      onPointerLeave={() => setActive(null)}
                    />
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
      {at && active && (
        <div className={c.tooltip} style={{ left: Math.min(Math.max(x(at[active.arm]), 90), width - 90), top: top + active.row * (barH * 2 + gap + groupGap) + (active.arm === "b" ? barH + gap : 0) }} role="status">
          <div className={c.tooltipTitle}>
            {at.label} - copy {active.arm.toUpperCase()}
          </div>
          <div className={c.tooltipRow}>
            <span className={`${c.lineKey} ${FILL[active.arm]}`} />
            <strong>{at[active.arm].toLocaleString("en-US")}</strong> visitors, {pct(at[active.arm], active.arm === "a" ? openedA : openedB)} of opened
          </div>
        </div>
      )}
    </div>
  );
}

export function FunnelTable({ rows }: { rows: FunnelRow[] }) {
  const oa = rows[0]?.a || 1;
  const ob = rows[0]?.b || 1;
  return (
    <table className={c.table}>
      <thead>
        <tr>
          <th scope="col">Stage</th>
          <th scope="col">Copy A</th>
          <th scope="col">A, of opened</th>
          <th scope="col">Copy B</th>
          <th scope="col">B, of opened</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.stage}>
            <td>{r.label}</td>
            <td>{r.a.toLocaleString("en-US")}</td>
            <td>{Math.round((r.a / oa) * 100)}%</td>
            <td>{r.b.toLocaleString("en-US")}</td>
            <td>{Math.round((r.b / ob) * 100)}%</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------- revenue vs ads

/** `label` names the Ownd row: "Ownd, to you" for the owner. */
export function RevenueCompare({ label: owndLabel, owndDollars, adsLow, adsHigh }: { label: string; owndDollars: number; adsLow: number; adsHigh: number }) {
  const [ref, width] = useWidth();
  const labelW = width < 480 ? 92 : 120;
  const tipW = 70;
  const H = 104;
  const barH = 20;
  const pw = Math.max(20, width - labelW - tipW);
  const ticks = niceTicks(Math.max(owndDollars, adsHigh), width < 480 ? 3 : 5);
  const top = ticks.at(-1) ?? Math.max(owndDollars, adsHigh, 1);
  const x = (v: number) => labelW + (v / top) * pw;
  const fmt = (v: number) => `$${v >= 100 ? Math.round(v) : v.toFixed(2).replace(/\.00$/, "")}`;
  const rowY = [8, 44];
  const label = `Revenue per 1,000 minutes: ${fmt(owndDollars)} on Ownd against ${fmt(adsLow)} to ${fmt(adsHigh)} from ads.`;
  return (
    <div ref={ref} className={c.plot}>
      <svg width={width} height={H} role="img" aria-label={label}>
        {ticks.map((t) => (
          <g key={t}>
            <line className={t === 0 ? c.axisLine : c.gridLine} x1={Math.round(x(t)) + 0.5} x2={Math.round(x(t)) + 0.5} y1={0} y2={78} />
            <text className={c.tick} x={x(t)} y={H - 6} textAnchor="middle">
              {fmt(t)}
            </text>
          </g>
        ))}
        <text className={c.labelStrong} x={0} y={(rowY[0] ?? 0) + barH / 2} dy="0.32em">
          {owndLabel}
        </text>
        <path d={hBar(x(0) + 1, Math.max(x(0) + 2, x(owndDollars)), rowY[0] ?? 0, barH)} className={c.fillA} />
        <text className={c.labelStrong} x={x(owndDollars) + 8} y={(rowY[0] ?? 0) + barH / 2} dy="0.32em">
          {fmt(owndDollars)}
        </text>
        <text className={c.label} x={0} y={(rowY[1] ?? 0) + barH / 2} dy="0.32em">
          Ads, typical
        </text>
        <rect x={x(adsLow)} y={rowY[1]} width={Math.max(2, x(adsHigh) - x(adsLow))} height={barH} rx={4} className={c.range} />
        <text className={c.label} x={x(adsHigh) + 8} y={(rowY[1] ?? 0) + barH / 2} dy="0.32em">
          {fmt(adsLow)}-{fmt(adsHigh).replace("$", "")}
        </text>
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- levels

export function LevelsChart({ levels }: { levels: { level: number; players: number }[] }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);
  const H = 200;
  const m = { top: 20, right: 8, bottom: 26, left: 40 };
  const pw = Math.max(10, width - m.left - m.right);
  const ph = H - m.top - m.bottom;
  const ticks = niceTicks(Math.max(1, ...levels.map((l) => l.players)), 3);
  const top = ticks.at(-1) ?? 1;
  const slot = pw / Math.max(1, levels.length);
  const bw = Math.min(24, slot - 2);
  const y = (v: number) => m.top + ph - (v / top) * ph;
  const at = active !== null ? levels[active] : null;
  return (
    <div ref={ref} className={`${c.plot} ${active !== null ? c.dim : ""}`}>
      <svg width={width} height={H} role="img" aria-label={`Players reaching each level: ${levels.map((l) => `level ${l.level} ${l.players}`).join(", ")}.`}>
        {ticks.map((t) => (
          <g key={t}>
            <line className={t === 0 ? c.axisLine : c.gridLine} x1={m.left} x2={m.left + pw} y1={Math.round(y(t)) + 0.5} y2={Math.round(y(t)) + 0.5} />
            <text className={c.tick} x={m.left - 8} y={y(t)} dy="0.32em" textAnchor="end">
              {fmtCount(t)}
            </text>
          </g>
        ))}
        {levels.map((l, i) => {
          const bx = m.left + i * slot + (slot - bw) / 2;
          const edge = i === 0 || i === levels.length - 1;
          return (
            <g key={l.level}>
              <path className={`${c.bar} ${c.fillA} ${active === i ? c.barActive : ""}`} d={vBar(bx, bw, y(l.players), y(0))} />
              {edge && (
                <text className={c.tick} x={bx + bw / 2} y={y(l.players) - 6} textAnchor="middle">
                  {fmtCount(l.players)}
                </text>
              )}
              <text className={c.tick} x={bx + bw / 2} y={H - 8} textAnchor="middle">
                {l.level}
              </text>
              <rect className={c.barHit} x={m.left + i * slot} y={m.top} width={slot} height={ph} onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(null)} />
            </g>
          );
        })}
      </svg>
      {at && active !== null && (
        <div className={c.tooltip} style={{ left: Math.min(Math.max(m.left + active * slot + slot / 2, 80), width - 80), top: y(at.players) }} role="status">
          <div className={c.tooltipTitle}>Level {at.level}</div>
          <div className={c.tooltipRow}>
            <span className={`${c.lineKey} ${c.fillA}`} />
            <strong>{at.players.toLocaleString("en-US")}</strong> players reached it
          </div>
        </div>
      )}
    </div>
  );
}

export function LevelsTable({ levels }: { levels: { level: number; players: number }[] }) {
  return (
    <table className={c.table}>
      <thead>
        <tr>
          <th scope="col">Level</th>
          <th scope="col">Players who reached it</th>
        </tr>
      </thead>
      <tbody>
        {levels.map((l) => (
          <tr key={l.level}>
            <td>{l.level}</td>
            <td>{l.players.toLocaleString("en-US")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
