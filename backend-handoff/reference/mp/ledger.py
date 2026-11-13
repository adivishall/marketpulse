"""Trading + FIFO purchase-lot accounting, shared by personal and competition
portfolios.

A `Ledger` names the tables for one kind of account. The same functions run
against both, so FIFO rules are identical while the data stays in separate
tables (a competition trade can never touch the personal portfolio).

Invariants kept inside every trade transaction:
  * holdings.quantity            == SUM(lots.remaining_quantity) per company
  * holdings.average_buy_price   == cost of remaining lots / remaining quantity
  * SUM(allocations.quantity)    == SELL transaction quantity
  * allocation.realized_pl       == quantity * (sell_price - lot purchase_price)
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal

from . import market
from .db import utcnow
from .errors import ApiError

CENT = Decimal("0.01")
MAX_ORDER_QTY = 100_000


def money(x) -> Decimal:
    return Decimal(x).quantize(CENT, rounding=ROUND_HALF_UP)


def pct(num: Decimal, den: Decimal) -> Decimal | None:
    return (num / den * 100).quantize(CENT, rounding=ROUND_HALF_UP) if den else None


@dataclass(frozen=True)
class Ledger:
    kind: str
    accounts: str
    acct_id: str
    holdings: str
    transactions: str
    lots: str
    allocations: str


PERSONAL = Ledger("personal", "portfolios", "portfolio_id", "holdings", "transactions",
                  "purchase_lots", "lot_sale_allocations")
COMPETITION = Ledger("competition", "competition_portfolios", "competition_portfolio_id",
                     "competition_holdings", "competition_transactions",
                     "competition_purchase_lots", "competition_lot_sale_allocations")


def _parse_qty(quantity) -> int:
    try:
        q = int(quantity)
    except (TypeError, ValueError):
        raise ApiError(400, "INVALID_QUANTITY", "Quantity must be a whole number of shares.")
    if str(quantity).strip() not in (str(q), f"{q}.0") or q <= 0 or q > MAX_ORDER_QTY:
        raise ApiError(400, "INVALID_QUANTITY", f"Quantity must be a whole number between 1 and {MAX_ORDER_QTY:,}.")
    return q


def execute_trade(db, L: Ledger, acct_id: int, company_id: int, side: str, quantity,
                  now: datetime | None = None) -> dict:
    """Buy or sell at the latest FRESH quote. Atomic; locks the account row and
    (for sells) the lots being consumed."""
    side = str(side or "").upper()
    if side not in ("BUY", "SELL"):
        raise ApiError(400, "INVALID_SIDE", "side must be BUY or SELL.")
    qty = _parse_qty(quantity)
    now = now or utcnow()
    with db.transaction():
        acct = db.one(f"SELECT {L.acct_id} AS id, cash_balance FROM {L.accounts} "
                      f"WHERE {L.acct_id} = ?{db.FOR_UPDATE}", (acct_id,))
        if not acct:
            raise ApiError(404, "ACCOUNT_NOT_FOUND", "Portfolio not found.")
        quote = market.latest_quotes(db, [company_id]).get(int(company_id))
        if not quote:
            raise ApiError(404, "NO_QUOTE", "No price is stored for this company.")
        if not market.is_fresh(quote, now):
            raise ApiError(409, "STALE_PRICE",
                           f"The latest price for {quote['ticker']} is older than "
                           f"{market.SETTINGS.max_quote_age_minutes} minutes. Trading is paused until it refreshes.",
                           quote_time=_iso(quote["last_updated"]))
        price = money(quote["current_price"])
        amount = money(price * qty)
        cash = Decimal(acct["cash_balance"])
        allocations: list[dict] = []

        if side == "BUY":
            if amount > cash:
                raise ApiError(400, "INSUFFICIENT_FUNDS",
                               f"This order needs ₹{amount:,} but only ₹{cash:,} cash is available.")
            tx_id = _insert_tx(db, L, acct_id, company_id, side, qty, price, amount, now)
            db.x(f"INSERT INTO {L.lots} ({L.acct_id}, company_id, buy_transaction_id, purchase_price, "
                 "original_quantity, remaining_quantity, purchase_timestamp, lot_status, source, updated_at) "
                 "VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', 'TRADE', ?)",
                 (acct_id, company_id, tx_id, price, qty, qty, now, now))
            cash -= amount
        else:
            lots = db.q(f"SELECT lot_id, purchase_price, remaining_quantity FROM {L.lots} "
                        f"WHERE {L.acct_id} = ? AND company_id = ? AND remaining_quantity > 0 "
                        f"ORDER BY purchase_timestamp, lot_id{db.FOR_UPDATE}", (acct_id, company_id))
            available = sum(int(l["remaining_quantity"]) for l in lots)
            if available < qty:
                raise ApiError(400, "INSUFFICIENT_SHARES",
                               f"You hold {available} share(s) of {quote['ticker']} but tried to sell {qty}.")
            tx_id = _insert_tx(db, L, acct_id, company_id, side, qty, price, amount, now)
            left = qty
            for lot in lots:
                if not left:
                    break
                take = min(left, int(lot["remaining_quantity"]))
                remaining = int(lot["remaining_quantity"]) - take
                status = "CLOSED" if remaining == 0 else "PARTIALLY_SOLD"
                db.x(f"UPDATE {L.lots} SET remaining_quantity = ?, lot_status = ?, updated_at = ? WHERE lot_id = ?",
                     (remaining, status, now, lot["lot_id"]))
                pp = money(lot["purchase_price"])
                cost, proceeds = money(pp * take), money(price * take)
                realized = proceeds - cost
                db.x(f"INSERT INTO {L.allocations} (sell_transaction_id, lot_id, quantity, purchase_price, "
                     "sell_price, cost_basis, proceeds, realized_pl, allocated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                     (tx_id, lot["lot_id"], take, pp, price, cost, proceeds, realized, now))
                allocations.append({"lot_id": lot["lot_id"], "quantity": take, "purchase_price": pp,
                                    "sell_price": price, "cost_basis": cost, "realized_pl": realized,
                                    "lot_status": status, "remaining_quantity": remaining})
                left -= take
            cash += amount

        db.x(f"UPDATE {L.accounts} SET cash_balance = ?, updated_at = ? WHERE {L.acct_id} = ?", (cash, now, acct_id))
        _sync_holding(db, L, acct_id, company_id, now)

    return {"transaction_id": tx_id, "transaction_type": side, "company_id": int(company_id),
            "ticker": quote["ticker"], "quantity": qty, "price_per_share": price, "total_amount": amount,
            "transaction_time": now, "quote_time": quote["last_updated"], "cash_balance": cash,
            "realized_pl": sum((a["realized_pl"] for a in allocations), Decimal("0.00")) if side == "SELL" else None,
            "allocations": allocations}


def _insert_tx(db, L, acct_id, company_id, side, qty, price, amount, now) -> int:
    return db.x(f"INSERT INTO {L.transactions} ({L.acct_id}, company_id, transaction_type, quantity, "
                "price_per_share, total_amount, transaction_time) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (acct_id, company_id, side, qty, price, amount, now))


def _sync_holding(db, L: Ledger, acct_id: int, company_id: int, now: datetime) -> None:
    """Rebuild the aggregate holding row from the lots (single source of truth)."""
    agg = db.one(f"SELECT COALESCE(SUM(remaining_quantity), 0) AS qty, "
                 f"COALESCE(SUM(remaining_quantity * purchase_price), 0) AS cost FROM {L.lots} "
                 f"WHERE {L.acct_id} = ? AND company_id = ? AND remaining_quantity > 0", (acct_id, company_id))
    qty = int(agg["qty"])
    existing = db.one(f"SELECT holding_id FROM {L.holdings} WHERE {L.acct_id} = ? AND company_id = ?{db.FOR_UPDATE}",
                      (acct_id, company_id))
    if qty == 0:
        if existing:
            db.x(f"DELETE FROM {L.holdings} WHERE holding_id = ?", (existing["holding_id"],))
        return
    avg = money(Decimal(str(agg["cost"])) / qty)
    if existing:
        db.x(f"UPDATE {L.holdings} SET quantity = ?, average_buy_price = ?, updated_at = ? WHERE holding_id = ?",
             (qty, avg, now, existing["holding_id"]))
    else:
        db.x(f"INSERT INTO {L.holdings} ({L.acct_id}, company_id, quantity, average_buy_price, updated_at) "
             "VALUES (?, ?, ?, ?, ?)", (acct_id, company_id, qty, avg, now))


# ----------------------------------------------------------------- read models

def _iso(v):
    return v.isoformat() + "Z" if isinstance(v, datetime) else (v.isoformat() if v is not None else None)


def _price_info(quote: dict | None, now: datetime) -> dict:
    if not quote or quote.get("current_price") is None:
        return {"latest_price": None, "price_time": None, "price_stale": True, "price_available": False}
    return {"latest_price": money(quote["current_price"]), "price_time": quote["last_updated"],
            "price_stale": not market.is_fresh(quote, now), "price_available": True}


def realized_total(db, L: Ledger, acct_id: int) -> Decimal:
    r = db.one(f"SELECT COALESCE(SUM(a.realized_pl), 0) AS v FROM {L.allocations} a "
               f"JOIN {L.lots} l ON l.lot_id = a.lot_id WHERE l.{L.acct_id} = ?", (acct_id,))
    return money(r["v"])


def account_summary(db, L: Ledger, acct_id: int, now: datetime | None = None, quotes: dict | None = None) -> dict:
    """Cash, holdings and valuation. Holdings are valued at the latest stored
    quote; stale or missing prices are flagged, never hidden."""
    now = now or utcnow()
    acct = db.one(f"SELECT cash_balance, updated_at FROM {L.accounts} WHERE {L.acct_id} = ?", (acct_id,))
    if not acct:
        raise ApiError(404, "ACCOUNT_NOT_FOUND", "Portfolio not found.")
    rows = db.q(f"SELECT h.company_id, c.company_name, c.ticker, s.sector_name, h.quantity, "
                f"(SELECT SUM(l.remaining_quantity * l.purchase_price) FROM {L.lots} l "
                f" WHERE l.{L.acct_id} = h.{L.acct_id} AND l.company_id = h.company_id) AS lot_cost, "
                f"h.average_buy_price FROM {L.holdings} h JOIN companies c ON c.company_id = h.company_id "
                f"LEFT JOIN sectors s ON s.sector_id = c.sector_id WHERE h.{L.acct_id} = ? ORDER BY c.company_name",
                (acct_id,))
    if quotes is None:
        quotes = market.latest_quotes(db, [r["company_id"] for r in rows])
    holdings, invested, mv_total, stale = [], Decimal("0.00"), Decimal("0.00"), False
    for r in rows:
        qty = int(r["quantity"])
        cost = money(r["lot_cost"] if r["lot_cost"] is not None else Decimal(r["average_buy_price"]) * qty)
        p = _price_info(quotes.get(r["company_id"]), now)
        mv = money(p["latest_price"] * qty) if p["price_available"] else None
        pl = mv - cost if mv is not None else None
        stale = stale or p["price_stale"]
        invested += cost
        mv_total += mv if mv is not None else Decimal("0.00")
        holdings.append({**{k: r[k] for k in ("company_id", "company_name", "ticker", "sector_name")},
                         "quantity": qty, "average_buy_price": money(cost / qty), "invested": cost,
                         "market_value": mv, "unrealized_pl": pl, "return_pct": pct(pl, cost) if pl is not None else None,
                         **p})
    cash = money(acct["cash_balance"])
    for h in holdings:
        h["weight_pct"] = pct(h["market_value"], mv_total) if h["market_value"] is not None else None
    return {"cash_balance": cash, "holdings": holdings, "invested": invested, "market_value": mv_total,
            "total_value": cash + mv_total, "unrealized_pl": mv_total - invested if holdings else Decimal("0.00"),
            "realized_pl": realized_total(db, L, acct_id), "valuation_has_stale_prices": stale,
            "updated_at": acct["updated_at"]}


def _lot_view(l: dict, sold: dict | None, quote: dict | None, now: datetime) -> dict:
    orig, rem = int(l["original_quantity"]), int(l["remaining_quantity"])
    pp = money(l["purchase_price"])
    p = _price_info(quote, now)
    remaining_cost = money(pp * rem)
    current_value = money(p["latest_price"] * rem) if p["price_available"] else None
    unrealized = current_value - remaining_cost if current_value is not None else None
    realized = money(sold["realized_pl"]) if sold else Decimal("0.00")
    sold_cost = money(sold["cost_basis"]) if sold else Decimal("0.00")
    return {"lot_id": l["lot_id"], "trade_id": l["lot_id"], "buy_transaction_id": l["buy_transaction_id"],
            "company_id": l["company_id"], "company_name": l["company_name"], "ticker": l["ticker"],
            "purchase_timestamp": l["purchase_timestamp"], "purchase_price": pp,
            "original_quantity": orig, "remaining_quantity": rem, "sold_quantity": orig - rem,
            "original_amount": money(pp * orig), "remaining_cost": remaining_cost,
            "current_value": current_value if rem else Decimal("0.00"),
            "unrealized_pl": unrealized if rem else Decimal("0.00"),
            "return_pct": pct(unrealized, remaining_cost) if (rem and unrealized is not None) else None,
            "realized_pl": realized, "realized_return_pct": pct(realized, sold_cost) if sold_cost else None,
            "lot_status": l["lot_status"], "source": l["source"], **p}


def list_lots(db, L: Ledger, acct_id: int, now: datetime | None = None) -> dict:
    now = now or utcnow()
    lots = db.q(f"SELECT l.*, c.company_name, c.ticker FROM {L.lots} l JOIN companies c ON c.company_id = l.company_id "
                f"WHERE l.{L.acct_id} = ? ORDER BY l.purchase_timestamp DESC, l.lot_id DESC", (acct_id,))
    sold = {r["lot_id"]: r for r in db.q(
        f"SELECT a.lot_id, SUM(a.quantity) AS quantity, SUM(a.realized_pl) AS realized_pl, "
        f"SUM(a.cost_basis) AS cost_basis FROM {L.allocations} a JOIN {L.lots} l ON l.lot_id = a.lot_id "
        f"WHERE l.{L.acct_id} = ? GROUP BY a.lot_id", (acct_id,))}
    quotes = market.latest_quotes(db, {l["company_id"] for l in lots})
    views = [_lot_view(l, sold.get(l["lot_id"]), quotes.get(l["company_id"]), now) for l in lots]
    open_ = [v for v in views if v["lot_status"] != "CLOSED"]
    ranked = [v for v in open_ if v["return_pct"] is not None]
    best = max(ranked, key=lambda v: v["return_pct"], default=None)
    worst = min(ranked, key=lambda v: v["return_pct"], default=None)
    pick = lambda v: v and {k: v[k] for k in ("lot_id", "ticker", "company_name", "return_pct", "unrealized_pl")}
    summary = {"total_lots": len(views), "open_trades": len(open_),
               "profitable_trades": sum(1 for v in open_ if (v["unrealized_pl"] or 0) > 0),
               "loss_making_trades": sum(1 for v in open_ if (v["unrealized_pl"] or 0) < 0),
               "closed_trades": len(views) - len(open_),
               "best_trade": pick(best), "worst_trade": pick(worst),
               "total_realized_pl": realized_total(db, L, acct_id),
               "total_unrealized_pl": sum((v["unrealized_pl"] for v in open_ if v["unrealized_pl"] is not None),
                                          Decimal("0.00")),
               "has_stale_prices": any(v["price_stale"] for v in open_)}
    return {"summary": summary, "lots": views, "accounting_method": "FIFO"}


def lot_detail(db, L: Ledger, acct_id: int, lot_id: int, now: datetime | None = None) -> dict:
    now = now or utcnow()
    l = db.one(f"SELECT l.*, c.company_name, c.ticker FROM {L.lots} l JOIN companies c ON c.company_id = l.company_id "
               f"WHERE l.lot_id = ? AND l.{L.acct_id} = ?", (lot_id, acct_id))
    if not l:
        raise ApiError(404, "LOT_NOT_FOUND", "Trade not found in this portfolio.")
    allocs = db.q(f"SELECT a.allocation_id, a.sell_transaction_id, a.quantity, a.purchase_price, a.sell_price, "
                  f"a.cost_basis, a.proceeds, a.realized_pl, t.transaction_time AS sold_at FROM {L.allocations} a "
                  f"JOIN {L.transactions} t ON t.transaction_id = a.sell_transaction_id WHERE a.lot_id = ? "
                  f"ORDER BY t.transaction_time, a.allocation_id", (lot_id,))
    sold = {"realized_pl": sum((Decimal(a["realized_pl"]) for a in allocs), Decimal(0)),
            "cost_basis": sum((Decimal(a["cost_basis"]) for a in allocs), Decimal(0))} if allocs else None
    quote = market.latest_quotes(db, [l["company_id"]]).get(l["company_id"])
    return {**_lot_view(l, sold, quote, now), "sale_allocations": allocs}


def list_transactions(db, L: Ledger, acct_id: int, limit: int = 500) -> list[dict]:
    rows = db.q(f"SELECT t.transaction_id, t.company_id, c.company_name, c.ticker, t.transaction_type, t.quantity, "
                f"t.price_per_share, t.total_amount, t.transaction_time, "
                f"(SELECT SUM(a.realized_pl) FROM {L.allocations} a WHERE a.sell_transaction_id = t.transaction_id) "
                f"AS realized_pl FROM {L.transactions} t JOIN companies c ON c.company_id = t.company_id "
                f"WHERE t.{L.acct_id} = ? ORDER BY t.transaction_time DESC, t.transaction_id DESC LIMIT ?",
                (acct_id, int(limit)))
    return rows
