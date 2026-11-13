/**
 * DEMONSTRATION DATA for mock mode only (VITE_API_MODE=mock).
 * Prices are synthetic: generated from a seeded random walk around rough reference
 * levels. They are not market data and must never be shown as real results.
 */
export const DEMO_LABEL = "Demo data · synthetic prices";

export const DEMO_COMPANIES: Array<[name: string, ticker: string, sector: string, refPrice: number]> = [
  ["Tata Consultancy Services", "TCS", "Information Technology", 3520],
  ["Infosys", "INFY", "Information Technology", 1535],
  ["Wipro", "WIPRO", "Information Technology", 296],
  ["Reliance Industries", "RELIANCE", "Energy", 1385],
  ["Oil and Natural Gas Corporation", "ONGC", "Energy", 247],
  ["HDFC Bank", "HDFCBANK", "Banking", 1655],
  ["ICICI Bank", "ICICIBANK", "Banking", 1288],
  ["State Bank of India", "SBIN", "Banking", 822],
  ["Hindustan Unilever", "HINDUNILVR", "FMCG", 2452],
  ["ITC", "ITC", "FMCG", 431],
  ["Sun Pharmaceutical Industries", "SUNPHARMA", "Pharmaceuticals", 1748],
  ["Tata Motors", "TATAMOTORS", "Automobile", 718],
];

/** Demo sign-ins shown on the mock login screen. Not real credentials for anything. */
export const DEMO_USERS: Array<{ username: string; password: string; roles: Array<"admin">; note: string }> = [
  { username: "demo", password: "demo12345", roles: [], note: "Regular user with sample trades, alerts and competitions" },
  { username: "admin", password: "admin12345", roles: ["admin"], note: "Admin: can create competitions" },
  { username: "asha", password: "player12345", roles: [], note: "Competition opponent" },
  { username: "rohan", password: "player12345", roles: [], note: "Competition opponent" },
  { username: "meera", password: "player12345", roles: [], note: "Competition opponent" },
  { username: "kabir", password: "player12345", roles: [], note: "Competition opponent" },
];

/** Deterministic PRNG so the demo looks the same on every machine. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Approximately normal noise from a uniform PRNG. */
export const gauss = (rnd: () => number, sd: number): number => (rnd() + rnd() + rnd() + rnd() - 2) * sd * 1.22;
