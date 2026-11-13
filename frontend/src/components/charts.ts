import { Chart, registerables, type ChartConfiguration, type ChartType } from "chart.js";
import type { PriceBar } from "../types/models";

Chart.register(...registerables);
const instances = new Map<string, { destroy(): void }>();
const rupee = (v: number) => "₹" + Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const C = { text: "#c7d3e5", mut: "#8a9bb5", grid: "rgba(138,155,181,.12)", ac: "#22d3ee", up: "#10b981", dn: "#ef4444", panel: "#111c30" };
const PALETTE = ["#22d3ee", "#10b981", "#818cf8", "#f59e0b", "#f87171", "#38bdf8", "#a78bfa", "#34d399", "#fb7185", "#fbbf24"];

export function kill(id: string) { instances.get(id)?.destroy(); instances.delete(id); }
function make<T extends ChartType>(id: string, cfg: ChartConfiguration<T>) {
  const canvas = document.getElementById(id) as HTMLCanvasElement | null;
  if (!canvas) return;
  kill(id);
  instances.set(id, new Chart(canvas, cfg));
}
const axes = {
  x: { ticks: { color: C.mut, maxTicksLimit: 8 }, grid: { color: C.grid } },
  y: { ticks: { color: C.mut, callback: (v: string | number) => "₹" + Number(v).toLocaleString("en-IN") }, grid: { color: C.grid } },
};

export function priceChart(id: string, records: PriceBar[], ohlc = false) {
  const data = [...records].sort((a, b) => Date.parse(a.trade_date) - Date.parse(b.trade_date));
  const labels = data.map(r => new Date(r.trade_date).toLocaleDateString("en-IN"));
  const series = [{ label: "Close", data: data.map(r => r.close_price), borderColor: C.ac, backgroundColor: "rgba(34,211,238,.10)", fill: true, tension: .25, pointRadius: data.length > 100 ? 0 : 2, borderWidth: 2, spanGaps: true }];
  if (ohlc) ([["Open", "open_price", "#a78bfa"], ["High", "high_price", C.up], ["Low", "low_price", C.dn]] as const).forEach(([label, key, color]) =>
    series.push({ label, data: data.map(r => r[key]), borderColor: color, backgroundColor: color, fill: false, tension: .2, pointRadius: 0, borderWidth: 1.5, spanGaps: true }));
  make(id, { type: "line", data: { labels, datasets: series }, options: { responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
    plugins: { legend: { labels: { color: C.text, usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.parsed.y == null ? "—" : rupee(c.parsed.y)}` } } }, scales: axes } });
}

export function doughnut(id: string, labels: string[], values: number[]) {
  make(id, { type: "doughnut", data: { labels, datasets: [{ data: values, backgroundColor: PALETTE, borderColor: C.panel, borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom", labels: { color: C.text, usePointStyle: true, padding: 14 } } } } });
}

export function bar(id: string, labels: string[], values: number[], label: string) {
  make(id, { type: "bar", data: { labels, datasets: [{ label, data: values, backgroundColor: "rgba(34,211,238,.7)", borderRadius: 3 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: axes } });
}

/** Allocation by market value; a "Cash" slice is drawn grey. */
export function allocation(id: string, labels: string[], values: number[]) {
  const total = values.reduce((a, b) => a + b, 0) || 1;
  make(id, { type: "doughnut", data: { labels, datasets: [{ data: values, borderColor: C.panel, borderWidth: 2,
    backgroundColor: labels.map((l, i) => (l === "Cash" ? "#475569" : PALETTE[i % PALETTE.length])) }] },
    options: { responsive: true, maintainAspectRatio: false, cutout: "64%", plugins: { legend: { position: "right", labels: { color: C.text, usePointStyle: true, boxWidth: 8 } },
      tooltip: { callbacks: { label: c => `${c.label}: ${rupee(c.parsed)} (${((c.parsed / total) * 100).toFixed(1)}%)` } } } } });
}

/** Unrealized P/L per holding: green above zero, red below. */
export function plBars(id: string, labels: string[], values: number[]) {
  make(id, { type: "bar", data: { labels, datasets: [{ label: "Unrealized P/L", data: values, borderRadius: 3, backgroundColor: values.map(v => (v >= 0 ? "rgba(16,185,129,.75)" : "rgba(239,68,68,.75)")) }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ((c.parsed.y ?? 0) >= 0 ? "+" : "−") + rupee(Math.abs(c.parsed.y ?? 0)) } } },
      scales: { x: axes.x, y: { ...axes.y, ticks: { ...axes.y.ticks } } } } });
}
