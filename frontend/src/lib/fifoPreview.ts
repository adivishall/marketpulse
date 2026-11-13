import type { AllocationLine, Portfolio, PurchaseLot, Quote, TradePreview, TradeRequest } from "../types/models";
import { round2 } from "./money";

export interface PreviewInputs {
  portfolio: Portfolio;
  lots: PurchaseLot[];
  quote: Quote | null;
  maxQuoteAgeMinutes: number;
  now?: Date;
}

/** Oldest-first order used for FIFO (purchase time, then lot id). */
export function fifoOrder(lots: PurchaseLot[], companyId: number): PurchaseLot[] {
  return lots
    .filter(l => l.company_id === companyId && l.remaining_quantity > 0)
    .sort((a, b) => Date.parse(a.purchase_timestamp) - Date.parse(b.purchase_timestamp) || a.lot_id - b.lot_id);
}

/** Split a sell quantity across lots, oldest first. */
export function allocateFifo(lots: PurchaseLot[], companyId: number, quantity: number, sellPrice: number): AllocationLine[] {
  const out: AllocationLine[] = [];
  let left = quantity;
  for (const l of fifoOrder(lots, companyId)) {
    if (left <= 0) break;
    const take = Math.min(left, l.remaining_quantity);
    const remaining = l.remaining_quantity - take;
    const cost = round2(take * l.purchase_price);
    out.push({
      lot_id: l.lot_id, purchase_timestamp: l.purchase_timestamp, quantity: take, purchase_price: l.purchase_price,
      sell_price: sellPrice, cost_basis: cost, realized_pl: round2(take * sellPrice - cost),
      remaining_quantity: remaining, lot_status: remaining === 0 ? "CLOSED" : "PARTIALLY_SOLD",
    });
    left -= take;
  }
  return out;
}

/**
 * Browser-side ESTIMATE of an order, used when the backend has no preview endpoint
 * (and by the mock adapter). Never authoritative: the backend decides the executed
 * price, the lots consumed and the realized P/L.
 */
export function estimateTradePreview(req: TradeRequest, inp: PreviewInputs): TradePreview {
  const now = inp.now ?? new Date();
  const q = inp.quote;
  const price = q?.current_price ?? null;
  const qty = Number(req.quantity);
  const held = inp.portfolio.holdings.find(h => h.company_id === req.company_id)?.quantity ?? 0;
  const ageMin = q?.last_updated ? (now.getTime() - Date.parse(q.last_updated)) / 60000 : null;
  const stale = ageMin == null || ageMin > inp.maxQuoteAgeMinutes;
  const warnings: string[] = [];
  if (!Number.isInteger(qty) || qty <= 0) warnings.push("Enter a whole number of shares greater than zero.");
  if (price == null) warnings.push("No price is stored for this stock yet.");
  else if (stale) warnings.push(`The latest price is older than ${inp.maxQuoteAgeMinutes} minutes, so the order will probably be rejected until prices refresh.`);
  const total = price != null && qty > 0 ? round2(price * qty) : 0;
  let allocations: AllocationLine[] = [];
  if (req.side === "BUY") {
    if (total > inp.portfolio.cash_balance) warnings.push(`This order needs ₹${total.toLocaleString("en-IN")} but only ₹${inp.portfolio.cash_balance.toLocaleString("en-IN")} cash is available.`);
  } else {
    if (qty > held) warnings.push(`You hold ${held} share(s) of ${q?.ticker ?? "this stock"}.`);
    if (price != null && qty > 0) allocations = allocateFifo(inp.lots, req.company_id, Math.min(qty, held), price);
  }
  return {
    side: req.side, company_id: req.company_id, ticker: q?.ticker ?? "", quantity: qty, price_per_share: price ?? 0,
    estimated_total: total, quote_time: q?.last_updated ?? null, quote_stale: stale,
    cash_available: inp.portfolio.cash_balance, shares_held: held, allocations,
    estimated_realized_pl: req.side === "SELL" ? round2(allocations.reduce((s, a) => s + a.realized_pl, 0)) : null,
    warnings, source: "client-estimate",
  };
}
