
import os
from itsdangerous import URLSafeTimedSerializer, BadSignature, SignatureExpired
from werkzeug.security import generate_password_hash, check_password_hash

from flask import Flask, jsonify, request
from flask_cors import CORS
import mysql.connector
from decimal import Decimal, ROUND_HALF_UP
from datetime import date, datetime, timezone, timedelta

app = Flask(__name__)
CORS(app)

from db_config import DB_CONFIG  # loads backend/.env (DB password, secret key)

_secret = os.environ.get("FLASK_SECRET_KEY")
if not _secret:
    # No key configured: use a random one so nothing guessable signs tokens.
    # Users then have to sign in again after every server restart.
    import secrets
    _secret = secrets.token_hex(32)
    print("WARNING: FLASK_SECRET_KEY is not set in backend/.env; "
          "logins will reset when the server restarts.")
app.config["SECRET_KEY"] = _secret

token_serializer = URLSafeTimedSerializer(
    app.config["SECRET_KEY"],
    salt="marketpulse-auth"
)


CENT = Decimal("0.01")
FOUR_PLACES = Decimal("0.0001")


# ==============================
# DATABASE HELPERS
# ==============================

def get_db_connection():
    return mysql.connector.connect(**DB_CONFIG)


def money(value):
    return Decimal(str(value)).quantize(
        CENT, rounding=ROUND_HALF_UP
    )


def make_json_safe(rows):
    result = []

    for row in rows:
        item = {}

        for key, value in row.items():
            if isinstance(value, Decimal):
                item[key] = float(value)
            elif isinstance(value, datetime):
                # DATETIME columns hold UTC; mark them so browsers convert
                # to local time correctly.
                item[key] = iso_utc(value)
            elif isinstance(value, date):
                item[key] = value.isoformat()
            else:
                item[key] = value

        result.append(item)

    return result


def fetch_all(query, params=()):
    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute(query, params)
        return make_json_safe(cursor.fetchall())

    finally:
        if cursor is not None:
            cursor.close()
        connection.close()


def get_stale_limit():
    return int(os.environ.get(
        "MAX_QUOTE_AGE_MINUTES",
        os.environ.get("VITE_MAX_QUOTE_AGE_MINUTES", "30")
    ))


def normalize_datetime(value):
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def iso_utc(value):
    value = normalize_datetime(value)

    if value is None:
        return None

    return value.isoformat().replace("+00:00", "Z")


# ==============================
# FIFO ACCOUNTING HELPERS
# ==============================

def reconstruct_fifo_lots(cursor, portfolio_id, company_id, lock=False):
    """
    Reconstruct remaining purchase lots from BUY and SELL transactions.

    Each BUY transaction creates one lot.
    Each SELL transaction consumes the oldest available lots.
    """

    query = """
        SELECT
            transaction_id,
            transaction_type,
            quantity,
            price_per_share,
            transaction_time
        FROM transactions
        WHERE portfolio_id = %s
          AND company_id = %s
        ORDER BY transaction_time ASC, transaction_id ASC
    """

    if lock:
        query += " FOR UPDATE"

    cursor.execute(query, (portfolio_id, company_id))
    transactions = cursor.fetchall()

    lots = []

    for transaction in transactions:

        transaction_type = transaction["transaction_type"]
        quantity = int(transaction["quantity"])

        if transaction_type == "BUY":

            lots.append({
                "lot_id": transaction["transaction_id"],
                "purchase_timestamp": transaction["transaction_time"],
                "purchase_price": money(
                    transaction["price_per_share"]
                ),
                "original_quantity": quantity,
                "remaining_quantity": quantity
            })

        elif transaction_type == "SELL":

            remaining_to_sell = quantity

            for lot in lots:

                if remaining_to_sell <= 0:
                    break

                available = lot["remaining_quantity"]

                if available <= 0:
                    continue

                consumed = min(available, remaining_to_sell)

                lot["remaining_quantity"] -= consumed
                remaining_to_sell -= consumed

            if remaining_to_sell > 0:
                raise ValueError(
                    "Transaction history is inconsistent: "
                    "a sale exceeds the available purchase lots."
                )

    return lots


def calculate_fifo_allocations(lots, quantity, sell_price):
    """
    Calculate FIFO sale allocations without modifying the original lots.
    """

    remaining_to_sell = quantity
    allocations = []

    for lot in lots:

        if remaining_to_sell <= 0:
            break

        available = int(lot["remaining_quantity"])

        if available <= 0:
            continue

        sold_quantity = min(available, remaining_to_sell)

        purchase_price = money(lot["purchase_price"])
        sale_price = money(sell_price)

        cost_basis = money(purchase_price * sold_quantity)
        sale_value = money(sale_price * sold_quantity)
        realized_pl = money(sale_value - cost_basis)

        remaining_after_sale = available - sold_quantity

        allocations.append({
            "lot_id": lot["lot_id"],
            "purchase_timestamp": iso_utc(
                lot["purchase_timestamp"]
            ),
            "quantity": sold_quantity,
            "purchase_price": float(purchase_price),
            "sell_price": float(sale_price),
            "cost_basis": float(cost_basis),
            "realized_pl": float(realized_pl),
            "remaining_quantity": remaining_after_sale,
            "lot_status": (
                "CLOSED"
                if remaining_after_sale == 0
                else "PARTIALLY_SOLD"
            )
        })

        remaining_to_sell -= sold_quantity

    if remaining_to_sell > 0:
        raise ValueError("Insufficient shares available for sale.")

    total_cost_basis = money(sum(
        (
            Decimal(str(allocation["cost_basis"]))
            for allocation in allocations
        ),
        Decimal("0")
    ))

    total_realized_pl = money(sum(
        (
            Decimal(str(allocation["realized_pl"]))
            for allocation in allocations
        ),
        Decimal("0")
    ))

    return allocations, total_cost_basis, total_realized_pl


def get_remaining_lot_cost(lots):
    """
    Calculate the remaining cost of all open FIFO lots.
    """

    total = Decimal("0")
    remaining_quantity = 0

    for lot in lots:
        quantity = int(lot["remaining_quantity"])

        if quantity > 0:
            total += money(lot["purchase_price"] * quantity)
            remaining_quantity += quantity

    return money(total), remaining_quantity


# ==============================
# AUTHENTICATION HELPERS
# ==============================

def auth_error(code, message, status):
    return jsonify({
        "error": {
            "code": code,
            "message": message
        }
    }), status


def get_user_roles(user_id):
    """Roles from the user_roles table (migration 004). Empty before the migration."""
    connection = get_db_connection()
    cursor = connection.cursor()

    try:
        cursor.execute(
            "SELECT role FROM user_roles WHERE user_id = %s ORDER BY role",
            (user_id,)
        )
        return [row[0] for row in cursor.fetchall()]

    except mysql.connector.Error:
        return []

    finally:
        cursor.close()
        connection.close()


def create_auth_response(user_id, username):
    token = token_serializer.dumps({
        "user_id": user_id
    })

    return jsonify({
        "token": token,
        "user": {
            "user_id": user_id,
            "username": username,
            "roles": get_user_roles(user_id)
        }
    })


def get_authenticated_user():
    auth_header = request.headers.get("Authorization", "")

    if not auth_header.startswith("Bearer "):
        return None, auth_error(
            "UNAUTHORIZED",
            "Authentication required",
            401
        )

    token = auth_header.split(" ", 1)[1]

    try:
        data = token_serializer.loads(token, max_age=86400)
        user_id = data.get("user_id")

    except (BadSignature, SignatureExpired):
        return None, auth_error(
            "INVALID_TOKEN",
            "Invalid or expired authentication token",
            401
        )

    connection = get_db_connection()
    cursor = connection.cursor(dictionary=True)

    try:
        cursor.execute(
            "SELECT user_id, username FROM users WHERE user_id = %s",
            (user_id,)
        )

        user = cursor.fetchone()

        if not user:
            return None, auth_error(
                "USER_NOT_FOUND",
                "User account not found",
                401
            )

        return user, None

    finally:
        cursor.close()
        connection.close()


# ==============================
# AUTHENTICATION ROUTES
# ==============================

@app.route("/api/auth/register", methods=["POST"])
def register():

    data = request.get_json(silent=True) or {}

    username = data.get("username", "")
    password = data.get("password", "")

    if not isinstance(username, str) or not isinstance(password, str):
        return auth_error("INVALID_INPUT", "Invalid input", 400)

    username = username.strip()

    if len(username) < 3 or len(username) > 30:
        return auth_error(
            "INVALID_USERNAME",
            "Username must contain 3 to 30 characters",
            400
        )

    if len(password) < 8:
        return auth_error(
            "WEAK_PASSWORD",
            "Password must contain at least 8 characters",
            400
        )

    password_hash = generate_password_hash(password)

    connection = get_db_connection()
    cursor = connection.cursor()

    try:
        connection.start_transaction()

        cursor.execute(
            """
            INSERT INTO users (username, password_hash)
            VALUES (%s, %s)
            """,
            (username, password_hash)
        )

        user_id = cursor.lastrowid

        cursor.execute(
            """
            INSERT INTO portfolios (user_id)
            VALUES (%s)
            """,
            (user_id,)
        )

        connection.commit()

        return create_auth_response(user_id, username), 201

    except mysql.connector.IntegrityError:
        connection.rollback()

        return auth_error(
            "USERNAME_TAKEN",
            "This username is already registered",
            409
        )

    except mysql.connector.Error:
        connection.rollback()

        return auth_error(
            "DATABASE_ERROR",
            "Registration failed. Please try again.",
            500
        )

    finally:
        cursor.close()
        connection.close()


@app.route("/api/auth/login", methods=["POST"])
def login():

    data = request.get_json(silent=True) or {}

    username = data.get("username", "")
    password = data.get("password", "")

    if not isinstance(username, str) or not isinstance(password, str):
        return auth_error("INVALID_INPUT", "Invalid input", 400)

    connection = get_db_connection()
    cursor = connection.cursor(dictionary=True)

    try:
        cursor.execute(
            """
            SELECT user_id, username, password_hash
            FROM users
            WHERE username = %s
            """,
            (username,)
        )

        user = cursor.fetchone()

        if not user or not check_password_hash(
            user["password_hash"], password
        ):
            return auth_error(
                "INVALID_CREDENTIALS",
                "Invalid username or password",
                401
            )

        return create_auth_response(
            user["user_id"],
            user["username"]
        )

    finally:
        cursor.close()
        connection.close()


@app.route("/api/auth/me", methods=["GET"])
def get_me():

    user, error = get_authenticated_user()

    if error:
        return error

    return jsonify({
        "user_id": user["user_id"],
        "username": user["username"],
        "roles": get_user_roles(user["user_id"])
    })


@app.route("/api/auth/logout", methods=["POST"])
def logout():

    return jsonify({
        "success": True,
        "message": "Logged out successfully"
    })


# ==============================
# MARKET DATA ROUTES
# ==============================

@app.route("/")
def home():
    return jsonify({
        "message": "Stock Market Data Analysis API",
        "status": "running",
        "endpoints": [
            "/api/companies",
            "/api/quotes",
            "/api/stock-prices",
            "/api/sectors",
            "/api/company/<id>",
            "/api/auth/register",
            "/api/auth/login",
            "/api/auth/me",
            "/api/auth/logout",
            "/api/portfolio",
            "/api/portfolio/transactions",
            "/api/portfolio/trades/preview",
            "/api/portfolio/trades",
            "/api/portfolio/lots",
            "/api/watchlist",
            "/api/alerts",
            "/api/notifications",
            "/api/competitions"
        ]
    })


@app.route("/api/companies")
def get_companies():
    query = """
        SELECT
            c.company_id,
            c.company_name,
            c.ticker,
            c.exchange,
            c.sector_id,
            s.sector_name
        FROM companies c
        JOIN sectors s ON c.sector_id = s.sector_id
        ORDER BY c.company_name
    """

    return jsonify(fetch_all(query))


@app.route("/api/quotes")
def get_quotes():
    query = """
        SELECT
            c.company_id,
            c.company_name,
            c.ticker,
            s.sector_name,
            q.current_price,
            q.open_price,
            q.day_high,
            q.day_low,
            q.volume,
            q.last_updated
        FROM companies c
        JOIN sectors s ON c.sector_id = s.sector_id
        JOIN current_quotes q ON c.company_id = q.company_id
        ORDER BY c.company_name
    """

    return jsonify(fetch_all(query))


@app.route("/api/stock-prices")
def get_stock_prices():
    company_id = request.args.get("company_id", type=int)
    limit = request.args.get("limit", default=500, type=int)

    if limit is None or limit < 1:
        return jsonify({"error": "limit must be a positive integer"}), 400

    limit = min(limit, 5000)

    query = """
        SELECT
            c.company_id,
            c.company_name,
            c.ticker,
            sp.trade_date,
            sp.open_price,
            sp.high_price,
            sp.low_price,
            sp.close_price,
            sp.volume
        FROM stock_prices sp
        JOIN companies c ON sp.company_id = c.company_id
    """

    params = []

    if company_id is not None:
        query += " WHERE c.company_id = %s"
        params.append(company_id)

    query += " ORDER BY sp.trade_date DESC, c.company_name LIMIT %s"
    params.append(limit)

    return jsonify(fetch_all(query, tuple(params)))


@app.route("/api/sectors")
def get_sectors():
    query = """
        SELECT
            s.sector_id,
            s.sector_name,
            COUNT(c.company_id) AS company_count
        FROM sectors s
        LEFT JOIN companies c ON s.sector_id = c.sector_id
        GROUP BY s.sector_id, s.sector_name
        ORDER BY s.sector_name
    """

    return jsonify(fetch_all(query))


@app.route("/api/company/<int:company_id>")
def get_company(company_id):
    query = """
        SELECT
            c.company_id,
            c.company_name,
            c.ticker,
            c.exchange,
            c.sector_id,
            s.sector_name,
            q.current_price,
            q.open_price,
            q.day_high,
            q.day_low,
            q.volume,
            q.last_updated
        FROM companies c
        JOIN sectors s ON c.sector_id = s.sector_id
        LEFT JOIN current_quotes q ON c.company_id = q.company_id
        WHERE c.company_id = %s
    """

    rows = fetch_all(query, (company_id,))

    if not rows:
        return jsonify({"error": "Company not found"}), 404

    return jsonify(rows[0])


# ==============================
# PERSONAL PORTFOLIO ROUTE
# ==============================

@app.route("/api/portfolio", methods=["GET"])
def get_portfolio():

    user, error = get_authenticated_user()

    if error:
        return error

    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute("SET time_zone = '+00:00'")

        cursor.execute(
            """
            SELECT portfolio_id, cash_balance, updated_at
            FROM portfolios
            WHERE user_id = %s
            """,
            (user["user_id"],)
        )

        portfolio = cursor.fetchone()

        if not portfolio:
            return auth_error(
                "PORTFOLIO_NOT_FOUND",
                "Portfolio not found",
                404
            )

        portfolio_id = portfolio["portfolio_id"]
        cash_balance = Decimal(str(portfolio["cash_balance"]))

        cursor.execute(
            """
            SELECT
                h.company_id,
                c.company_name,
                c.ticker,
                s.sector_name,
                h.quantity,
                h.average_buy_price,
                q.current_price,
                q.last_updated AS price_time
            FROM holdings h
            JOIN companies c ON h.company_id = c.company_id
            LEFT JOIN sectors s ON c.sector_id = s.sector_id
            LEFT JOIN current_quotes q ON h.company_id = q.company_id
            WHERE h.portfolio_id = %s
              AND h.quantity > 0
            ORDER BY c.company_name
            """,
            (portfolio_id,)
        )

        holding_rows = cursor.fetchall()

        cursor.execute(
            """
            SELECT COALESCE(SUM(realized_pnl), 0) AS realized_pl
            FROM transactions
            WHERE portfolio_id = %s
              AND transaction_type = 'SELL'
            """,
            (portfolio_id,)
        )

        realized_row = cursor.fetchone()
        realized_pl = Decimal(str(realized_row["realized_pl"]))

        stale_limit = get_stale_limit()
        now_utc = datetime.now(timezone.utc)

        holdings = []
        total_invested = Decimal("0")
        total_market_value = Decimal("0")
        total_unrealized_pl = Decimal("0")
        has_stale_prices = False

        for row in holding_rows:

            quantity = int(row["quantity"])
            average_buy_price = Decimal(str(row["average_buy_price"]))

            invested = average_buy_price * quantity
            total_invested += invested

            latest_price = (
                Decimal(str(row["current_price"]))
                if row["current_price"] is not None
                else None
            )

            price_time = normalize_datetime(row["price_time"])

            price_available = (
                latest_price is not None and latest_price > 0
            )

            price_stale = (
                not price_available
                or price_time is None
                or now_utc - price_time > timedelta(minutes=stale_limit)
            )

            if price_stale:
                has_stale_prices = True

            if price_available:
                market_value = latest_price * quantity
                unrealized_pl = market_value - invested

                return_pct = (
                    (unrealized_pl / invested) * Decimal("100")
                    if invested > 0 else None
                )

                total_market_value += market_value
                total_unrealized_pl += unrealized_pl

            else:
                market_value = None
                unrealized_pl = None
                return_pct = None

            holdings.append({
                "company_id": row["company_id"],
                "company_name": row["company_name"],
                "ticker": row["ticker"],
                "sector_name": row["sector_name"],
                "quantity": quantity,
                "average_buy_price": float(average_buy_price),
                "invested": float(invested),
                "latest_price": (
                    float(latest_price)
                    if latest_price is not None else None
                ),
                "price_time": iso_utc(price_time),
                "price_stale": price_stale,
                "price_available": price_available,
                "market_value": (
                    float(market_value)
                    if market_value is not None else None
                ),
                "unrealized_pl": (
                    float(unrealized_pl)
                    if unrealized_pl is not None else None
                ),
                "return_pct": (
                    float(return_pct)
                    if return_pct is not None else None
                ),
                "weight_pct": None
            })

        total_value = cash_balance + total_market_value

        for holding in holdings:
            if total_value > 0 and holding["market_value"] is not None:
                holding["weight_pct"] = (
                    holding["market_value"] / float(total_value)
                ) * 100

        updated_at = normalize_datetime(portfolio["updated_at"])

        return jsonify({
            "cash_balance": float(cash_balance),
            "holdings": holdings,
            "invested": float(total_invested),
            "market_value": float(total_market_value),
            "total_value": float(total_value),
            "unrealized_pl": float(total_unrealized_pl),
            "realized_pl": float(realized_pl),
            "valuation_has_stale_prices": has_stale_prices,
            "updated_at": iso_utc(updated_at)
        })

    finally:
        if cursor is not None:
            cursor.close()

        connection.close()


# ==============================
# PORTFOLIO TRANSACTION HISTORY
# ==============================

@app.route("/api/portfolio/transactions", methods=["GET"])
def get_portfolio_transactions():

    user, error = get_authenticated_user()

    if error:
        return error

    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute("SET time_zone = '+00:00'")

        cursor.execute(
            """
            SELECT portfolio_id
            FROM portfolios
            WHERE user_id = %s
            """,
            (user["user_id"],)
        )

        portfolio = cursor.fetchone()

        if not portfolio:
            return auth_error(
                "PORTFOLIO_NOT_FOUND",
                "Portfolio not found",
                404
            )

        cursor.execute(
            """
            SELECT
                t.transaction_id,
                t.company_id,
                c.company_name,
                c.ticker,
                t.transaction_type,
                t.quantity,
                t.price_per_share,
                t.total_amount,
                t.transaction_time,
                t.realized_pnl
            FROM transactions t
            JOIN companies c
                ON t.company_id = c.company_id
            WHERE t.portfolio_id = %s
            ORDER BY
                t.transaction_time DESC,
                t.transaction_id DESC
            """,
            (portfolio["portfolio_id"],)
        )

        transactions = cursor.fetchall()

        result = []

        for transaction in transactions:
            result.append({
                "transaction_id": transaction["transaction_id"],
                "company_id": transaction["company_id"],
                "company_name": transaction["company_name"],
                "ticker": transaction["ticker"],
                "transaction_type": transaction["transaction_type"],
                "quantity": int(transaction["quantity"]),
                "price_per_share": float(
                    transaction["price_per_share"]
                ),
                "total_amount": float(
                    transaction["total_amount"]
                ),
                "transaction_time": iso_utc(
                    transaction["transaction_time"]
                ),
                "realized_pl": (
                    float(transaction["realized_pnl"])
                    if transaction["realized_pnl"] is not None
                    else None
                )
            })

        return jsonify(result), 200

    except mysql.connector.Error:
        app.logger.exception(
            "Could not retrieve portfolio transactions"
        )

        return auth_error(
            "TRANSACTIONS_FAILED",
            "Could not retrieve transaction history",
            500
        )

    finally:
        if cursor is not None:
            cursor.close()

        connection.close()


# ==============================
# INDIVIDUAL TRADE PERFORMANCE (PURCHASE LOTS)
# ==============================
#
# Lots are rebuilt from the transactions table, the same way the sell route
# does it: every BUY is one lot and every SELL consumes the oldest lots first.
# No extra tables are needed. lot_id = the BUY transaction_id.

def replay_purchase_lots(cursor, portfolio_id):
    """Replay all transactions of a portfolio and return its lots, each with
    the sale allocations that consumed it."""

    cursor.execute(
        """
        SELECT
            t.transaction_id,
            t.company_id,
            c.company_name,
            c.ticker,
            t.transaction_type,
            t.quantity,
            t.price_per_share,
            t.transaction_time
        FROM transactions t
        JOIN companies c ON t.company_id = c.company_id
        WHERE t.portfolio_id = %s
        ORDER BY t.transaction_time ASC, t.transaction_id ASC
        """,
        (portfolio_id,)
    )

    lots = []
    open_by_company = {}
    allocation_id = 0

    for tx in cursor.fetchall():
        company_id = tx["company_id"]
        quantity = int(tx["quantity"])
        price = money(tx["price_per_share"])

        if tx["transaction_type"] == "BUY":
            lot = {
                "lot_id": tx["transaction_id"],
                "company_id": company_id,
                "company_name": tx["company_name"],
                "ticker": tx["ticker"],
                "purchase_timestamp": tx["transaction_time"],
                "purchase_price": price,
                "original_quantity": quantity,
                "remaining_quantity": quantity,
                "allocations": []
            }
            lots.append(lot)
            open_by_company.setdefault(company_id, []).append(lot)
            continue

        remaining_to_sell = quantity

        for lot in open_by_company.get(company_id, []):
            if remaining_to_sell <= 0:
                break
            if lot["remaining_quantity"] <= 0:
                continue

            taken = min(lot["remaining_quantity"], remaining_to_sell)
            cost_basis = money(lot["purchase_price"] * taken)
            proceeds = money(price * taken)
            allocation_id += 1

            lot["allocations"].append({
                "allocation_id": allocation_id,
                "sell_transaction_id": tx["transaction_id"],
                "lot_id": lot["lot_id"],
                "sold_at": iso_utc(tx["transaction_time"]),
                "quantity": taken,
                "purchase_price": float(lot["purchase_price"]),
                "sell_price": float(price),
                "cost_basis": float(cost_basis),
                "proceeds": float(proceeds),
                "realized_pl": float(money(proceeds - cost_basis))
            })

            lot["remaining_quantity"] -= taken
            remaining_to_sell -= taken

        if remaining_to_sell > 0:
            raise ValueError(
                "Transaction history is inconsistent: "
                "a sale exceeds the available purchase lots."
            )

    return lots


def load_price_info(cursor, company_ids):
    """Latest quote per company, flagged stale with the same rule as trading."""

    if not company_ids:
        return {}

    placeholders = ", ".join(["%s"] * len(company_ids))
    cursor.execute(
        f"""
        SELECT company_id, current_price, last_updated
        FROM current_quotes
        WHERE company_id IN ({placeholders})
        """,
        tuple(company_ids)
    )

    now_utc = datetime.now(timezone.utc)
    stale_after = timedelta(minutes=get_stale_limit())
    info = {}

    for row in cursor.fetchall():
        price = (
            money(row["current_price"])
            if row["current_price"] is not None else None
        )
        price_time = normalize_datetime(row["last_updated"])
        available = price is not None and price > 0

        info[row["company_id"]] = {
            "latest_price": float(price) if available else None,
            "price_time": iso_utc(price_time),
            "price_stale": (
                not available
                or price_time is None
                or now_utc - price_time > stale_after
            ),
            "price_available": available
        }

    return info


def lot_view(lot, price):
    """Shape one lot as the frontend's PurchaseLot interface."""

    price = price or {
        "latest_price": None,
        "price_time": None,
        "price_stale": True,
        "price_available": False
    }

    original = lot["original_quantity"]
    remaining = lot["remaining_quantity"]
    purchase_price = lot["purchase_price"]
    remaining_cost = money(purchase_price * remaining)

    realized = money(sum(
        (Decimal(str(a["realized_pl"])) for a in lot["allocations"]),
        Decimal("0")
    ))
    sold_cost = money(sum(
        (Decimal(str(a["cost_basis"])) for a in lot["allocations"]),
        Decimal("0")
    ))

    if remaining == 0:
        status = "CLOSED"
        current_value = Decimal("0")
        unrealized = Decimal("0")
        return_pct = None
    else:
        status = "OPEN" if remaining == original else "PARTIALLY_SOLD"

        if price["price_available"]:
            current_value = money(
                Decimal(str(price["latest_price"])) * remaining
            )
            unrealized = money(current_value - remaining_cost)
            return_pct = (
                float((unrealized / remaining_cost * 100).quantize(CENT))
                if remaining_cost > 0 else None
            )
        else:
            current_value = None
            unrealized = None
            return_pct = None

    return {
        "lot_id": lot["lot_id"],
        "trade_id": lot["lot_id"],
        "buy_transaction_id": lot["lot_id"],
        "company_id": lot["company_id"],
        "company_name": lot["company_name"],
        "ticker": lot["ticker"],
        "purchase_timestamp": iso_utc(lot["purchase_timestamp"]),
        "purchase_price": float(purchase_price),
        "original_quantity": original,
        "remaining_quantity": remaining,
        "sold_quantity": original - remaining,
        "original_amount": float(money(purchase_price * original)),
        "remaining_cost": float(remaining_cost),
        "current_value": (
            float(current_value) if current_value is not None else None
        ),
        "unrealized_pl": (
            float(unrealized) if unrealized is not None else None
        ),
        "return_pct": return_pct,
        "realized_pl": float(realized),
        "realized_return_pct": (
            float((realized / sold_cost * 100).quantize(CENT))
            if sold_cost > 0 else None
        ),
        "lot_status": status,
        "source": "TRADE",
        **price
    }


def get_user_portfolio_id(cursor, user_id):
    cursor.execute(
        "SELECT portfolio_id FROM portfolios WHERE user_id = %s",
        (user_id,)
    )
    row = cursor.fetchone()
    return row["portfolio_id"] if row else None


@app.route("/api/portfolio/lots", methods=["GET"])
def get_portfolio_lots():

    user, error = get_authenticated_user()

    if error:
        return error

    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute("SET time_zone = '+00:00'")

        portfolio_id = get_user_portfolio_id(cursor, user["user_id"])

        if portfolio_id is None:
            return auth_error(
                "PORTFOLIO_NOT_FOUND",
                "Portfolio not found",
                404
            )

        lots = replay_purchase_lots(cursor, portfolio_id)
        prices = load_price_info(
            cursor, sorted({lot["company_id"] for lot in lots})
        )

        views = [
            lot_view(lot, prices.get(lot["company_id"]))
            for lot in lots
        ]
        views.sort(
            key=lambda v: (v["purchase_timestamp"] or "", v["lot_id"]),
            reverse=True
        )

        open_lots = [v for v in views if v["lot_status"] != "CLOSED"]
        ranked = [v for v in open_lots if v["return_pct"] is not None]

        def trade_ref(v):
            if v is None:
                return None
            return {
                key: v[key]
                for key in (
                    "lot_id", "ticker", "company_name",
                    "return_pct", "unrealized_pl"
                )
            }

        summary = {
            "total_lots": len(views),
            "open_trades": len(open_lots),
            "closed_trades": len(views) - len(open_lots),
            "profitable_trades": sum(
                1 for v in open_lots if (v["unrealized_pl"] or 0) > 0
            ),
            "loss_making_trades": sum(
                1 for v in open_lots if (v["unrealized_pl"] or 0) < 0
            ),
            "best_trade": trade_ref(
                max(ranked, key=lambda v: v["return_pct"], default=None)
            ),
            "worst_trade": trade_ref(
                min(ranked, key=lambda v: v["return_pct"], default=None)
            ),
            "total_realized_pl": round(
                sum(v["realized_pl"] for v in views), 2
            ),
            "total_unrealized_pl": round(sum(
                v["unrealized_pl"] for v in open_lots
                if v["unrealized_pl"] is not None
            ), 2),
            "has_stale_prices": any(v["price_stale"] for v in open_lots)
        }

        return jsonify({
            "accounting_method": "FIFO",
            "summary": summary,
            "lots": views
        }), 200

    except ValueError as exc:
        return auth_error("FIFO_CALCULATION_ERROR", str(exc), 409)

    finally:
        if cursor is not None:
            cursor.close()
        connection.close()


@app.route("/api/portfolio/lots/<int:lot_id>", methods=["GET"])
def get_portfolio_lot(lot_id):

    user, error = get_authenticated_user()

    if error:
        return error

    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute("SET time_zone = '+00:00'")

        portfolio_id = get_user_portfolio_id(cursor, user["user_id"])

        if portfolio_id is None:
            return auth_error(
                "PORTFOLIO_NOT_FOUND",
                "Portfolio not found",
                404
            )

        lots = replay_purchase_lots(cursor, portfolio_id)
        lot = next((l for l in lots if l["lot_id"] == lot_id), None)

        if lot is None:
            return auth_error(
                "LOT_NOT_FOUND",
                "Trade not found in this portfolio",
                404
            )

        prices = load_price_info(cursor, [lot["company_id"]])
        detail = lot_view(lot, prices.get(lot["company_id"]))
        detail["sale_allocations"] = lot["allocations"]

        return jsonify(detail), 200

    except ValueError as exc:
        return auth_error("FIFO_CALCULATION_ERROR", str(exc), 409)

    finally:
        if cursor is not None:
            cursor.close()
        connection.close()


# ==============================
# WATCHLIST (uses the existing watchlist table)
# ==============================

def watchlist_rows(cursor, user_id, company_id=None):
    query = """
        SELECT
            w.company_id,
            c.company_name,
            c.ticker,
            s.sector_name,
            w.added_at
        FROM watchlist w
        JOIN companies c ON w.company_id = c.company_id
        LEFT JOIN sectors s ON c.sector_id = s.sector_id
        WHERE w.user_id = %s
    """
    params = [user_id]

    if company_id is not None:
        query += " AND w.company_id = %s"
        params.append(company_id)

    query += " ORDER BY w.added_at DESC, c.company_name"
    cursor.execute(query, tuple(params))

    return [
        {
            "company_id": row["company_id"],
            "company_name": row["company_name"],
            "ticker": row["ticker"],
            "sector_name": row["sector_name"],
            "added_at": iso_utc(row["added_at"])
        }
        for row in cursor.fetchall()
    ]


@app.route("/api/watchlist", methods=["GET"])
def get_watchlist():

    user, error = get_authenticated_user()

    if error:
        return error

    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute("SET time_zone = '+00:00'")
        return jsonify(watchlist_rows(cursor, user["user_id"])), 200

    finally:
        if cursor is not None:
            cursor.close()
        connection.close()


@app.route("/api/watchlist", methods=["POST"])
def add_to_watchlist():

    user, error = get_authenticated_user()

    if error:
        return error

    data = request.get_json(silent=True) or {}
    company_id = data.get("company_id")

    if (
        isinstance(company_id, bool)
        or not isinstance(company_id, int)
        or company_id <= 0
    ):
        return auth_error(
            "INVALID_COMPANY",
            "A valid company_id is required",
            400
        )

    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute("SET time_zone = '+00:00'")

        cursor.execute(
            "SELECT company_id FROM companies WHERE company_id = %s",
            (company_id,)
        )

        if not cursor.fetchone():
            return auth_error(
                "COMPANY_NOT_FOUND",
                "Company not found",
                404
            )

        # Adding a stock that is already watched is not an error.
        cursor.execute(
            """
            INSERT IGNORE INTO watchlist (user_id, company_id, added_at)
            VALUES (%s, %s, UTC_TIMESTAMP())
            """,
            (user["user_id"], company_id)
        )
        created = cursor.rowcount == 1
        connection.commit()

        item = watchlist_rows(cursor, user["user_id"], company_id)[0]
        return jsonify(item), (201 if created else 200)

    finally:
        if cursor is not None:
            cursor.close()
        connection.close()


@app.route("/api/watchlist/<int:company_id>", methods=["DELETE"])
def remove_from_watchlist(company_id):

    user, error = get_authenticated_user()

    if error:
        return error

    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor()
        cursor.execute(
            "DELETE FROM watchlist WHERE user_id = %s AND company_id = %s",
            (user["user_id"], company_id)
        )
        removed = cursor.rowcount
        connection.commit()

        if not removed:
            return auth_error(
                "NOT_IN_WATCHLIST",
                "This stock is not in your watchlist",
                404
            )

        return jsonify({"company_id": company_id, "removed": True}), 200

    finally:
        if cursor is not None:
            cursor.close()
        connection.close()


# ==============================
# TRADE PREVIEW ROUTE
# ==============================

@app.route("/api/portfolio/trades/preview", methods=["POST"])
def preview_trade():

    user, error = get_authenticated_user()

    if error:
        return error

    data = request.get_json(silent=True) or {}

    company_id = data.get("company_id")
    side = data.get("side")
    quantity = data.get("quantity")

    if (
        isinstance(company_id, bool)
        or not isinstance(company_id, int)
        or company_id <= 0
    ):
        return auth_error(
            "INVALID_COMPANY",
            "A valid company_id is required",
            400
        )

    if side not in ("BUY", "SELL"):
        return auth_error(
            "INVALID_TRADE_SIDE",
            "Trade side must be BUY or SELL",
            400
        )

    if (
        isinstance(quantity, bool)
        or not isinstance(quantity, int)
        or quantity <= 0
    ):
        return auth_error(
            "INVALID_QUANTITY",
            "Quantity must be a positive whole number",
            400
        )

    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute("SET time_zone = '+00:00'")

        cursor.execute(
            """
            SELECT portfolio_id, cash_balance
            FROM portfolios
            WHERE user_id = %s
            """,
            (user["user_id"],)
        )

        portfolio = cursor.fetchone()

        if not portfolio:
            return auth_error(
                "PORTFOLIO_NOT_FOUND",
                "Portfolio not found",
                404
            )

        cursor.execute(
            """
            SELECT
                c.company_id,
                c.ticker,
                q.current_price,
                q.last_updated
            FROM companies c
            LEFT JOIN current_quotes q
                ON c.company_id = q.company_id
            WHERE c.company_id = %s
            """,
            (company_id,)
        )

        stock = cursor.fetchone()

        if not stock:
            return auth_error(
                "COMPANY_NOT_FOUND",
                "Company not found",
                404
            )

        if stock["current_price"] is None:
            return auth_error(
                "PRICE_NOT_AVAILABLE",
                "No current stock price is available",
                400
            )

        price = money(stock["current_price"])
        quote_time = normalize_datetime(stock["last_updated"])

        if price <= 0 or quote_time is None:
            return auth_error(
                "INVALID_PRICE",
                "The current stock price is invalid",
                400
            )

        quote_stale = (
            datetime.now(timezone.utc) - quote_time
            > timedelta(minutes=get_stale_limit())
        )

        cash_available = Decimal(str(portfolio["cash_balance"]))

        cursor.execute(
            """
            SELECT quantity
            FROM holdings
            WHERE portfolio_id = %s
              AND company_id = %s
            """,
            (portfolio["portfolio_id"], company_id)
        )

        holding = cursor.fetchone()
        shares_held = int(holding["quantity"]) if holding else 0

        estimated_total = money(price * quantity)
        warnings = []
        allocations = []
        estimated_realized_pl = None

        if quote_stale:
            warnings.append(
                "The stock price is outdated. Trading is currently unavailable."
            )

        if side == "BUY" and estimated_total > cash_available:
            warnings.append("Insufficient virtual cash balance.")

        if side == "SELL":

            if quantity > shares_held:
                warnings.append(
                    "You do not own enough shares to complete this sale."
                )

            else:
                lots = reconstruct_fifo_lots(
                    cursor,
                    portfolio["portfolio_id"],
                    company_id
                )

                allocations, _, estimated_realized_pl = (
                    calculate_fifo_allocations(
                        lots, quantity, price
                    )
                )

        return jsonify({
            "side": side,
            "company_id": company_id,
            "ticker": stock["ticker"],
            "quantity": quantity,
            "price_per_share": float(price),
            "estimated_total": float(estimated_total),
            "quote_time": iso_utc(quote_time),
            "quote_stale": quote_stale,
            "cash_available": float(cash_available),
            "shares_held": shares_held,
            "allocations": allocations,
            "estimated_realized_pl": (
                float(estimated_realized_pl)
                if estimated_realized_pl is not None else None
            ),
            "warnings": warnings,
            "source": "server"
        }), 200

    except ValueError as exc:
        return auth_error(
            "FIFO_CALCULATION_ERROR",
            str(exc),
            409
        )

    except mysql.connector.Error:
        app.logger.exception("Trade preview database error")

        return auth_error(
            "PREVIEW_FAILED",
            "Could not calculate the trade preview",
            500
        )

    finally:
        if cursor is not None:
            cursor.close()

        connection.close()


# ==============================
# BUY AND SELL TRADE ROUTE
# ==============================

@app.route("/api/portfolio/trades", methods=["POST"])
def place_trade():

    user, error = get_authenticated_user()

    if error:
        return error

    data = request.get_json(silent=True) or {}

    company_id = data.get("company_id")
    side = data.get("side")
    quantity = data.get("quantity")

    if (
        isinstance(company_id, bool)
        or not isinstance(company_id, int)
        or company_id <= 0
    ):
        return auth_error(
            "INVALID_COMPANY",
            "A valid company_id is required",
            400
        )

    if side not in ("BUY", "SELL"):
        return auth_error(
            "INVALID_TRADE_SIDE",
            "Trade side must be BUY or SELL",
            400
        )

    if (
        isinstance(quantity, bool)
        or not isinstance(quantity, int)
        or quantity <= 0
    ):
        return auth_error(
            "INVALID_QUANTITY",
            "Quantity must be a positive whole number",
            400
        )

    connection = get_db_connection()
    cursor = None

    try:
        cursor = connection.cursor(dictionary=True)
        cursor.execute("SET time_zone = '+00:00'")

        connection.start_transaction()

        # Lock portfolio to serialize trades for this account.
        cursor.execute(
            """
            SELECT portfolio_id, cash_balance
            FROM portfolios
            WHERE user_id = %s
            FOR UPDATE
            """,
            (user["user_id"],)
        )

        portfolio = cursor.fetchone()

        if not portfolio:
            connection.rollback()
            return auth_error(
                "PORTFOLIO_NOT_FOUND",
                "Portfolio not found",
                404
            )

        portfolio_id = portfolio["portfolio_id"]
        cash_balance = Decimal(str(portfolio["cash_balance"]))

        # Get company ticker.
        cursor.execute(
            """
            SELECT company_id, ticker
            FROM companies
            WHERE company_id = %s
            """,
            (company_id,)
        )

        company = cursor.fetchone()

        if not company:
            connection.rollback()
            return auth_error(
                "COMPANY_NOT_FOUND",
                "Company not found",
                404
            )

        # Lock the latest quote.
        cursor.execute(
            """
            SELECT current_price, last_updated
            FROM current_quotes
            WHERE company_id = %s
            FOR UPDATE
            """,
            (company_id,)
        )

        quote = cursor.fetchone()

        if not quote:
            connection.rollback()
            return auth_error(
                "PRICE_NOT_AVAILABLE",
                "No current stock price is available for this company",
                400
            )

        price = money(quote["current_price"])
        quote_time = normalize_datetime(quote["last_updated"])

        if price <= 0 or quote_time is None:
            connection.rollback()
            return auth_error(
                "INVALID_PRICE",
                "The current stock price is invalid",
                400
            )

        if (
            datetime.now(timezone.utc) - quote_time
            > timedelta(minutes=get_stale_limit())
        ):
            connection.rollback()
            return auth_error(
                "STALE_PRICE",
                "The stock price is outdated. Please try again after the price is updated.",
                409
            )

        total_amount = money(price * quantity)

        if total_amount <= 0:
            connection.rollback()
            return auth_error(
                "INVALID_AMOUNT",
                "The trade amount must be greater than zero",
                400
            )

        # Lock the existing holding.
        cursor.execute(
            """
            SELECT holding_id, quantity, average_buy_price
            FROM holdings
            WHERE portfolio_id = %s
              AND company_id = %s
            FOR UPDATE
            """,
            (portfolio_id, company_id)
        )

        holding = cursor.fetchone()

        # =================================
        # BUY
        # =================================

        if side == "BUY":

            if total_amount > cash_balance:
                connection.rollback()
                return auth_error(
                    "INSUFFICIENT_FUNDS",
                    "Insufficient virtual cash balance for this purchase",
                    400
                )

            if holding:

                old_quantity = int(holding["quantity"])
                old_average_price = Decimal(
                    str(holding["average_buy_price"])
                )

                new_quantity = old_quantity + quantity

                new_average_price = (
                    (
                        old_average_price * old_quantity
                        + total_amount
                    ) / new_quantity
                ).quantize(
                    CENT,
                    rounding=ROUND_HALF_UP
                )

                cursor.execute(
                    """
                    UPDATE holdings
                    SET quantity = %s,
                        average_buy_price = %s
                    WHERE holding_id = %s
                    """,
                    (
                        new_quantity,
                        new_average_price,
                        holding["holding_id"]
                    )
                )

            else:

                new_quantity = quantity
                new_average_price = price

                cursor.execute(
                    """
                    INSERT INTO holdings (
                        portfolio_id,
                        company_id,
                        quantity,
                        average_buy_price
                    )
                    VALUES (%s, %s, %s, %s)
                    """,
                    (
                        portfolio_id,
                        company_id,
                        new_quantity,
                        new_average_price
                    )
                )

            new_cash_balance = money(
                cash_balance - total_amount
            )

            cursor.execute(
                """
                UPDATE portfolios
                SET cash_balance = %s
                WHERE portfolio_id = %s
                """,
                (new_cash_balance, portfolio_id)
            )

            cursor.execute(
                """
                INSERT INTO transactions (
                    portfolio_id,
                    company_id,
                    transaction_type,
                    quantity,
                    price_per_share,
                    total_amount
                )
                VALUES (%s, %s, 'BUY', %s, %s, %s)
                """,
                (
                    portfolio_id,
                    company_id,
                    quantity,
                    price,
                    total_amount
                )
            )

            transaction_id = cursor.lastrowid

            cursor.execute(
                """
                SELECT transaction_time
                FROM transactions
                WHERE transaction_id = %s
                """,
                (transaction_id,)
            )

            transaction_row = cursor.fetchone()

            connection.commit()

            return jsonify({
                "transaction_id": transaction_id,
                "transaction_type": "BUY",
                "company_id": company_id,
                "ticker": company["ticker"],
                "quantity": quantity,
                "price_per_share": float(price),
                "total_amount": float(total_amount),
                "transaction_time": iso_utc(
                    transaction_row["transaction_time"]
                ),
                "cash_balance": float(new_cash_balance),
                "realized_pl": None,
                "allocations": []
            }), 201

        # =================================
        # SELL
        # =================================

        if not holding or int(holding["quantity"]) < quantity:
            connection.rollback()
            return auth_error(
                "INSUFFICIENT_SHARES",
                "You do not own enough shares to complete this sale",
                400
            )

        # Reconstruct and lock the purchase history.
        lots = reconstruct_fifo_lots(
            cursor,
            portfolio_id,
            company_id,
            lock=True
        )

        allocations, total_cost_basis, realized_pl = (
            calculate_fifo_allocations(
                lots,
                quantity,
                price
            )
        )

        # Apply the calculated FIFO allocations to the in-memory lots.
        sold_by_lot = {}

        for allocation in allocations:
            lot_id = allocation["lot_id"]

            sold_by_lot[lot_id] = (
                sold_by_lot.get(lot_id, 0)
                + allocation["quantity"]
            )

        for lot in lots:
            lot["remaining_quantity"] -= sold_by_lot.get(
                lot["lot_id"], 0
            )

        # Calculate remaining purchase lots and their cost.
        remaining_cost, remaining_quantity = get_remaining_lot_cost(lots)

        expected_remaining_quantity = (
            int(holding["quantity"]) - quantity
        )

        if remaining_quantity != expected_remaining_quantity:
            connection.rollback()
            return auth_error(
                "HOLDING_MISMATCH",
                "The holding quantity does not match the transaction history. Sale cancelled.",
                409
            )

        if remaining_quantity > 0:
            new_average_price = (
                remaining_cost / remaining_quantity
            ).quantize(
                CENT,
                rounding=ROUND_HALF_UP
            )
        else:
            new_average_price = Decimal("0.00")

        # Update the holding.
        cursor.execute(
            """
            UPDATE holdings
            SET quantity = %s,
                average_buy_price = %s
            WHERE holding_id = %s
            """,
            (
                remaining_quantity,
                new_average_price,
                holding["holding_id"]
            )
        )

        # Add sale proceeds to the wallet.
        new_cash_balance = money(
            cash_balance + total_amount
        )

        cursor.execute(
            """
            UPDATE portfolios
            SET cash_balance = %s
            WHERE portfolio_id = %s
            """,
            (new_cash_balance, portfolio_id)
        )

        # Calculate the average cost basis per share for this sale.
        cost_basis_per_share = (
            total_cost_basis / quantity
        ).quantize(
            FOUR_PLACES,
            rounding=ROUND_HALF_UP
        )

        # Record the SELL transaction.
        cursor.execute(
            """
            INSERT INTO transactions (
                portfolio_id,
                company_id,
                transaction_type,
                quantity,
                price_per_share,
                total_amount,
                cost_basis_per_share,
                realized_pnl
            )
            VALUES (%s, %s, 'SELL', %s, %s, %s, %s, %s)
            """,
            (
                portfolio_id,
                company_id,
                quantity,
                price,
                total_amount,
                cost_basis_per_share,
                realized_pl
            )
        )

        transaction_id = cursor.lastrowid

        cursor.execute(
            """
            SELECT transaction_time
            FROM transactions
            WHERE transaction_id = %s
            """,
            (transaction_id,)
        )

        transaction_row = cursor.fetchone()

        # Commit holding, wallet, and transaction together.
        connection.commit()

        return jsonify({
            "transaction_id": transaction_id,
            "transaction_type": "SELL",
            "company_id": company_id,
            "ticker": company["ticker"],
            "quantity": quantity,
            "price_per_share": float(price),
            "total_amount": float(total_amount),
            "transaction_time": iso_utc(
                transaction_row["transaction_time"]
            ),
            "cash_balance": float(new_cash_balance),
            "realized_pl": float(realized_pl),
            "allocations": allocations
        }), 201

    except ValueError as exc:
        connection.rollback()
        app.logger.exception("FIFO trade calculation error")

        return auth_error(
            "FIFO_CALCULATION_ERROR",
            str(exc),
            409
        )

    except mysql.connector.Error:
        connection.rollback()
        app.logger.exception("Trade transaction database error")

        return auth_error(
            "TRADE_FAILED",
            "The trade could not be completed. Please try again.",
            500
        )

    except Exception:
        connection.rollback()
        app.logger.exception("Unexpected trade transaction error")

        return auth_error(
            "TRADE_FAILED",
            "An unexpected error occurred while processing the trade.",
            500
        )

    finally:
        if cursor is not None:
            cursor.close()

        connection.close()


# ==============================
# ERROR HANDLER
# ==============================

@app.before_request
def answer_preflight():
    # Browsers send OPTIONS before cross-origin calls. Answer it for every
    # path so a missing route shows up as a clean JSON 404 instead of a
    # CORS failure in the browser.
    if request.method == "OPTIONS":
        return app.make_default_options_response()


@app.errorhandler(404)
def handle_not_found(error):
    if request.path.startswith("/api/"):
        return jsonify({
            "error": {
                "code": "NOT_AVAILABLE",
                "message": "This feature is not available on the server yet."
            }
        }), 404
    return error


@app.errorhandler(mysql.connector.Error)
def handle_database_error(error):
    app.logger.error("Database error: %s", error)

    return jsonify({
        "error": {
            "code": "DATABASE_ERROR",
            "message": "Database operation failed. Check the MySQL connection and server logs."
        }
    }), 500


# ==============================
# SMART ALERTS, NOTIFICATIONS, TRADING ARENA
# ==============================
# Routes live in backend/mp/routes.py and need migration 004.

from mp.routes import init_features  # noqa: E402


def load_feature_user():
    user, error = get_authenticated_user()

    if error:
        return None

    return {
        "user_id": user["user_id"],
        "username": user["username"],
        "roles": get_user_roles(user["user_id"])
    }


init_features(
    app,
    connect=lambda: mysql.connector.connect(**DB_CONFIG, autocommit=True),
    load_user=load_feature_user
)


# ==============================
# START FLASK SERVER
# ==============================

if __name__ == "__main__":
    app.run(
        debug=os.environ.get("FLASK_DEBUG", "0") == "1",
        port=int(os.environ.get("PORT", "5000"))
    )
