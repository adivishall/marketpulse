"""Smart price alerts + in-app notifications.

Alert semantics (shown to users in the UI as well):
  PRICE_ABOVE  fires once when the price moves from below the target to at/above it.
  PRICE_BELOW  fires once when the price moves from above the target to at/below it.
  PCT_CHANGE   fires once when the % change vs. the reference price crosses the
               threshold (positive => rise to >= +x%, negative => fall to <= -x%).
               reference_period PREV_CLOSE: previous trading day's close; the
                 baseline resets each trading session (session starts at 0%).
               reference_period SINCE_CREATED: price when the alert was created.
  DAY_HIGH / DAY_LOW  recurring: fires at most once per trading session when the
               quote's day_high rises above (day_low falls below) the value seen
               at the previous evaluation in the same session. Needs real
               day_high/day_low from the data feed; skipped when missing.

Crossing detection compares the new value with `last_evaluated_value`, which is
only advanced by fresh, newer quotes. A quote is evaluated once (by its
`last_updated`), so repeated refreshes at the same level never re-fire, and
`alert_triggers(alert_id, dedupe_key)` is UNIQUE as a final guard.
"""
from __future__ import annotations

from datetime import datetime
from decimal import Decimal, InvalidOperation

from . import market
from .db import utcnow
from .errors import ApiError
from .ledger import money

TYPES = ("PRICE_ABOVE", "PRICE_BELOW", "PCT_CHANGE", "DAY_HIGH", "DAY_LOW")
EDITABLE_STATUSES = ("ACTIVE", "PAUSED")
MAX_ACTIVE_ALERTS_PER_USER = 100


def _dec(v, field, positive=True):
    try:
        d = Decimal(str(v))
    except (InvalidOperation, TypeError):
        raise ApiError(400, "INVALID_" + field.upper(), f"{field.replace('_', ' ')} must be a number.")
    if not d.is_finite() or (positive and d <= 0):
        raise ApiError(400, "INVALID_" + field.upper(), f"{field.replace('_', ' ')} must be greater than zero.")
    return d


def describe(a: dict) -> str:
    t, v, tk = a["alert_type"], a.get("target_value"), a.get("ticker", "")
    if t == "PRICE_ABOVE":
        return f"{tk} rises to or above ₹{money(v):,}"
    if t == "PRICE_BELOW":
        return f"{tk} falls to or below ₹{money(v):,}"
    if t == "PCT_CHANGE":
        ref = "previous close" if a.get("reference_period") == "PREV_CLOSE" else f"₹{money(a['reference_price']):,} (price when created)"
        word = "rises" if Decimal(v) > 0 else "falls"
        return f"{tk} {word} {abs(Decimal(v))}% from {ref}"
    if t == "DAY_HIGH":
        return f"{tk} makes a new intraday high"
    return f"{tk} makes a new intraday low"


def _validate(db, payload: dict, existing: dict | None = None) -> dict:
    t = str(payload.get("alert_type", existing and existing["alert_type"]) or "").upper()
    if t not in TYPES:
        raise ApiError(400, "INVALID_ALERT_TYPE", f"alert_type must be one of {', '.join(TYPES)}.")
    cid = payload.get("company_id", existing and existing["company_id"])
    company = db.one("SELECT company_id, ticker, company_name FROM companies WHERE company_id = ?", (cid,))
    if not company:
        raise ApiError(400, "UNKNOWN_COMPANY", "Choose a company from the list.")
    out = {"alert_type": t, "company_id": company["company_id"], "ticker": company["ticker"],
           "target_value": None, "reference_period": None}
    if t in ("PRICE_ABOVE", "PRICE_BELOW"):
        out["target_value"] = money(_dec(payload.get("target_value"), "target_value"))
    elif t == "PCT_CHANGE":
        v = _dec(payload.get("target_value"), "target_value", positive=False)
        if v == 0 or abs(v) > 100:
            raise ApiError(400, "INVALID_TARGET_VALUE", "Percentage must be non-zero and between -100 and 100.")
        out["target_value"] = v.quantize(Decimal("0.01"))
        rp = str(payload.get("reference_period") or (existing and existing["reference_period"]) or "PREV_CLOSE").upper()
        if rp not in ("PREV_CLOSE", "SINCE_CREATED"):
            raise ApiError(400, "INVALID_REFERENCE_PERIOD", "reference_period must be PREV_CLOSE or SINCE_CREATED.")
        out["reference_period"] = rp
    else:
        out["reference_period"] = "SESSION"
    pref = str(payload.get("notification_preference") or (existing and existing["notification_preference"]) or "IN_APP").upper()
    if pref not in ("IN_APP", "IN_APP_AND_BROWSER"):
        raise ApiError(400, "INVALID_NOTIFICATION_PREFERENCE", "notification_preference must be IN_APP or IN_APP_AND_BROWSER.")
    out["notification_preference"] = pref
    desc = payload.get("description", existing and existing["description"])
    out["description"] = (str(desc).strip()[:200] or None) if desc is not None else None
    exp = payload.get("expires_at", existing and existing["expires_at"])
    out["expires_at"] = None
    if exp:
        try:
            out["expires_at"] = exp if isinstance(exp, datetime) else datetime.fromisoformat(str(exp).replace("Z", "+00:00")).replace(tzinfo=None)
        except ValueError:
            raise ApiError(400, "INVALID_EXPIRES_AT", "expires_at must be an ISO date-time.")
    return out


def _baseline(db, v: dict, now: datetime, set_reference: bool = True) -> dict:
    """Reference/baseline values recorded when an alert is created or re-armed."""
    q = market.latest_quotes(db, [v["company_id"]]).get(v["company_id"])
    fresh = market.is_fresh(q, now)
    base = {"reference_price": None, "last_evaluated_price": None, "last_evaluated_value": None,
            "last_quote_time": None, "last_session_date": None, "last_evaluated_at": now}
    if set_reference and v["alert_type"] == "PCT_CHANGE" and v["reference_period"] == "SINCE_CREATED":
        if not fresh:
            raise ApiError(409, "STALE_PRICE", "A fresh price is needed to set the reference price. Try again after the next update.")
        base["reference_price"] = money(q["current_price"])
    if fresh:
        price = money(q["current_price"])
        base.update(last_evaluated_price=price, last_quote_time=q["last_updated"],
                    last_session_date=market.session_date(q["last_updated"]))
        base["last_evaluated_value"] = _metric(db, v, base, q)
    return base


def _metric(db, a: dict, state: dict, q: dict):
    """The number compared against the threshold for this alert type."""
    t = a["alert_type"]
    if t in ("PRICE_ABOVE", "PRICE_BELOW"):
        return money(q["current_price"])
    if t == "PCT_CHANGE":
        if a["reference_period"] == "SINCE_CREATED":
            ref = Decimal(a.get("reference_price") or state.get("reference_price"))
        else:
            ref = market.previous_close(db, a["company_id"], market.session_date(q["last_updated"]))
        if not ref:
            return None
        return ((Decimal(q["current_price"]) - ref) / ref * 100).quantize(Decimal("0.0001"))
    key = "day_high" if t == "DAY_HIGH" else "day_low"
    return Decimal(q[key]) if q.get(key) is not None else None


# ------------------------------------------------------------------ CRUD

def _row(db, user_id, alert_id, lock=False) -> dict:
    a = db.one("SELECT a.*, c.ticker, c.company_name FROM alerts a JOIN companies c ON c.company_id = a.company_id "
               f"WHERE a.alert_id = ? AND a.user_id = ?{db.FOR_UPDATE if lock else ''}", (alert_id, user_id))
    if not a:
        raise ApiError(404, "ALERT_NOT_FOUND", "Alert not found.")
    return a


def create_alert(db, user_id: int, payload: dict, now: datetime | None = None) -> dict:
    now = now or utcnow()
    v = _validate(db, payload)
    with db.transaction():
        n = db.one("SELECT COUNT(*) AS n FROM alerts WHERE user_id = ? AND alert_status IN ('ACTIVE','PAUSED')", (user_id,))["n"]
        if n >= MAX_ACTIVE_ALERTS_PER_USER:
            raise ApiError(400, "TOO_MANY_ALERTS", f"You can keep up to {MAX_ACTIVE_ALERTS_PER_USER} active or paused alerts.")
        b = _baseline(db, v, now)
        aid = db.x("INSERT INTO alerts (user_id, company_id, alert_type, target_value, reference_price, reference_period, "
                   "description, alert_status, notification_preference, created_at, updated_at, expires_at, "
                   "last_evaluated_price, last_evaluated_value, last_evaluated_at, last_quote_time, last_session_date) "
                   "VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                   (user_id, v["company_id"], v["alert_type"], v["target_value"], b["reference_price"], v["reference_period"],
                    v["description"], v["notification_preference"], now, now, v["expires_at"], b["last_evaluated_price"],
                    b["last_evaluated_value"], b["last_evaluated_at"], b["last_quote_time"], b["last_session_date"]))
    return get_alert(db, user_id, aid)


def update_alert(db, user_id: int, alert_id: int, payload: dict, now: datetime | None = None) -> dict:
    """Edit an ACTIVE/PAUSED alert, or re-arm a TRIGGERED/EXPIRED one by sending
    {"alert_status": "ACTIVE"}. Any change re-baselines crossing detection."""
    now = now or utcnow()
    with db.transaction():
        a = _row(db, user_id, alert_id, lock=True)
        rearm = str(payload.get("alert_status", "")).upper() == "ACTIVE" and a["alert_status"] in ("TRIGGERED", "EXPIRED")
        if a["alert_status"] not in EDITABLE_STATUSES and not rearm:
            raise ApiError(409, "ALERT_NOT_EDITABLE", "Only active or paused alerts can be edited. Re-activate it first.")
        v = _validate(db, payload, existing=a)
        if rearm and v["expires_at"] and v["expires_at"] <= now:
            v["expires_at"] = None
        b = _baseline(db, v, now)
        status = "ACTIVE" if rearm else a["alert_status"]
        db.x("UPDATE alerts SET company_id = ?, alert_type = ?, target_value = ?, reference_price = ?, reference_period = ?, "
             "description = ?, notification_preference = ?, expires_at = ?, alert_status = ?, updated_at = ?, "
             "triggered_at = CASE WHEN ? THEN NULL ELSE triggered_at END, "
             "last_evaluated_price = ?, last_evaluated_value = ?, last_evaluated_at = ?, last_quote_time = ?, last_session_date = ? "
             "WHERE alert_id = ?",
             (v["company_id"], v["alert_type"], v["target_value"], b["reference_price"], v["reference_period"], v["description"],
              v["notification_preference"], v["expires_at"], status, now, 1 if rearm else 0, b["last_evaluated_price"],
              b["last_evaluated_value"], b["last_evaluated_at"], b["last_quote_time"], b["last_session_date"], alert_id))
    return get_alert(db, user_id, alert_id)


def set_paused(db, user_id: int, alert_id: int, paused: bool, now: datetime | None = None) -> dict:
    now = now or utcnow()
    with db.transaction():
        a = _row(db, user_id, alert_id, lock=True)
        want, need = ("PAUSED", "ACTIVE") if paused else ("ACTIVE", "PAUSED")
        if a["alert_status"] != need:
            raise ApiError(409, "INVALID_STATUS_CHANGE", f"Only {need.lower()} alerts can be {'paused' if paused else 'resumed'}.")
        if paused:
            db.x("UPDATE alerts SET alert_status = 'PAUSED', updated_at = ? WHERE alert_id = ?", (now, alert_id))
        else:
            # Re-baseline so a crossing that happened while paused does not fire late.
            b = _baseline(db, a, now, set_reference=False)
            db.x("UPDATE alerts SET alert_status = 'ACTIVE', updated_at = ?, last_evaluated_price = ?, last_evaluated_value = ?, "
                 "last_evaluated_at = ?, last_quote_time = ?, last_session_date = ? WHERE alert_id = ?",
                 (now, b["last_evaluated_price"], b["last_evaluated_value"], now, b["last_quote_time"],
                  b["last_session_date"], alert_id))
    return get_alert(db, user_id, alert_id)


def delete_alert(db, user_id: int, alert_id: int) -> None:
    with db.transaction():
        _row(db, user_id, alert_id, lock=True)
        # Notifications keep their text; alert_id/trigger_id are cleared (history stays readable).
        db.x("UPDATE notifications SET alert_id = NULL, trigger_id = NULL WHERE alert_id = ?", (alert_id,))
        db.x("DELETE FROM alert_triggers WHERE alert_id = ?", (alert_id,))
        db.x("DELETE FROM alerts WHERE alert_id = ?", (alert_id,))


def _present(a: dict, q: dict | None, now: datetime, db=None) -> dict:
    out = {k: a[k] for k in ("alert_id", "company_id", "ticker", "company_name", "alert_type", "target_value",
                             "reference_price", "reference_period", "description", "alert_status",
                             "notification_preference", "created_at", "updated_at", "expires_at", "triggered_at",
                             "last_evaluated_price", "last_evaluated_at")}
    out["condition_text"] = describe(a)
    out["current_price"] = money(q["current_price"]) if q and q.get("current_price") is not None else None
    out["price_time"] = q["last_updated"] if q else None
    out["price_stale"] = not market.is_fresh(q, now)
    out["day_high"] = q.get("day_high") if q else None
    out["day_low"] = q.get("day_low") if q else None
    if a["alert_type"] == "PCT_CHANGE" and db is not None and q and out["current_price"]:
        ref = (Decimal(a["reference_price"]) if a["reference_period"] == "SINCE_CREATED" and a["reference_price"]
               else market.previous_close(db, a["company_id"], market.session_date(q["last_updated"])))
        out["reference_value"] = money(ref) if ref else None
        out["current_change_pct"] = ((out["current_price"] - ref) / ref * 100).quantize(Decimal("0.01")) if ref else None
    if a["alert_type"] in ("PRICE_ABOVE", "PRICE_BELOW") and out["current_price"]:
        out["distance_pct"] = ((Decimal(a["target_value"]) - out["current_price"]) / out["current_price"] * 100).quantize(Decimal("0.01"))
    return out


def get_alert(db, user_id: int, alert_id: int, now: datetime | None = None) -> dict:
    a = _row(db, user_id, alert_id)
    q = market.latest_quotes(db, [a["company_id"]]).get(a["company_id"])
    out = _present(a, q, now or utcnow(), db)
    out["history"] = db.q("SELECT trigger_id, trigger_price, previous_price, quote_time, triggered_at FROM alert_triggers "
                          "WHERE alert_id = ? ORDER BY triggered_at DESC LIMIT 50", (alert_id,))
    return out


def list_alerts(db, user_id: int, now: datetime | None = None) -> dict:
    now = now or utcnow()
    rows = db.q("SELECT a.*, c.ticker, c.company_name FROM alerts a JOIN companies c ON c.company_id = a.company_id "
                "WHERE a.user_id = ? ORDER BY a.created_at DESC, a.alert_id DESC", (user_id,))
    quotes = market.latest_quotes(db, {r["company_id"] for r in rows})
    alerts = [_present(r, quotes.get(r["company_id"]), now, db) for r in rows]
    counts = {s: sum(1 for a in alerts if a["alert_status"] == s) for s in ("ACTIVE", "TRIGGERED", "PAUSED", "EXPIRED")}
    history = db.q("SELECT t.trigger_id, t.alert_id, a.alert_type, c.ticker, c.company_name, t.trigger_price, t.previous_price, "
                   "t.quote_time, t.triggered_at FROM alert_triggers t JOIN alerts a ON a.alert_id = t.alert_id "
                   "JOIN companies c ON c.company_id = a.company_id WHERE a.user_id = ? ORDER BY t.triggered_at DESC LIMIT 100",
                   (user_id,))
    return {"alerts": alerts, "counts": counts, "trigger_history": history}


# ------------------------------------------------------------- evaluation

def evaluate_alerts(db, company_ids=None, now: datetime | None = None) -> dict:
    """Call right after the market-data updater commits new quotes.
    Safe to run concurrently or repeatedly: per-alert row locks + the UNIQUE
    dedupe key make a trigger happen exactly once."""
    now = now or utcnow()
    stats = {"evaluated": 0, "triggered": 0, "skipped_stale": 0, "skipped_no_new_quote": 0,
             "skipped_no_data": 0, "expired": 0}
    with db.transaction():
        stats["expired"] = db.x("UPDATE alerts SET alert_status = 'EXPIRED', updated_at = ? "
                                "WHERE alert_status IN ('ACTIVE','PAUSED') AND expires_at IS NOT NULL AND expires_at <= ?",
                                (now, now))
    sql = "SELECT DISTINCT company_id FROM alerts WHERE alert_status = 'ACTIVE'"
    cids = [r["company_id"] for r in db.q(sql)]
    if company_ids is not None:
        cids = [c for c in cids if c in {int(i) for i in company_ids}]
    quotes = market.latest_quotes(db, cids)
    for cid in cids:
        q = quotes.get(cid)
        if not market.is_fresh(q, now):
            stats["skipped_stale"] += 1
            continue
        session = market.session_date(q["last_updated"])
        with db.transaction():
            alerts = db.q("SELECT a.*, c.ticker, c.company_name FROM alerts a JOIN companies c ON c.company_id = a.company_id "
                          f"WHERE a.company_id = ? AND a.alert_status = 'ACTIVE' ORDER BY a.alert_id{db.FOR_UPDATE}", (cid,))
            for a in alerts:
                if a["last_quote_time"] is not None and q["last_updated"] <= a["last_quote_time"]:
                    stats["skipped_no_new_quote"] += 1
                    continue
                stats["evaluated"] += 1
                new_session = a["last_session_date"] != session
                prev = None if (new_session and a["alert_type"] in ("PCT_CHANGE", "DAY_HIGH", "DAY_LOW")
                                and a["reference_period"] != "SINCE_CREATED") else a["last_evaluated_value"]
                if prev is None and a["alert_type"] == "PCT_CHANGE" and a["reference_period"] == "PREV_CLOSE" and new_session:
                    prev = Decimal(0)  # each session starts at 0% vs. previous close
                cur = _metric(db, a, a, q)
                if cur is None:
                    stats["skipped_no_data"] += 1
                    db.x("UPDATE alerts SET last_evaluated_at = ? WHERE alert_id = ?", (now, a["alert_id"]))
                    continue
                fired, key = _crossed(a, prev, cur, session)
                if fired:
                    _fire(db, a, q, key, now)
                    stats["triggered"] += 1
                db.x("UPDATE alerts SET last_evaluated_price = ?, last_evaluated_value = ?, last_evaluated_at = ?, "
                     "last_quote_time = ?, last_session_date = ? WHERE alert_id = ?",
                     (money(q["current_price"]), cur, now, q["last_updated"], session, a["alert_id"]))
    return stats


def _crossed(a: dict, prev, cur, session) -> tuple[bool, str]:
    t = a["alert_type"]
    if prev is None:
        return False, ""  # need a baseline first; never fire on the very first observation
    prev, cur = Decimal(prev), Decimal(cur)
    if t == "PRICE_ABOVE":
        tgt = Decimal(a["target_value"])
        return prev < tgt <= cur, "once"
    if t == "PRICE_BELOW":
        tgt = Decimal(a["target_value"])
        return prev > tgt >= cur, "once"
    if t == "PCT_CHANGE":
        tgt = Decimal(a["target_value"])
        hit = (prev < tgt <= cur) if tgt > 0 else (prev > tgt >= cur)
        return hit, "once"
    if t == "DAY_HIGH":
        return cur > prev, f"session:{session}"
    return cur < prev, f"session:{session}"


def _fire(db, a: dict, q: dict, key: str, now: datetime) -> None:
    exists = db.one("SELECT trigger_id FROM alert_triggers WHERE alert_id = ? AND dedupe_key = ?", (a["alert_id"], key))
    if exists:
        return
    price = money(q["current_price"])
    tid = db.x("INSERT INTO alert_triggers (alert_id, dedupe_key, trigger_price, previous_price, quote_time, triggered_at) "
               "VALUES (?, ?, ?, ?, ?, ?)", (a["alert_id"], key, price, a["last_evaluated_price"], q["last_updated"], now))
    cond = describe(a)
    extra = ""
    if a["alert_type"] == "DAY_HIGH":
        extra = f" New day high ₹{money(q['day_high']):,}."
    elif a["alert_type"] == "DAY_LOW":
        extra = f" New day low ₹{money(q['day_low']):,}."
    db.x("INSERT INTO notifications (user_id, alert_id, trigger_id, title, message, notification_type, is_read, created_at, browser_push) "
         "VALUES (?, ?, ?, ?, ?, 'ALERT', 0, ?, ?)",
         (a["user_id"], a["alert_id"], tid, f"{a['ticker']} alert triggered at ₹{price:,}",
          f"Condition: {cond}.{extra} {a['company_name']} traded at ₹{price:,} "
          f"(quote of {(q['last_updated'] + market.IST).strftime('%d %b %Y, %H:%M')} IST).",
          now, 1 if a["notification_preference"] == "IN_APP_AND_BROWSER" else 0))
    if key == "once":
        db.x("UPDATE alerts SET alert_status = 'TRIGGERED', triggered_at = ?, updated_at = ? WHERE alert_id = ?",
             (now, now, a["alert_id"]))
    else:
        db.x("UPDATE alerts SET triggered_at = ?, updated_at = ? WHERE alert_id = ?", (now, now, a["alert_id"]))


# ---------------------------------------------------------- notifications

def list_notifications(db, user_id: int, unread_only=False, limit=50, after_id=None) -> dict:
    sql = ("SELECT n.notification_id, n.alert_id, n.title, n.message, n.notification_type, n.is_read, n.created_at, "
           "n.browser_push, t.trigger_price, t.quote_time FROM notifications n LEFT JOIN alert_triggers t "
           "ON t.trigger_id = n.trigger_id WHERE n.user_id = ?")
    params: list = [user_id]
    if unread_only:
        sql += " AND n.is_read = 0"
    if after_id:
        sql += " AND n.notification_id > ?"
        params.append(int(after_id))
    sql += " ORDER BY n.created_at DESC, n.notification_id DESC LIMIT ?"
    params.append(min(int(limit), 200))
    items = db.q(sql, params)
    for i in items:
        i["is_read"] = bool(i["is_read"])
        i["browser_push"] = bool(i["browser_push"])
    unread = db.one("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0", (user_id,))["n"]
    return {"notifications": items, "unread_count": unread}


def mark_read(db, user_id: int, notification_id: int | None = None) -> int:
    with db.transaction():
        if notification_id is None:
            return db.x("UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0", (user_id,))
        n = db.x("UPDATE notifications SET is_read = 1 WHERE user_id = ? AND notification_id = ?", (user_id, notification_id))
        if not n and not db.one("SELECT 1 AS x FROM notifications WHERE user_id = ? AND notification_id = ?", (user_id, notification_id)):
            raise ApiError(404, "NOTIFICATION_NOT_FOUND", "Notification not found.")
        return n
