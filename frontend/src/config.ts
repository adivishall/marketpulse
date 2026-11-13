/** Runtime configuration, read from Vite env variables (see .env.example). */
const env = import.meta.env;

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export type ApiMode = "mock" | "live";
export type AuthStrategy = "bearer" | "cookie";

export const config = {
  apiMode: (env.VITE_API_MODE === "mock" ? "mock" : "live") as ApiMode,
  apiBaseUrl: String(env.VITE_API_BASE_URL || "http://127.0.0.1:5000").replace(/\/+$/, ""),
  authStrategy: (env.VITE_AUTH_STRATEGY === "cookie" ? "cookie" : "bearer") as AuthStrategy,
  notificationPollMs: num(env.VITE_NOTIFICATION_POLL_MS, 30000),
  maxQuoteAgeMinutes: num(env.VITE_MAX_QUOTE_AGE_MINUTES, 30),
};
