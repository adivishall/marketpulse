// Chart.js wrappers in the MarketPulse visual style: pastel gradient / striped bars with a
// cap line, dark pill tooltips, rounded doughnut segments with a centre label.
import { Chart, registerables, type ChartArea, type ChartConfiguration, type ChartType, type Plugin, type ScriptableContext } from "chart.js";
import type { PriceBar } from "../types/models";

Chart.register(...registerables);
const C = { tx: "#0f1115", tx2: "#3b3f47", mut: "#8a909b", grid: "#eef0f3", ac: "#1677ff", up: "#12a150", dn: "#e5484d",
  pink: "#f190c6", sky: "#8dd5f3", lav: "#c9bcfa", peri: "#bccff4", gray: "#cfd3da", green: "#3cc47f", rose: "#f28aa3" };
Chart.defaults.font.family = '"Plus Jakarta Sans Variable", "Plus Jakarta Sans", system-ui, sans-serif';
Chart.defaults.font.size = 12;
Chart.defaults.color = C.mut;

const instances = new Map<string, { destroy(): void }>();
const rupee = (v: number) => "₹" + Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rupeeShort = (v: number) => "₹" + Number(v).toLocaleString("en-IN", { maximumFractionDigits: 0 });

export function kill(id: string) { instances.get(id)?.destroy(); instances.delete(id); }
function make<T extends ChartType>(id: string, cfg: ChartConfiguration<T>) {
  const canvas = document.getElementById(id) as HTMLCanvasElement | null;
  if (!canvas) return;
  kill(id);
  instances.set(id, new Chart(canvas, cfg));
}

// ---------------------------------------------------------------- paints
type Paint = (ctx: CanvasRenderingContext2D, area: ChartArea) => CanvasGradient | CanvasPattern | string;
const fade = (color: string, alphaTop = 1, alphaBottom = 0.08): Paint => (ctx, area) => {
  const g = ctx.createLinearGradient(0, area.top, 0, area.bottom);
  g.addColorStop(0, hexA(color, alphaTop)); g.addColorStop(1, hexA(color, alphaBottom));
  return g;
};
const stripes = (color: string, bg = "#ffffff"): Paint => (ctx) => {
  const c = document.createElement("canvas"); c.width = c.height = 10;
  const x = c.getContext("2d");
  if (!x) return color;
  x.fillStyle = bg; x.fillRect(0, 0, 10, 10);
  x.strokeStyle = color; x.lineWidth = 3.2; x.lineCap = "square";
  x.beginPath(); x.moveTo(-2, 12); x.lineTo(12, -2); x.moveTo(-2, 2); x.lineTo(2, -2); x.moveTo(8, 12); x.lineTo(12, 8); x.stroke();
  return ctx.createPattern(c, "repeat") ?? color;
};
function hexA(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
/** Cycle used for categorical bars, in the order of the reference design. */
const BAR_PAINTS: Paint[] = [fade(C.pink), stripes("#3db5ef"), stripes(C.gray), fade(C.peri), stripes("#d2d6dd", "#f5f6f8"), fade(C.sky), fade(C.lav)];
const scripted = (paints: (i: number, v: number) => Paint, fallback: string) =>
  (c: ScriptableContext<"bar">) => {
    const { ctx, chartArea } = c.chart;
    if (!chartArea) return fallback;
    return paints(c.dataIndex, Number(c.raw))(ctx, chartArea);
  };

// ---------------------------------------------------------------- plugins
/** Draws a short rounded "cap" just above (or below, for negatives) every bar. */
function caps(colorFor: (i: number, v: number) => string): Plugin<"bar"> {
  return {
    id: "mpCaps",
    afterDatasetsDraw(chart) {
      const ctx = chart.ctx;
      chart.data.datasets.forEach((ds, di) => {
        const meta = chart.getDatasetMeta(di);
        if (meta.hidden) return;
        meta.data.forEach((el, i) => {
          const v = Number(ds.data[i]);
          if (!Number.isFinite(v)) return;
          const p = el.getProps(["x", "y", "base", "width"], true) as unknown as { x: number; y: number; base: number; width: number };
          const neg = v < 0, h = 5, gap = 5;
          const y = neg ? Math.max(p.y, p.base) + gap : Math.min(p.y, p.base) - gap - h;
          ctx.save();
          ctx.fillStyle = colorFor(i, v);
          ctx.beginPath();
          ctx.roundRect(p.x - p.width / 2, y, p.width, h, 3);
          ctx.fill();
          ctx.restore();
        });
      });
    },
  };
}
/** Big number + caption in the middle of a doughnut. */
function centre(title: string, value: string): Plugin<"doughnut"> {
  return {
    id: "mpCentre",
    afterDraw(chart) {
      const meta = chart.getDatasetMeta(0);
      const arc = meta.data[0] as unknown as { x: number; y: number } | undefined;
      if (!arc) return;
      const ctx = chart.ctx, font = Chart.defaults.font.family;
      ctx.save();
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillStyle = C.mut; ctx.font = `500 12px ${font}`;
      ctx.fillText(title, arc.x, arc.y - 14);
      ctx.fillStyle = C.tx; ctx.font = `700 ${value.length > 10 ? 17 : 22}px ${font}`;
      ctx.fillText(value, arc.x, arc.y + 8);
      ctx.restore();
    },
  };
}

// ---------------------------------------------------------------- shared options
const tooltip = {
  backgroundColor: "#121316", titleColor: "#ffffff", bodyColor: "#e6e8eb", padding: 10, cornerRadius: 12,
  displayColors: false, titleFont: { weight: 600 as const }, caretSize: 6,
};
const axes = (yFmt: (v: number) => string) => ({
  x: { grid: { display: false }, border: { display: false }, ticks: { color: C.mut, maxTicksLimit: 10, padding: 8 } },
  y: { grid: { color: C.grid }, border: { display: false, dash: [4, 4] }, ticks: { color: C.mut, padding: 10, maxTicksLimit: 6, callback: (v: string | number) => yFmt(Number(v)) } },
});

// ---------------------------------------------------------------- charts
export function priceChart(id: string, records: PriceBar[], ohlc = false) {
  const data = [...records].sort((a, b) => Date.parse(a.trade_date) - Date.parse(b.trade_date));
  const labels = data.map(r => new Date(r.trade_date).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }));
  const area = (c: ScriptableContext<"line">) => { const { ctx, chartArea } = c.chart; return chartArea ? fade(C.ac, 0.22, 0)(ctx, chartArea) : "rgba(22,119,255,.1)"; };
  const series: ChartConfiguration<"line">["data"]["datasets"] = [{ label: "Close", data: data.map(r => r.close_price), borderColor: C.ac, backgroundColor: area, fill: true, tension: .35,
    pointRadius: 0, pointHoverRadius: 5, pointHoverBackgroundColor: C.ac, pointHoverBorderColor: "#fff", pointHoverBorderWidth: 2, borderWidth: 2.5, spanGaps: true, order: 0 }];
  if (ohlc) ([["Open", "open_price", "#9b87f5"], ["High", "high_price", C.green], ["Low", "low_price", C.rose]] as const).forEach(([label, key, color]) =>
    series.push({ label, data: data.map(r => r[key]), borderColor: color, backgroundColor: color, fill: false, tension: .3, pointRadius: 0, pointHoverRadius: 4,
      pointHoverBackgroundColor: color, pointHoverBorderColor: "#fff", pointHoverBorderWidth: 2, borderWidth: 1.6, spanGaps: true, order: 1 }));
  make(id, { type: "line", data: { labels, datasets: series }, options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
    plugins: { legend: { display: ohlc, position: "top", align: "end", labels: { color: C.tx2, usePointStyle: true, pointStyle: "circle", boxWidth: 8, boxHeight: 8 } },
      tooltip: { ...tooltip, displayColors: ohlc, callbacks: { label: c => `${c.dataset.label}: ${c.parsed.y == null ? "—" : rupee(c.parsed.y)}` } } },
    scales: axes(rupeeShort) } });
}

export function doughnut(id: string, labels: string[], values: number[], centreText = { title: "Total", value: String(values.reduce((a, b) => a + b, 0)) }) {
  const paints = [stripes("#3db5ef"), fade(C.lav, 1, 1), fade(C.pink, 1, 1), fade(C.peri, 1, 1), fade(C.sky, 1, 1), stripes(C.gray), fade("#ffd38a", 1, 1), fade("#a6e7c3", 1, 1)];
  const bg = (c: ScriptableContext<"doughnut">) => { const { ctx, chartArea } = c.chart; return chartArea ? paints[c.dataIndex % paints.length](ctx, chartArea) : C.sky; };
  make(id, { type: "doughnut", data: { labels, datasets: [{ data: values, backgroundColor: bg, borderWidth: 0, borderRadius: 10, spacing: 4, hoverOffset: 6 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: "70%", layout: { padding: 6 },
      plugins: { legend: { position: "bottom", labels: { color: C.tx2, usePointStyle: true, pointStyle: "circle", boxWidth: 8, boxHeight: 8, padding: 14 } }, tooltip } },
    plugins: [centre(centreText.title, centreText.value)] });
}

export function bar(id: string, labels: string[], values: number[], label: string) {
  make(id, { type: "bar", data: { labels, datasets: [{ label, data: values, backgroundColor: scripted(i => BAR_PAINTS[i % BAR_PAINTS.length], C.sky),
      borderRadius: 6, borderSkipped: false, maxBarThickness: 64, categoryPercentage: .72, barPercentage: .9 }] },
    options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 14 } },
      plugins: { legend: { display: false }, tooltip: { ...tooltip, callbacks: { label: c => rupee(c.parsed.y ?? 0) } } }, scales: axes(rupeeShort) },
    plugins: [caps(() => C.ac)] });
}

/** Allocation by market value; "Cash" is drawn grey. */
export function allocation(id: string, labels: string[], values: number[]) {
  const total = values.reduce((a, b) => a + b, 0) || 1;
  const paints = [fade(C.sky, 1, 1), stripes("#3db5ef"), fade(C.pink, 1, 1), fade(C.lav, 1, 1), fade(C.peri, 1, 1), fade("#ffd38a", 1, 1), fade("#a6e7c3", 1, 1)];
  const bg = (c: ScriptableContext<"doughnut">) => {
    const { ctx, chartArea } = c.chart;
    if (labels[c.dataIndex] === "Cash") return stripes(C.gray)(ctx, chartArea ?? { top: 0, bottom: 1, left: 0, right: 1, width: 1, height: 1 });
    return chartArea ? paints[c.dataIndex % paints.length](ctx, chartArea) : C.sky;
  };
  make(id, { type: "doughnut", data: { labels, datasets: [{ data: values, backgroundColor: bg, borderWidth: 0, borderRadius: 10, spacing: 4, hoverOffset: 6 }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: "70%", layout: { padding: 6 },
      plugins: { legend: { position: "right", labels: { color: C.tx2, usePointStyle: true, pointStyle: "circle", boxWidth: 8, boxHeight: 8, padding: 12 } },
        tooltip: { ...tooltip, callbacks: { label: c => `${c.label}: ${rupee(c.parsed)} (${((c.parsed / total) * 100).toFixed(1)}%)` } } } },
    plugins: [centre("Total value", rupeeShort(total))] });
}

/** Unrealized P/L per holding: green fade above zero, rose fade below, with matching caps. */
export function plBars(id: string, labels: string[], values: number[]) {
  make(id, { type: "bar", data: { labels, datasets: [{ label: "Unrealized P/L", data: values,
      backgroundColor: scripted((_i, v) => (v >= 0 ? fade(C.green, .85, .1) : fade(C.rose, .1, .85)), C.green),
      borderRadius: 6, borderSkipped: false, maxBarThickness: 56, categoryPercentage: .72, barPercentage: .9 }] },
    options: { responsive: true, maintainAspectRatio: false, layout: { padding: { top: 14, bottom: 14 } },
      plugins: { legend: { display: false }, tooltip: { ...tooltip, callbacks: { label: c => ((c.parsed.y ?? 0) >= 0 ? "+" : "−") + rupee(Math.abs(c.parsed.y ?? 0)) } } },
      scales: axes(v => (v < 0 ? "−" : "") + rupeeShort(Math.abs(v))) },
    plugins: [caps((_i, v) => (v >= 0 ? C.up : C.dn))] });
}
