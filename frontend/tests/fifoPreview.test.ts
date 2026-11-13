import { describe, expect, it } from "vitest";
import { allocateFifo, estimateTradePreview } from "../src/lib/fifoPreview";
import type { Portfolio, PurchaseLot } from "../src/types/models";

const lot = (lot_id: number, price: number, qty: number, ts: string): PurchaseLot => ({
  lot_id, trade_id: lot_id, buy_transaction_id: lot_id, company_id: 1, company_name: "Test", ticker: "TST", purchase_timestamp: ts,
  purchase_price: price, original_quantity: qty, remaining_quantity: qty, sold_quantity: 0, original_amount: price * qty, remaining_cost: price * qty,
  current_value: null, unrealized_pl: null, return_pct: null, realized_pl: 0, realized_return_pct: null, lot_status: "OPEN",
  latest_price: null, price_time: null, price_stale: false, price_available: true,
});
const portfolio = (cash: number, qty: number): Portfolio => ({
  cash_balance: cash, invested: 0, market_value: 0, total_value: cash, unrealized_pl: 0, realized_pl: 0, valuation_has_stale_prices: false,
  holdings: qty ? [{ company_id: 1, company_name: "Test", ticker: "TST", sector_name: null, quantity: qty, average_buy_price: 110, invested: 0, market_value: 0,
    unrealized_pl: 0, return_pct: 0, weight_pct: 100, latest_price: 130, price_time: null, price_stale: false, price_available: true }] : [],
});

describe("FIFO allocation (brief example)", () => {
  // 5 @ ₹100 then 5 @ ₹120, sell 7 @ ₹130 -> 5 from lot 1 (+150), 2 from lot 2 (+20), total +170
  const lots = [lot(2, 120, 5, "2026-11-02T05:30:00Z"), lot(1, 100, 5, "2026-11-01T05:30:00Z")];
  it("consumes the oldest lot first", () => {
    const a = allocateFifo(lots, 1, 7, 130);
    expect(a.map(x => [x.lot_id, x.quantity, x.realized_pl, x.lot_status])).toEqual([[1, 5, 150, "CLOSED"], [2, 2, 20, "PARTIALLY_SOLD"]]);
    expect(a.reduce((s, x) => s + x.realized_pl, 0)).toBe(170);
    expect(a[1].remaining_quantity).toBe(3);
  });
  it("previews a valid sell with no warnings", () => {
    const quote = { company_id: 1, company_name: "Test", ticker: "TST", sector_name: null, exchange: "NSE", current_price: 130, open_price: 130, day_high: 130, day_low: 130, volume: 1, last_updated: "2026-11-13T05:30:00Z" };
    const p = estimateTradePreview({ company_id: 1, side: "SELL", quantity: 7 }, { portfolio: portfolio(0, 10), lots, quote, maxQuoteAgeMinutes: 30, now: new Date("2026-11-13T05:35:00Z") });
    expect(p.warnings).toEqual([]);
    expect(p.estimated_realized_pl).toBe(170);
    expect(p.source).toBe("client-estimate");
  });
  it("warns about oversells, missing cash and stale prices", () => {
    const quote = { company_id: 1, company_name: "Test", ticker: "TST", sector_name: null, exchange: "NSE", current_price: 130, open_price: 130, day_high: 130, day_low: 130, volume: 1, last_updated: "2026-11-13T04:00:00Z" };
    const now = new Date("2026-11-13T05:35:00Z");
    const sell = estimateTradePreview({ company_id: 1, side: "SELL", quantity: 11 }, { portfolio: portfolio(0, 10), lots, quote, maxQuoteAgeMinutes: 30, now });
    expect(sell.warnings.join(" ")).toMatch(/hold 10 share/);
    expect(sell.quote_stale).toBe(true);
    const buy = estimateTradePreview({ company_id: 1, side: "BUY", quantity: 2 }, { portfolio: portfolio(100, 0), lots: [], quote, maxQuoteAgeMinutes: 30, now });
    expect(buy.warnings.join(" ")).toMatch(/cash/);
    const bad = estimateTradePreview({ company_id: 1, side: "BUY", quantity: 1.5 }, { portfolio: portfolio(1000, 0), lots: [], quote, maxQuoteAgeMinutes: 30, now });
    expect(bad.warnings[0]).toMatch(/whole number/);
  });
});
