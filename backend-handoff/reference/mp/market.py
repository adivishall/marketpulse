"""Market-data adapter: the ONLY module that reads price tables.

If your production table/column names differ (e.g. quotes live in
`stock_quotes`, or history in `price_history`), change the SQL here and every
feature (trading, lots, alerts, leaderboards) follows.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal

IST = timedelta(hours=5, minutes=30)


@dataclass
class Settings:
    # A quote older than this is "stale": trading and alert evaluation refuse it.
    max_quote_age_minutes: int = 30


SETTINGS = Settings()


def latest_quotes(db, company_ids=None) -> dict[int, dict]:
    sql = ("SELECT q.company_id, c.company_name, c.ticker, q.current_price, q.open_price, q.day_high, "
           "q.day_low, q.volume, q.last_updated FROM quotes q JOIN companies c ON c.company_id = q.company_id")
    params: list = []
    if company_ids is not None:
        ids = sorted({int(i) for i in company_ids})
        if not ids:
            return {}
        sql += " WHERE q.company_id IN (" + ",".join("?" * len(ids)) + ")"
        params = ids
    return {r["company_id"]: r for r in db.q(sql, params)}


def quote_age_minutes(quote: dict | None, now: datetime) -> float | None:
    if not quote or not quote.get("last_updated"):
        return None
    return (now - quote["last_updated"]).total_seconds() / 60


def is_fresh(quote: dict | None, now: datetime) -> bool:
    age = quote_age_minutes(quote, now)
    return (age is not None and age <= SETTINGS.max_quote_age_minutes
            and quote.get("current_price") is not None and Decimal(quote["current_price"]) > 0)


def session_date(ts: datetime) -> date:
    """Indian trading-session date of a UTC timestamp."""
    return (ts + IST).date()


def previous_close(db, company_id: int, session: date) -> Decimal | None:
    r = db.one("SELECT close_price FROM stock_prices WHERE company_id = ? AND trade_date < ? "
               "AND close_price IS NOT NULL ORDER BY trade_date DESC LIMIT 1", (company_id, session))
    return Decimal(r["close_price"]) if r else None


def closes_on_or_before(db, company_ids, when: datetime) -> dict[int, dict]:
    """Last stored daily close at or before `when`, per company (used to value
    completed competitions at their end date)."""
    out: dict[int, dict] = {}
    for cid in sorted(set(company_ids)):
        r = db.one("SELECT close_price, trade_date FROM stock_prices WHERE company_id = ? AND trade_date <= ? "
                   "AND close_price IS NOT NULL ORDER BY trade_date DESC LIMIT 1", (cid, session_date(when)))
        if r:
            out[cid] = r
    return out
