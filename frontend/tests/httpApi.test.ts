import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpApi } from "../src/api/http";

const json = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

describe("live adapter routes", () => {
  it("calls the documented routes for personal and competition accounts", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { calls.push(`${init.method} ${url}`); return json(200, {}); }));
    const api = new HttpApi("http://api.test");
    await api.lots({ kind: "personal" });
    await api.placeTrade({ kind: "competition", competitionId: 7 }, { company_id: 1, side: "BUY", quantity: 2 });
    await api.reactivateAlert(3);
    await api.joinByInvitationCode("ABC123");
    expect(calls).toEqual([
      "GET http://api.test/api/portfolio/lots",
      "POST http://api.test/api/competitions/7/trades",
      "POST http://api.test/api/alerts/3/reactivate",
      "POST http://api.test/api/competitions/join-by-code",
    ]);
  });
  it("surfaces backend error messages", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json(400, { error: { code: "INSUFFICIENT_SHARES", message: "You hold 3 share(s)." } })));
    await expect(new HttpApi("http://api.test").placeTrade({ kind: "personal" }, { company_id: 1, side: "SELL", quantity: 5 }))
      .rejects.toMatchObject({ code: "INSUFFICIENT_SHARES", message: "You hold 3 share(s).", status: 400 });
  });
  it("falls back to a labelled client estimate when the preview endpoint is missing", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/trades/preview")) return json(404, { error: { code: "NOT_FOUND", message: "Not found" } });
      if (url.endsWith("/api/portfolio")) return json(200, { cash_balance: 1000, holdings: [], invested: 0, market_value: 0, total_value: 1000, unrealized_pl: 0, realized_pl: 0, valuation_has_stale_prices: false });
      if (url.endsWith("/lots")) return json(200, { accounting_method: "FIFO", summary: {}, lots: [] });
      return json(200, [{ company_id: 1, ticker: "TST", company_name: "T", sector_name: null, exchange: "NSE", current_price: 100, open_price: 100, day_high: 100, day_low: 100, volume: 1, last_updated: new Date().toISOString() }]);
    }));
    const p = await new HttpApi("http://api.test").previewTrade({ kind: "personal" }, { company_id: 1, side: "BUY", quantity: 5 });
    expect(p.source).toBe("client-estimate");
    expect(p.estimated_total).toBe(500);
  });
});
