import yfinance as yf
import mysql.connector
from db_config import DB_CONFIG

# Connect to MySQL
connection = mysql.connector.connect(**DB_CONFIG)

cursor = connection.cursor()

# NSE stocks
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
for symbol in stocks:

    try:
        print(f"\nFetching data for {symbol}...")

        # Fetch historical daily data
        stock = yf.Ticker(symbol)

        data = stock.history(
            period="1mo",
            interval="1d",
            auto_adjust=False
        )

        if data.empty:
            print(f"No data available for {symbol}")
            continue

        # Convert TCS.NS → TCS
        ticker = symbol.replace(".NS", "")

        # Get company ID
        cursor.execute(
            "SELECT company_id FROM companies WHERE ticker = %s",
            (ticker,)
        )

        result = cursor.fetchone()

        if result is None:
            print(f"Company not found: {ticker}")
            continue

        company_id = result[0]

        records_added = 0

        # Loop through each day's stock data
        for date, row in data.iterrows():

            trade_date = date.date()

            open_price = float(row["Open"])
            high_price = float(row["High"])
            low_price = float(row["Low"])
            close_price = float(row["Close"])
            volume = int(row["Volume"])

            query = """
            INSERT INTO stock_prices
            (
                company_id,
                trade_date,
                open_price,
                high_price,
                low_price,
                close_price,
                volume
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s)

            ON DUPLICATE KEY UPDATE
                open_price = VALUES(open_price),
                high_price = VALUES(high_price),
                low_price = VALUES(low_price),
                close_price = VALUES(close_price),
                volume = VALUES(volume)
            """

            values = (
                company_id,
                trade_date,
                open_price,
                high_price,
                low_price,
                close_price,
                volume
            )

            cursor.execute(query, values)

            records_added += 1

        print(
            f"{ticker}: {records_added} daily records processed successfully"
        )

    except Exception as e:
        print(f"Error with {symbol}: {e}")

# Save all changes
connection.commit()

cursor.close()
connection.close()

print("\nStock price database updated successfully!")