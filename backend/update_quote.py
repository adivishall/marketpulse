"""Fetch the latest NSE prices from yfinance into current_quotes, then check
price alerts.

    python update_quote.py            # update once
    python update_quote.py --every 60 # keep updating every 60 seconds (Ctrl+C to stop)

Trading refuses prices older than 30 minutes, so run it shortly before a demo,
or leave the --every mode running during it.
"""
import sys
import time

import yfinance as yf
import mysql.connector
from db_config import DB_CONFIG
from datetime import datetime, timezone

# Stock symbols and their database tickers
stocks = [
    # Information Technology
    "TCS.NS",
    "INFY.NS",
    "HCLTECH.NS",
    "WIPRO.NS",
    "TECHM.NS",
    "LTM.NS",

    # Banking
    "HDFCBANK.NS",
    "ICICIBANK.NS",
    "SBIN.NS",
    "AXISBANK.NS",
    "KOTAKBANK.NS",
    "INDUSINDBK.NS",

    # Energy
    "RELIANCE.NS",
    "ONGC.NS",
    "POWERGRID.NS",
    "NTPC.NS",

    # Pharmaceuticals
    "SUNPHARMA.NS",
    "DRREDDY.NS",

    # Automobile
    "MARUTI.NS",
    "TMCV.NS",
    "M&M.NS",
    "HEROMOTOCO.NS",

    # Telecommunications
    "BHARTIARTL.NS",

    # Consumer Goods
    "ITC.NS",
    "HINDUNILVR.NS",
    "NESTLEIND.NS",
    "ASIANPAINT.NS",

    # Financial Services
    "BAJFINANCE.NS",
    "HDFCLIFE.NS",

    # Engineering and Construction
    "LT.NS"
]


def update_all():
    connection = mysql.connector.connect(**DB_CONFIG)
    cursor = connection.cursor()

    for symbol in stocks:

        try:
            # Fetch stock data
            stock = yf.Ticker(symbol)
            data = stock.history(period="1d")

            if data.empty:
                print(f"No data available for {symbol}")
                continue

            latest = data.iloc[-1]

            open_price = float(latest["Open"])
            high_price = float(latest["High"])
            low_price = float(latest["Low"])
            current_price = float(latest["Close"])
            volume = int(latest["Volume"])

            # Remove .NS to match ticker in database
            ticker = symbol.replace(".NS", "")

            # Get company_id from companies table
            cursor.execute(
                "SELECT company_id FROM companies WHERE ticker = %s",
                (ticker,)
            )

            result = cursor.fetchone()

            if result is None:
                print(f"Company not found in database: {ticker}")
                continue

            company_id = result[0]

            # Insert new quote or update existing quote
            query = """
            INSERT INTO current_quotes
            (
                company_id,
                current_price,
                open_price,
                day_high,
                day_low,
                volume,
                last_updated
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s)

            ON DUPLICATE KEY UPDATE
                current_price = VALUES(current_price),
                open_price = VALUES(open_price),
                day_high = VALUES(day_high),
                day_low = VALUES(day_low),
                volume = VALUES(volume),
                last_updated = VALUES(last_updated)
            """

            values = (
                company_id,
                current_price,
                open_price,
                high_price,
                low_price,
                volume,
                # Stored as UTC; app.py reads every DATETIME as UTC.
                datetime.now(timezone.utc).replace(tzinfo=None)
            )

            cursor.execute(query, values)

            print(f"Updated: {ticker} -> ₹{current_price}")

        except Exception as e:
            print(f"Error updating {symbol}: {e}")

    # Save changes
    connection.commit()

    cursor.close()
    connection.close()

    print("\nAll quotes updated successfully!")


def check_alerts():
    """Fire price alerts whose target was crossed by the new prices."""
    try:
        from mp.alerts import evaluate_alerts
        from mp.db import DB

        connection = mysql.connector.connect(**DB_CONFIG, autocommit=True)
        try:
            stats = evaluate_alerts(DB(connection, "mysql"))
        finally:
            connection.close()
        print(f"Alerts checked: {stats['evaluated']} evaluated, {stats['triggered']} triggered.")

    except mysql.connector.Error as e:
        if getattr(e, "errno", None) == 1146:
            print("Alerts not checked: run migrations/004_alerts_notifications_competitions.sql first.")
        else:
            print(f"Alerts not checked: {e}")


if __name__ == "__main__":
    every = None
    if len(sys.argv) == 3 and sys.argv[1] == "--every":
        every = max(15, int(sys.argv[2]))

    while True:
        update_all()
        check_alerts()
        if every is None:
            break
        print(f"Next update in {every} s (Ctrl+C to stop)\n")
        time.sleep(every)
