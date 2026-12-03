import { api } from "../api";
import { session } from "./session";

type Listener = () => void;

/** The signed-in user's watchlist: company ids, loaded from the backend on sign-in. */
export const watchlist = {
  ids: new Set<number>(),
  loaded: false,
  error: null as string | null,
  listeners: [] as Listener[],
  onChange(fn: Listener) { this.listeners.push(fn); },
  emit() { for (const fn of this.listeners) { try { fn(); } catch (e) { console.error(e); } } },
  has(id: number) { return this.ids.has(id); },

  async load() {
    if (!session.user) { this.ids.clear(); this.loaded = false; this.error = null; this.emit(); return; }
    try {
      this.ids = new Set((await api.watchlist()).map(w => w.company_id));
      this.loaded = true; this.error = null;
    } catch (e) {
      this.ids.clear(); this.loaded = false; this.error = (e as Error).message;
    }
    this.emit();
  },

  /** Adds or removes a stock. Updates the star at once and undoes it if the server refuses. */
  async toggle(id: number): Promise<boolean> {
    const adding = !this.ids.has(id);
    if (adding) this.ids.add(id); else this.ids.delete(id);
    this.emit();
    try {
      if (adding) await api.addToWatchlist(id); else await api.removeFromWatchlist(id);
      return adding;
    } catch (e) {
      if (adding) this.ids.delete(id); else this.ids.add(id);
      this.emit();
      throw e;
    }
  },
};

session.onChange(() => void watchlist.load());
