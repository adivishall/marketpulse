import { featureOn } from "./config";

/** Hash routing: #overview, #portfolio, #portfolio/trades, #alerts, #arena, #arena/<id>, … */
export type ViewName = "overview" | "companies" | "sectors" | "trends" | "status" | "portfolio" | "alerts" | "arena";
export const TITLES: Record<ViewName, string> = {
  overview: "Market Overview", companies: "Company Detail", sectors: "Sector Analysis", trends: "Historical Trends",
  status: "Data & System Status", portfolio: "My Portfolio", alerts: "Smart Alerts", arena: "Trading Arena",
};
/** Which top-bar tab is highlighted for each page. */
const SECTION: Record<ViewName, string> = {
  overview: "markets", companies: "markets", sectors: "markets", trends: "markets", status: "markets",
  portfolio: "portfolio", alerts: "alerts", arena: "arena",
};
type Renderer = (sub?: string) => void;
const renderers: Partial<Record<ViewName, Renderer>> = {};
export const route = { view: "overview" as ViewName, sub: undefined as string | undefined };

export function register(view: ViewName, fn: Renderer) { renderers[view] = fn; }

export function setTitle(text: string) {
  document.getElementById("title")!.textContent = text;
}

export function show(view: ViewName, sub?: string) {
  const want = "#" + view + (sub ? "/" + sub : "");
  if (location.hash !== want) history.replaceState(null, "", want);
  route.view = view; route.sub = sub;
  document.querySelectorAll<HTMLElement>(".view").forEach(s => { s.hidden = s.id !== "v-" + view; });
  document.querySelectorAll<HTMLElement>(".rail a[data-v]").forEach(a => {
    const on = a.dataset.v === view;
    a.classList.toggle("on", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  const section = SECTION[view];
  document.querySelectorAll<HTMLElement>(".sections a[data-section]").forEach(a => a.classList.toggle("on", a.dataset.section === section));
  document.body.dataset.view = view;
  setTitle(TITLES[view]);
  document.getElementById("crumb")!.textContent = TITLES[view];
  renderers[view]?.(sub);
  window.scrollTo(0, 0);
}

export function go(path: string) {
  if (location.hash === "#" + path) handleHash(); else location.hash = path;
}
export function handleHash() {
  const [v, sub] = location.hash.slice(1).split("/");
  const off = (v === "alerts" || v === "arena") && !featureOn(v);
  show((v in TITLES && !off ? v : "overview") as ViewName, off ? undefined : sub || undefined);
}
