"""Flask blueprint with every endpoint the new frontend features call.
See ../../API_CONTRACT.md for request/response shapes.

To use in the production app: register `features_bp`, make `g.db` a
`mp.db.DB(<mysql connection>, "mysql")` per request, and point
`auth.current_user` at your existing login system.
"""
from __future__ import annotations

from flask import Blueprint, g, jsonify, request

from . import alerts, competitions, ledger
from .auth import admin_required, login_required
from .errors import ApiError
from .ledger import PERSONAL

features_bp = Blueprint("features", __name__)


def body() -> dict:
    data = request.get_json(silent=True)
    if data is None and request.data:
        raise ApiError(400, "INVALID_JSON", "Request body must be JSON.")
    return data or {}


def personal_portfolio_id() -> int:
    r = g.db.one("SELECT portfolio_id FROM portfolios WHERE user_id = ?", (g.user["user_id"],))
    if not r:
        raise ApiError(404, "NO_PORTFOLIO", "You don't have a personal portfolio yet.")
    return r["portfolio_id"]


# ---------------------------------------------------------- personal portfolio

@features_bp.get("/api/portfolio")
@login_required
def portfolio():
    return jsonify(ledger.account_summary(g.db, PERSONAL, personal_portfolio_id()))


@features_bp.post("/api/portfolio/trades")
@login_required
def portfolio_trade():
    b = body()
    return jsonify(ledger.execute_trade(g.db, PERSONAL, personal_portfolio_id(), b.get("company_id"),
                                        b.get("side"), b.get("quantity"))), 201


@features_bp.get("/api/portfolio/transactions")
@login_required
def portfolio_transactions():
    return jsonify(ledger.list_transactions(g.db, PERSONAL, personal_portfolio_id()))


@features_bp.get("/api/portfolio/lots")
@login_required
def portfolio_lots():
    return jsonify(ledger.list_lots(g.db, PERSONAL, personal_portfolio_id()))


@features_bp.get("/api/portfolio/lots/<int:lot_id>")
@login_required
def portfolio_lot(lot_id):
    return jsonify(ledger.lot_detail(g.db, PERSONAL, personal_portfolio_id(), lot_id))


# ---------------------------------------------------------------- alerts

@features_bp.get("/api/alerts")
@login_required
def alerts_list():
    return jsonify(alerts.list_alerts(g.db, g.user["user_id"]))


@features_bp.post("/api/alerts")
@login_required
def alerts_create():
    return jsonify(alerts.create_alert(g.db, g.user["user_id"], body())), 201


@features_bp.get("/api/alerts/<int:aid>")
@login_required
def alerts_get(aid):
    return jsonify(alerts.get_alert(g.db, g.user["user_id"], aid))


@features_bp.patch("/api/alerts/<int:aid>")
@login_required
def alerts_update(aid):
    return jsonify(alerts.update_alert(g.db, g.user["user_id"], aid, body()))


@features_bp.post("/api/alerts/<int:aid>/pause")
@login_required
def alerts_pause(aid):
    return jsonify(alerts.set_paused(g.db, g.user["user_id"], aid, True))


@features_bp.post("/api/alerts/<int:aid>/resume")
@login_required
def alerts_resume(aid):
    return jsonify(alerts.set_paused(g.db, g.user["user_id"], aid, False))


@features_bp.delete("/api/alerts/<int:aid>")
@login_required
def alerts_delete(aid):
    alerts.delete_alert(g.db, g.user["user_id"], aid)
    return "", 204


@features_bp.post("/api/admin/alerts/evaluate")
@admin_required
def alerts_evaluate():
    return jsonify(alerts.evaluate_alerts(g.db))


# ---------------------------------------------------------- notifications

@features_bp.get("/api/notifications")
@login_required
def notif_list():
    a = request.args
    return jsonify(alerts.list_notifications(g.db, g.user["user_id"], unread_only=a.get("unread") == "1",
                                             limit=a.get("limit", 50), after_id=a.get("after_id")))


@features_bp.post("/api/notifications/<int:nid>/read")
@login_required
def notif_read(nid):
    alerts.mark_read(g.db, g.user["user_id"], nid)
    return jsonify({"ok": True})


@features_bp.post("/api/notifications/read-all")
@login_required
def notif_read_all():
    return jsonify({"ok": True, "updated": alerts.mark_read(g.db, g.user["user_id"])})


# ---------------------------------------------------------- competitions

@features_bp.get("/api/competitions")
@login_required
def comp_list():
    return jsonify(competitions.list_competitions(g.db, g.user))


@features_bp.post("/api/competitions")
@login_required
def comp_create():
    return jsonify(competitions.create_competition(g.db, g.user, body())), 201


@features_bp.post("/api/competitions/join-by-code")
@login_required
def comp_join_code():
    return jsonify(competitions.join_by_code(g.db, g.user, body().get("invitation_code"))), 201


@features_bp.get("/api/competitions/<int:cid>")
@login_required
def comp_get(cid):
    return jsonify(competitions.get_competition(g.db, g.user, cid))


@features_bp.post("/api/competitions/<int:cid>/join")
@login_required
def comp_join(cid):
    return jsonify(competitions.join(g.db, g.user, cid, body().get("invitation_code"))), 201


@features_bp.post("/api/competitions/<int:cid>/invitation-code")
@login_required
def comp_code(cid):
    return jsonify(competitions.regenerate_code(g.db, g.user, cid))


@features_bp.get("/api/competitions/<int:cid>/leaderboard")
@login_required
def comp_leaderboard(cid):
    competitions.get_competition(g.db, g.user, cid)  # visibility check
    return jsonify(competitions.leaderboard(g.db, cid))


@features_bp.get("/api/competitions/<int:cid>/portfolio")
@login_required
def comp_portfolio(cid):
    return jsonify(competitions.portfolio(g.db, g.user, cid))


@features_bp.post("/api/competitions/<int:cid>/trades")
@login_required
def comp_trade(cid):
    b = body()
    return jsonify(competitions.trade(g.db, g.user, cid, b.get("company_id"), b.get("side"), b.get("quantity"))), 201


@features_bp.get("/api/competitions/<int:cid>/transactions")
@login_required
def comp_transactions(cid):
    return jsonify(ledger.list_transactions(g.db, ledger.COMPETITION, competitions.portfolio_id_for(g.db, g.user, cid)))


@features_bp.get("/api/competitions/<int:cid>/lots")
@login_required
def comp_lots(cid):
    return jsonify(ledger.list_lots(g.db, ledger.COMPETITION, competitions.portfolio_id_for(g.db, g.user, cid)))


@features_bp.get("/api/competitions/<int:cid>/lots/<int:lot_id>")
@login_required
def comp_lot(cid, lot_id):
    return jsonify(ledger.lot_detail(g.db, ledger.COMPETITION, competitions.portfolio_id_for(g.db, g.user, cid), lot_id))
