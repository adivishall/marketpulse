import { api, UNAUTHORIZED_EVENT } from "../api";
import { tokenStore } from "../api/token";
import type { User } from "../types/models";

type Listener = (u: User | null) => void;

/** Signed-in user. Admin-only UI reads roles from here (they come from the backend). */
export const session = {
  user: null as User | null,
  listeners: [] as Listener[],
  onChange(fn: Listener) { this.listeners.push(fn); },
  emit() { for (const fn of this.listeners) { try { fn(this.user); } catch (e) { console.error(e); } } },
  async init() {
    try { this.user = await api.me(); } catch { this.user = null; if (api.mode === "live") tokenStore.clear(); }
    this.emit();
  },
  async login(username: string, password: string) { this.user = (await api.login(username, password)).user; this.emit(); },
  async register(username: string, password: string) { this.user = (await api.register(username, password)).user; this.emit(); },
  async logout() { try { await api.logout(); } catch { /* signed out locally anyway */ } this.user = null; this.emit(); },
  get isAdmin() { return !!this.user?.roles.includes("admin"); },
};

if (typeof document !== "undefined") {
  document.addEventListener(UNAUTHORIZED_EVENT, () => {
    if (!session.user) return;
    tokenStore.clear(); session.user = null; session.emit();
  });
}
