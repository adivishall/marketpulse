import { beforeEach, describe, expect, it } from "vitest";
import { MockApi } from "../src/api/mock/mockApi";
import { PERSONAL } from "../src/api/contract";
import type { CompetitionPortfolio } from "../src/types/models";

let api: MockApi;
const tcs = 1, infy = 2;
beforeEach(async () => {
  api = new MockApi(undefined, { latencyMs: 0 });
  await api.login("demo", "demo12345");
});

describe("mock adapter: trade performance", () => {
  it("seeds the three TCS purchases from the brief as separate lots", async () => {
    const { lots } = await api.lots(PERSONAL);
    expect(lots.filter(l => l.ticker === "TCS").map(l => l.purchase_price).sort()).toEqual([3450, 3500, 3600]);
    const infyLots = lots.filter(l => l.ticker === "INFY").sort((a, b) => a.purchase_timestamp.localeCompare(b.purchase_timestamp));
    expect(infyLots.map(l => l.lot_status)).toEqual(["CLOSED", "PARTIALLY_SOLD"]);
  });
  it("sells FIFO and matches the preview", async () => {
    const preview = await api.previewTrade(PERSONAL, { company_id: tcs, side: "SELL", quantity: 6 });
    expect(preview.allocations.map(a => a.quantity)).toEqual([5, 1]);
    const before = await api.portfolio(PERSONAL);
    const r = await api.placeTrade(PERSONAL, { company_id: tcs, side: "SELL", quantity: 6 });
    expect(r.allocations.map(a => [a.quantity, a.lot_status])).toEqual([[5, "CLOSED"], [1, "PARTIALLY_SOLD"]]);
    expect(r.realized_pl).toBe(preview.estimated_realized_pl);
    const after = await api.portfolio(PERSONAL);
    expect(after.cash_balance).toBeCloseTo(before.cash_balance + r.total_amount, 2);
    expect(after.holdings.find(h => h.ticker === "TCS")!.quantity).toBe(4);
    const detail = await api.lot(PERSONAL, r.allocations[0].lot_id);
    expect(detail.sale_allocations.at(-1)!.sell_transaction_id).toBe(r.transaction_id);
  });
  it("rejects overselling with the documented error code", async () => {
    await expect(api.placeTrade(PERSONAL, { company_id: tcs, side: "SELL", quantity: 999 })).rejects.toMatchObject({ code: "INSUFFICIENT_SHARES", status: 400 });
  });
});

describe("mock adapter: alerts + notifications", () => {
  it("fires once on a crossing and notifies only the owner", async () => {
    const start = (await api.notifications()).unread_count;
    const a = await api.createAlert({ company_id: infy, alert_type: "PRICE_ABOVE", target_value: 1600 });
    api.setPrice(infy, 1590);
    api.setPrice(infy, 1605);
    api.setPrice(infy, 1610);
    const n = await api.notifications();
    expect(n.unread_count).toBe(start + 1);
    expect((await api.alerts()).alerts.find(x => x.alert_id === a.alert_id)!.alert_status).toBe("TRIGGERED");
    await api.logout(); await api.login("asha", "player12345");
    expect((await api.notifications()).notifications.some(x => x.alert_id === a.alert_id)).toBe(false);
    await expect(api.deleteAlert(a.alert_id)).rejects.toMatchObject({ status: 404 });
  });
  it("supports pause, resume, reactivate and mark-all-read", async () => {
    const a = await api.createAlert({ company_id: infy, alert_type: "PRICE_BELOW", target_value: 1400 });
    expect((await api.pauseAlert(a.alert_id)).alert_status).toBe("PAUSED");
    expect((await api.resumeAlert(a.alert_id)).alert_status).toBe("ACTIVE");
    await expect(api.reactivateAlert(a.alert_id)).rejects.toMatchObject({ code: "INVALID_STATUS_CHANGE" });
    await api.markAllNotificationsRead();
    expect((await api.notifications()).unread_count).toBe(0);
  });
});

describe("mock adapter: trading arena", () => {
  it("keeps competition trades out of the personal portfolio", async () => {
    const list = await api.competitions();
    const club = list.competitions.find(c => c.competition_type === "PRIVATE")!;
    const acct = { kind: "competition" as const, competitionId: club.competition_id };
    const personalBefore = await api.portfolio(PERSONAL);
    await api.placeTrade(acct, { company_id: tcs, side: "BUY", quantity: 5 });
    const personalAfter = await api.portfolio(PERSONAL);
    expect(personalAfter.cash_balance).toBe(personalBefore.cash_balance);
    const comp = (await api.portfolio(acct)) as CompetitionPortfolio;
    expect(comp.holdings.map(h => h.ticker).sort()).toEqual(["HDFCBANK", "TCS"]);
    expect(comp.rank).toBeGreaterThan(0);
  });
  it("enforces join rules and admin-only creation", async () => {
    await expect(api.createCompetition({ competition_name: "Nope", starting_balance: 5000, start_date: new Date(Date.now() + 3600e3).toISOString(), end_date: new Date(Date.now() + 7200e3).toISOString(), competition_type: "PUBLIC" }))
      .rejects.toMatchObject({ status: 403 });
    const list = await api.competitions();
    expect(list.can_create).toBe(false);
    const bull = list.competitions.find(c => c.competition_name === "Campus Bull Run")!;
    await expect(api.joinCompetition(bull.competition_id)).rejects.toMatchObject({ code: "JOIN_DEADLINE_PASSED" });
    await api.logout(); await api.login("admin", "admin12345");
    const made = await api.createCompetition({ competition_name: "Test League", starting_balance: 25000, start_date: new Date(Date.now() + 3600e3).toISOString(), end_date: new Date(Date.now() + 86400e3).toISOString(), competition_type: "PRIVATE" });
    expect(made.invitation_code).toMatch(/^[A-Z0-9]{8}$/);
    await api.logout(); await api.login("asha", "player12345");
    expect((await api.competitions()).competitions.some(c => c.competition_id === made.competition_id)).toBe(false);
    await expect(api.joinByInvitationCode("WRONGCODE")).rejects.toMatchObject({ code: "INVALID_INVITATION_CODE" });
    const joined = await api.joinByInvitationCode(made.invitation_code!.toLowerCase());
    expect(joined.is_joined).toBe(true);
    await expect(api.joinCompetition(made.competition_id, made.invitation_code)).rejects.toMatchObject({ code: "ALREADY_JOINED" });
  });
  it("ranks the leaderboard by return %", async () => {
    const bull = (await api.competitions()).competitions.find(c => c.competition_name === "Campus Bull Run")!;
    const lb = await api.leaderboard(bull.competition_id);
    const returns = lb.rows.map(r => r.return_pct);
    expect([...returns].sort((a, b) => b - a)).toEqual(returns);
    expect(lb.rows[0].rank).toBe(1);
  });
});

describe("mock adapter: watchlist", () => {
  it("adds once, lists newest first and removes", async () => {
    const start = (await api.watchlist()).map(w => w.ticker);
    expect(start).toEqual(["HDFCBANK", "ITC", "SUNPHARMA"]);
    await api.addToWatchlist(tcs);
    await api.addToWatchlist(tcs); // adding twice is not an error and does not duplicate
    const list = await api.watchlist();
    expect(list[0].ticker).toBe("TCS");
    expect(list.filter(w => w.company_id === tcs)).toHaveLength(1);
    await api.removeFromWatchlist(tcs);
    expect((await api.watchlist()).map(w => w.ticker)).toEqual(start);
    await expect(api.removeFromWatchlist(tcs)).rejects.toMatchObject({ code: "NOT_IN_WATCHLIST" });
    await expect(api.addToWatchlist(9999)).rejects.toMatchObject({ code: "COMPANY_NOT_FOUND" });
  });
});
