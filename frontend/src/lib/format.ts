/** Display formatting (Indian locale). Pure functions, no DOM. */
type N = number | null | undefined;
const bad = (n: N): n is null | undefined => n == null || Number.isNaN(Number(n));

export const inr = (n: N): string =>
  bad(n) ? "—" : "₹" + Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const num = (n: N): string => (bad(n) ? "—" : Number(n).toLocaleString("en-IN"));
export const sign = (n: number): string => (n > 0 ? "+" : n < 0 ? "−" : "");
/** Signed rupees, e.g. +₹1,234.00 / −₹56.10. */
export const money = (n: N): string => (bad(n) ? "—" : sign(Number(n)) + inr(Math.abs(Number(n))));
export const pct = (n: N): string => (bad(n) ? "—" : sign(Number(n)) + Math.abs(Number(n)).toFixed(2) + "%");
export const tone = (n: N): "" | "up" | "dn" | "flat" => (bad(n) ? "" : n > 0 ? "up" : n < 0 ? "dn" : "flat");

const asDate = (v: string | null | undefined): Date | null => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
export const dateTime = (v: string | null | undefined): string => asDate(v)?.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) ?? (v ? String(v) : "—");
export const dateOnly = (v: string | null | undefined): string => asDate(v)?.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) ?? "—";
export const timeOnly = (v: string | null | undefined): string => asDate(v)?.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) ?? "";

export function ago(v: string | null | undefined, now = Date.now()): string {
  const d = asDate(v);
  if (!d) return "—";
  const s = (now - d.getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export function duration(sec: number): string {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** <input type="datetime-local"> value for a Date, in local time. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
