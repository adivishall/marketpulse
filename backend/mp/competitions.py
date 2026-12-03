"""Trading Arena: virtual trading competitions with independent portfolios.

Each participant gets a row in competition_portfolios funded with the
competition's starting balance. Trades go through ledger.execute_trade with the
COMPETITION ledger, so FIFO rules match the personal portfolio while the data
never touches personal tables. There are no transfer endpoints by design.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import secrets
from datetime import datetime, timedelta
from decimal import Decimal

from . import ledger, market
from .db import utcnow
from .errors import ApiError
from .ledger import COMPETITION, money, pct

# Signs invitation-code hashes; must stay the same across restarts (backend/.env).
SECRET = (os.environ.get("MP_SECRET_KEY") or os.environ.get("FLASK_SECRET_KEY") or "marketpulse-dev-only").encode()
CREATOR_ROLES = {"admin", "competition_creator"}
MIN_BALANCE, MAX_BALANCE = Decimal("1000"), Decimal("10000000")

RULES = [
    "Virtual money only. No real money, broker or payouts are involved.",
    "Every participant starts with the competition's starting balance in a separate competition portfolio.",
    "Your personal MarketPulse portfolio is never touched, and balances cannot be transferred in or out.",
    "Trades execute at the latest stored NSE price, only while the competition is active, and only if that price is "
    "fresher than {max_age} minutes.",
    "Sold shares are matched to your purchases first-in, first-out (FIFO) for realized P/L.",
    "Ranking: return % = (portfolio value − starting capital) ÷ starting capital × 100, where portfolio value = cash + "
    "holdings at the latest stored price. Ties share a rank.",
    "If a stock has no stored price, it is valued at what you paid for it and marked on the leaderboard; stale prices are "
    "marked too.",
    "When a competition ends, holdings are valued at the last stored price at or before the end time and the leaderboard is final.",
]


def code_hash(code: str) -> str:
    return hmac.new(SECRET, code.strip().upper().encode(), hashlib.sha256).hexdigest()


def new_code() -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(8))


def status_of(c: dict, now: datetime) -> str:
    if c["status"] == "CANCELLED":
        return "CANCELLED"
    if now < c["start_date"]:
        return "UPCOMING"
    return "ACTIVE" if now < c["end_date"] else "COMPLETED"


def _parse_dt(v, field):
    if isinstance(v, datetime):
        return v
    try:
        d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        raise ApiError(400, "INVALID_" + field.upper(), f"{field.replace('_', ' ')} must be an ISO date-time.")
    if d.tzinfo:
        d = (d - d.utcoffset()).replace(tzinfo=None)
    return d.replace(microsecond=0)


def can_create(user: dict) -> bool:
    return bool(CREATOR_ROLES & set(user.get("roles", [])))


def create_competition(db, user: dict, p: dict, now: datetime | None = None) -> dict:
    now = now or utcnow()
    if not can_create(user):
        raise ApiError(403, "FORBIDDEN", "Only admins and competition creators can create competitions.")
    name = str(p.get("competition_name") or "").strip()
    if not 3 <= len(name) <= 80:
        raise ApiError(400, "INVALID_NAME", "Competition name must be 3–80 characters.")
    desc = str(p.get("description") or "").strip()[:1000]
    try:
        bal = money(Decimal(str(p.get("starting_balance"))))
    except Exception:
        raise ApiError(400, "INVALID_STARTING_BALANCE", "Starting balance must be a number.")
    if not MIN_BALANCE <= bal <= MAX_BALANCE:
        raise ApiError(400, "INVALID_STARTING_BALANCE", f"Starting balance must be between ₹{MIN_BALANCE:,} and ₹{MAX_BALANCE:,}.")
    start, end = _parse_dt(p.get("start_date"), "start_date"), _parse_dt(p.get("end_date"), "end_date")
    if end <= start:
        raise ApiError(400, "INVALID_DATES", "End date must be after the start date.")
    if end <= now:
        raise ApiError(400, "INVALID_DATES", "End date must be in the future.")
    if start < now - timedelta(minutes=5):
        raise ApiError(400, "INVALID_DATES", "Start date cannot be in the past.")
    mx = p.get("max_participants")
    mx = int(mx) if mx not in (None, "", 0, "0") else None
    if mx is not None and not 2 <= mx <= 10000:
        raise ApiError(400, "INVALID_MAX_PARTICIPANTS", "Maximum participants must be between 2 and 10,000 (or empty for no limit).")
    ctype = str(p.get("competition_type") or "PUBLIC").upper()
    if ctype not in ("PUBLIC", "PRIVATE"):
        raise ApiError(400, "INVALID_TYPE", "competition_type must be PUBLIC or PRIVATE.")
    code = None
    if ctype == "PRIVATE":
        code = str(p.get("invitation_code") or "").strip().upper() or new_code()
        if not (6 <= len(code) <= 20 and code.isalnum()):
            raise ApiError(400, "INVALID_INVITATION_CODE", "Invitation code must be 6–20 letters or digits.")
    late = 1 if p.get("allow_late_join") in (True, 1, "1", "true", "on") else 0
    with db.transaction():
        if code and db.one("SELECT 1 AS x FROM competitions WHERE invitation_code_hash = ?", (code_hash(code),)):
            raise ApiError(409, "CODE_IN_USE", "That invitation code is already used. Pick another or leave it blank.")
        cid = db.x("INSERT INTO competitions (competition_name, description, creator_user_id, starting_balance, start_date, "
                   "end_date, max_participants, competition_type, invitation_code_hash, allow_late_join, status, created_at) "
                   "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SCHEDULED', ?)",
                   (name, desc, user["user_id"], bal, start, end, mx, ctype, code_hash(code) if code else None, late, now))
    out = get_competition(db, user, cid, now)
    if code:
        out["invitation_code"] = code  # plaintext returned ONCE; only the HMAC is stored
    return out


def regenerate_code(db, user: dict, cid: int) -> dict:
    with db.transaction():
        c = _comp(db, cid, lock=True)
        if c["creator_user_id"] != user["user_id"] and "admin" not in user.get("roles", []):
            raise ApiError(403, "FORBIDDEN", "Only the creator can manage the invitation code.")
        if c["competition_type"] != "PRIVATE":
            raise ApiError(400, "NOT_PRIVATE", "Public competitions have no invitation code.")
        code = new_code()
        db.x("UPDATE competitions SET invitation_code_hash = ? WHERE competition_id = ?", (code_hash(code), cid))
    return {"competition_id": cid, "invitation_code": code}


def _comp(db, cid, lock=False) -> dict:
    c = db.one(f"SELECT * FROM competitions WHERE competition_id = ?{db.FOR_UPDATE if lock else ''}", (cid,))
    if not c:
        raise ApiError(404, "COMPETITION_NOT_FOUND", "Competition not found.")
    return c


def _membership(db, cid, user_id):
    return db.one("SELECT p.participant_status, p.joined_at, cp.competition_portfolio_id FROM competition_participants p "
                  "JOIN competition_portfolios cp ON cp.competition_id = p.competition_id AND cp.user_id = p.user_id "
                  "WHERE p.competition_id = ? AND p.user_id = ?", (cid, user_id))


def _can_view(c, user, member) -> bool:
    return (c["competition_type"] == "PUBLIC" or member is not None or c["creator_user_id"] == user["user_id"]
            or "admin" in user.get("roles", []))


def _card(db, c: dict, user: dict, now: datetime, member=None, count=None) -> dict:
    st = status_of(c, now)
    total = (c["end_date"] - c["start_date"]).total_seconds()
    elapsed = min(max((now - c["start_date"]).total_seconds(), 0), total)
    if count is None:
        count = db.one("SELECT COUNT(*) AS n FROM competition_participants WHERE competition_id = ?", (c["competition_id"],))["n"]
    joinable = (member is None and st in ("UPCOMING", "ACTIVE") and (st == "UPCOMING" or c["allow_late_join"])
                and (c["max_participants"] is None or count < c["max_participants"]))
    return {"competition_id": c["competition_id"], "competition_name": c["competition_name"], "description": c["description"],
            "starting_balance": money(c["starting_balance"]), "start_date": c["start_date"], "end_date": c["end_date"],
            "max_participants": c["max_participants"], "participant_count": count, "competition_type": c["competition_type"],
            "allow_late_join": bool(c["allow_late_join"]), "status": st,
            "seconds_to_start": max(int((c["start_date"] - now).total_seconds()), 0),
            "seconds_remaining": max(int((c["end_date"] - now).total_seconds()), 0),
            "progress_pct": round(elapsed / total * 100, 1) if total else 0,
            "is_joined": member is not None, "is_creator": c["creator_user_id"] == user["user_id"],
            "can_join": joinable, "is_full": c["max_participants"] is not None and count >= c["max_participants"]}


def list_competitions(db, user: dict, now: datetime | None = None) -> dict:
    now = now or utcnow()
    rows = db.q("SELECT c.*, (SELECT COUNT(*) FROM competition_participants p WHERE p.competition_id = c.competition_id) AS n, "
                "(SELECT 1 FROM competition_participants p WHERE p.competition_id = c.competition_id AND p.user_id = ?) AS joined "
                "FROM competitions c WHERE c.competition_type = 'PUBLIC' OR c.creator_user_id = ? OR EXISTS "
                "(SELECT 1 FROM competition_participants p WHERE p.competition_id = c.competition_id AND p.user_id = ?) "
                "ORDER BY c.start_date DESC", (user["user_id"], user["user_id"], user["user_id"]))
    cards = []
    for r in rows:
        card = _card(db, r, user, now, member=True if r["joined"] else None, count=r["n"])
        if r["joined"] and card["status"] != "CANCELLED":
            lb = leaderboard(db, r["competition_id"], now, comp=r)
            me = next((x for x in lb["rows"] if x["user_id"] == user["user_id"]), None)
            card["my_rank"], card["my_return_pct"] = (me["rank"], me["return_pct"]) if me else (None, None)
        cards.append(card)
    return {"competitions": cards, "can_create": can_create(user)}


def get_competition(db, user: dict, cid: int, now: datetime | None = None) -> dict:
    now = now or utcnow()
    c = _comp(db, cid)
    member = _membership(db, cid, user["user_id"])
    if not _can_view(c, user, member):
        raise ApiError(404, "COMPETITION_NOT_FOUND", "Competition not found.")  # don't reveal private ones
    out = _card(db, c, user, now, member)
    out["rules"] = [r.format(max_age=market.SETTINGS.max_quote_age_minutes) for r in RULES]
    out["scoring"] = {"metric": "return_pct", "formula": "(portfolio value − starting capital) / starting capital × 100",
                      "tiebreak": "equal return % shares the rank; listed by earlier join time"}
    out["creator"] = db.one("SELECT username FROM users WHERE user_id = ?", (c["creator_user_id"],))["username"]
    return out


def join(db, user: dict, cid: int, code: str | None = None, now: datetime | None = None) -> dict:
    now = now or utcnow()
    with db.transaction():
        c = _comp(db, cid, lock=True)  # serialises joins => max_participants can't be exceeded
        st = status_of(c, now)
        if c["competition_type"] == "PRIVATE":
            if not code or not hmac.compare_digest(code_hash(code), c["invitation_code_hash"] or ""):
                raise ApiError(403, "INVALID_INVITATION_CODE", "This is a private competition. Enter a valid invitation code.")
        if _membership(db, cid, user["user_id"]):
            raise ApiError(409, "ALREADY_JOINED", "You have already joined this competition.")
        if st in ("COMPLETED", "CANCELLED"):
            raise ApiError(409, "COMPETITION_CLOSED", "This competition is no longer open.")
        if st == "ACTIVE" and not c["allow_late_join"]:
            raise ApiError(409, "JOIN_DEADLINE_PASSED", "This competition has already started and does not allow late joining.")
        n = db.one("SELECT COUNT(*) AS n FROM competition_participants WHERE competition_id = ?", (cid,))["n"]
        if c["max_participants"] is not None and n >= c["max_participants"]:
            raise ApiError(409, "COMPETITION_FULL", "This competition is full.")
        bal = money(c["starting_balance"])
        db.x("INSERT INTO competition_participants (competition_id, user_id, joined_at, starting_balance, participant_status) "
             "VALUES (?, ?, ?, ?, 'ACTIVE')", (cid, user["user_id"], now, bal))
        db.x("INSERT INTO competition_portfolios (competition_id, user_id, cash_balance, created_at, updated_at) "
             "VALUES (?, ?, ?, ?, ?)", (cid, user["user_id"], bal, now, now))
    return get_competition(db, user, cid, now)


def join_by_code(db, user: dict, code: str, now: datetime | None = None) -> dict:
    c = db.one("SELECT competition_id FROM competitions WHERE invitation_code_hash = ?", (code_hash(code or ""),))
    if not code or not c:
        raise ApiError(404, "INVALID_INVITATION_CODE", "No competition matches that invitation code.")
    return join(db, user, c["competition_id"], code, now)


def _valuation_prices(db, c, company_ids, now):
    """One price per company, shared by every participant (consistent valuation)."""
    st = status_of(c, now)
    quotes = market.latest_quotes(db, company_ids)
    prices = {}
    if st == "COMPLETED":
        closes = market.closes_on_or_before(db, company_ids, c["end_date"])
        for cid in company_ids:
            q, cl = quotes.get(cid), closes.get(cid)
            cands = []
            if q and q.get("current_price") is not None and q["last_updated"] <= c["end_date"]:
                cands.append((q["last_updated"], Decimal(q["current_price"])))
            if cl:
                cands.append((datetime.combine(cl["trade_date"], datetime.min.time()) + timedelta(hours=10), Decimal(cl["close_price"])))
            if cands:
                t, p = max(cands)
                prices[cid] = {"price": money(p), "as_of": t, "stale": False}
        return prices, "END_OF_COMPETITION"
    for cid in company_ids:
        q = quotes.get(cid)
        if q and q.get("current_price") is not None:
            prices[cid] = {"price": money(q["current_price"]), "as_of": q["last_updated"], "stale": not market.is_fresh(q, now)}
    return prices, "LATEST_QUOTE"


def leaderboard(db, cid: int, now: datetime | None = None, comp: dict | None = None) -> dict:
    now = now or utcnow()
    c = comp or _comp(db, cid)
    parts = db.q("SELECT p.user_id, u.username, p.joined_at, p.starting_balance, p.participant_status, "
                 "cp.competition_portfolio_id, cp.cash_balance FROM competition_participants p "
                 "JOIN users u ON u.user_id = p.user_id JOIN competition_portfolios cp "
                 "ON cp.competition_id = p.competition_id AND cp.user_id = p.user_id WHERE p.competition_id = ?", (cid,))
    hold = db.q("SELECT h.competition_portfolio_id, h.company_id, c.ticker, h.quantity, h.average_buy_price "
                "FROM competition_holdings h JOIN competition_portfolios cp ON cp.competition_portfolio_id = h.competition_portfolio_id "
                "JOIN companies c ON c.company_id = h.company_id WHERE cp.competition_id = ?", (cid,))
    trades = {r["competition_portfolio_id"]: r["n"] for r in db.q(
        "SELECT t.competition_portfolio_id, COUNT(*) AS n FROM competition_transactions t JOIN competition_portfolios cp "
        "ON cp.competition_portfolio_id = t.competition_portfolio_id WHERE cp.competition_id = ? "
        "GROUP BY t.competition_portfolio_id", (cid,))}
    prices, basis = _valuation_prices(db, c, sorted({h["company_id"] for h in hold}), now)
    by_pf: dict[int, list] = {}
    for h in hold:
        by_pf.setdefault(h["competition_portfolio_id"], []).append(h)
    rows = []
    for p in parts:
        hv, stale, unpriced = Decimal("0.00"), set(), set()
        for h in by_pf.get(p["competition_portfolio_id"], []):
            pr = prices.get(h["company_id"])
            if pr is None:
                unpriced.add(h["ticker"])
                hv += money(Decimal(h["average_buy_price"]) * int(h["quantity"]))
            else:
                if pr["stale"]:
                    stale.add(h["ticker"])
                hv += money(pr["price"] * int(h["quantity"]))
        start = money(p["starting_balance"])
        value = money(p["cash_balance"]) + hv
        rows.append({"user_id": p["user_id"], "username": p["username"], "participant_status": p["participant_status"],
                     "joined_at": p["joined_at"], "starting_capital": start, "cash_balance": money(p["cash_balance"]),
                     "holdings_value": hv, "portfolio_value": value, "profit_loss": value - start,
                     "return_pct": pct(value - start, start), "trade_count": trades.get(p["competition_portfolio_id"], 0),
                     "stale_tickers": sorted(stale), "unpriced_tickers": sorted(unpriced), "rank": None})
    ranked = sorted((r for r in rows if r["participant_status"] == "ACTIVE"),
                    key=lambda r: (-r["return_pct"], r["joined_at"], r["user_id"]))
    prev, rank = None, 0
    for i, r in enumerate(ranked, 1):
        if r["return_pct"] != prev:
            rank, prev = i, r["return_pct"]
        r["rank"] = rank
    others = [r for r in rows if r["participant_status"] != "ACTIVE"]
    return {"competition_id": cid, "status": status_of(c, now), "valuation_basis": basis, "computed_at": now,
            "final": status_of(c, now) == "COMPLETED",
            "price_as_of": max((p["as_of"] for p in prices.values()), default=None),
            "rows": ranked + others}


# ------------------------------------------------------ competition portfolio

def portfolio_id_for(db, user: dict, cid: int) -> int:
    c = _comp(db, cid)
    m = _membership(db, cid, user["user_id"])
    if not m:
        if not _can_view(c, user, m):
            raise ApiError(404, "COMPETITION_NOT_FOUND", "Competition not found.")
        raise ApiError(403, "NOT_A_PARTICIPANT", "Join this competition to get a competition portfolio.")
    return m["competition_portfolio_id"]


def portfolio(db, user: dict, cid: int, now: datetime | None = None) -> dict:
    now = now or utcnow()
    pid = portfolio_id_for(db, user, cid)
    c = _comp(db, cid)
    s = ledger.account_summary(db, COMPETITION, pid, now)
    start = money(c["starting_balance"])
    lb = leaderboard(db, cid, now, comp=c)
    me = next((r for r in lb["rows"] if r["user_id"] == user["user_id"]), None)
    s.update(starting_capital=start, competition_status=status_of(c, now),
             leaderboard_value=me and me["portfolio_value"], return_pct=me and me["return_pct"],
             rank=me and me["rank"], participant_count=len(lb["rows"]))
    return s


def trade(db, user: dict, cid: int, company_id, side, quantity, now: datetime | None = None) -> dict:
    now = now or utcnow()
    with db.transaction():
        c = _comp(db, cid)
        m = _membership(db, cid, user["user_id"])
        if not m:
            raise ApiError(403, "NOT_A_PARTICIPANT", "Join this competition before trading in it.")
        if m["participant_status"] != "ACTIVE":
            raise ApiError(403, "PARTICIPANT_INACTIVE", "Your participation in this competition is not active.")
        st = status_of(c, now)
        if st != "ACTIVE":
            raise ApiError(409, "COMPETITION_NOT_ACTIVE",
                           "Trading opens when the competition starts." if st == "UPCOMING" else "This competition has ended; trading is closed.")
        return ledger.execute_trade(db, COMPETITION, m["competition_portfolio_id"], company_id, side, quantity, now)
