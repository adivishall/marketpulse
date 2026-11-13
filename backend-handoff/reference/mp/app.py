"""DEV reference server: serves the frontend + every API it calls, on SQLite.

    python -m mp.app            # from backend-handoff/reference
    open http://127.0.0.1:5000

Not the production backend. Existing market endpoints here are stand-ins that
return the same shapes as the team's Flask API.
"""
from __future__ import annotations

import os
import threading
import time
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

from flask import Flask, g, jsonify, request, send_from_directory
from flask.json.provider import DefaultJSONProvider

from . import alerts, auth, market, seed
from .db import connect_sqlite, utcnow
from .errors import ApiError
from .routes import body, features_bp

HERE = Path(__file__).resolve().parent
FRONTEND = HERE.parents[2] / "frontend"


class JSON(DefaultJSONProvider):
    sort_keys = False

    @staticmethod
    def default(o):
        if isinstance(o, Decimal):
            return float(o)
        if isinstance(o, datetime):
            return o.isoformat() + "Z"
        if isinstance(o, date):
            return o.isoformat()
        return DefaultJSONProvider.default(o)


def create_app(db_path: str | None = None, do_seed: bool = True, ticker_seconds: float = 0) -> Flask:
    app = Flask(__name__, static_folder=None)
    app.json = JSON(app)
    db_path = db_path or os.environ.get("MP_DB", str(HERE.parent / "dev.sqlite3"))
    app.config["DB_PATH"] = db_path
    boot = connect_sqlite(db_path)
    boot.conn.executescript((HERE / "schema_sqlite.sql").read_text())
    if do_seed and not boot.one("SELECT 1 AS x FROM companies LIMIT 1"):
        seed.seed(boot)
    boot.conn.close()

    @app.before_request
    def open_db():
        if request.method == "OPTIONS":
            return ("", 204)
        g.db = connect_sqlite(db_path)

    @app.teardown_request
    def close_db(_exc):
        d = g.pop("db", None)
        if d:
            d.conn.close()

    @app.after_request
    def cors(resp):
        origin = request.headers.get("Origin")
        allowed = os.environ.get("MP_CORS_ORIGINS", "*")
        if origin and (allowed == "*" or origin in allowed.split(",")):
            resp.headers["Access-Control-Allow-Origin"] = origin
            resp.headers["Vary"] = "Origin"
            resp.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
            resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS"
        return resp

    @app.errorhandler(ApiError)
    def api_error(e: ApiError):
        return jsonify(e.to_dict()), e.status

    @app.errorhandler(404)
    def nf(_e):
        return jsonify({"error": {"code": "NOT_FOUND", "message": "Not found."}}), 404

    app.register_blueprint(features_bp)

    # ---------------- stand-ins for EXISTING market endpoints ----------------
    CO = ("SELECT c.company_id, c.company_name, c.ticker, s.sector_name, c.exchange FROM companies c "
          "LEFT JOIN sectors s ON s.sector_id = c.sector_id")
    QU = ("SELECT c.company_id, c.company_name, c.ticker, s.sector_name, c.exchange, q.current_price, q.open_price, "
          "q.day_high, q.day_low, q.volume, q.last_updated FROM quotes q JOIN companies c ON c.company_id = q.company_id "
          "LEFT JOIN sectors s ON s.sector_id = c.sector_id")

    @app.get("/api/companies")
    def companies():
        return jsonify(g.db.q(CO + " ORDER BY c.company_name"))

    @app.get("/api/quotes")
    def quotes():
        return jsonify(g.db.q(QU + " ORDER BY c.company_name"))

    @app.get("/api/sectors")
    def sectors():
        return jsonify(g.db.q("SELECT s.sector_id, s.sector_name, COUNT(c.company_id) AS company_count FROM sectors s "
                              "LEFT JOIN companies c ON c.sector_id = s.sector_id GROUP BY s.sector_id, s.sector_name "
                              "ORDER BY s.sector_name"))

    @app.get("/api/company/<int:cid>")
    def company(cid):
        r = g.db.one(QU + " WHERE c.company_id = ?", (cid,))
        if not r:
            raise ApiError(404, "NOT_FOUND", "Company not found.")
        return jsonify(r)

    @app.get("/api/stock-prices")
    def stock_prices():
        lim = min(int(request.args.get("limit", 180)), 100000)
        cid = request.args.get("company_id")
        sql = "SELECT company_id, trade_date, open_price, high_price, low_price, close_price, volume FROM stock_prices"
        params: list = []
        if cid:
            sql += " WHERE company_id = ?"
            params.append(int(cid))
        sql += " ORDER BY trade_date DESC LIMIT ?"
        params.append(lim)
        return jsonify(g.db.q(sql, params))

    # ---------------- dev auth (replace with the real login system) ----------------
    @app.post("/api/auth/login")
    def login():
        b = body()
        return jsonify(auth.login(g.db, b.get("username"), b.get("password")))

    @app.post("/api/auth/register")
    def register():
        b = body()
        return jsonify(auth.register(g.db, b.get("username"), b.get("password"))), 201

    @app.post("/api/auth/logout")
    def logout():
        tok = auth.bearer()
        if tok:
            auth.logout(g.db, tok)
        return jsonify({"ok": True})

    @app.get("/api/auth/me")
    @auth.login_required
    def me():
        return jsonify(g.user)

    # ---------------- dev-only market simulator ----------------
    @app.get("/api/dev/info")
    def dev_info():
        return jsonify({"dev_mode": True, "data": "synthetic prices for local testing",
                        "ticker_seconds": ticker_seconds, "max_quote_age_minutes": market.SETTINGS.max_quote_age_minutes})

    @app.post("/api/dev/tick")
    @auth.admin_required
    def dev_tick():
        return jsonify(seed.tick(g.db))

    @app.post("/api/dev/quotes/<int:cid>")
    @auth.admin_required
    def dev_set_quote(cid):
        price = Decimal(str(body().get("current_price")))
        seed.set_quote(g.db, cid, price, utcnow())
        return jsonify({"quote": market.latest_quotes(g.db, [cid]).get(cid),
                        "alert_evaluation": alerts.evaluate_alerts(g.db, [cid])})

    # ---------------- frontend ----------------
    @app.get("/")
    def index():
        # Same-origin API when the dev server hosts the page (any port). The production
        # frontend keeps its default API_BASE from js/api.js.
        html = (FRONTEND / "index.html").read_text(encoding="utf-8")
        html = html.replace('<script src="js/api.js">', '<script>window.MP_API_BASE = location.origin;</script><script src="js/api.js">', 1)
        return html, 200, {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"}

    @app.get("/<path:p>")
    def static_files(p):
        if p.startswith("api/"):
            raise ApiError(404, "NOT_FOUND", "Not found.")
        resp = send_from_directory(FRONTEND, p)
        resp.headers["Cache-Control"] = "no-cache"  # dev: always revalidate edited JS/CSS
        return resp

    if ticker_seconds:
        def loop():
            db = connect_sqlite(db_path)
            while True:
                time.sleep(ticker_seconds)
                try:
                    seed.tick(db)  # stores new quotes, then evaluates alerts (same as the real updater should)
                except Exception as e:  # keep the simulator alive
                    print("ticker error:", e)
        threading.Thread(target=loop, daemon=True).start()
    return app


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    create_app(ticker_seconds=float(os.environ.get("MP_TICK_SECONDS", 20))).run(
        host="127.0.0.1", port=port, debug=False, threaded=True)
