/** Bearer-token storage (only used with VITE_AUTH_STRATEGY=bearer). */
const KEY = "mp_token";
export const tokenStore = {
  get(): string | null { try { return localStorage.getItem(KEY); } catch { return null; } },
  set(t: string): void { try { localStorage.setItem(KEY, t); } catch {} },
  clear(): void { try { localStorage.removeItem(KEY); } catch {} },
};
