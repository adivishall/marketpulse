import yfinance as yf

stocks = [
    "TCS.NS",
    "INFY.NS",
    "HCLTECH.NS",
    "WIPRO.NS",
    "HDFCBANK.NS",
    "ICICIBANK.NS",
    "SBIN.NS",
    "AXISBANK.NS",
    "RELIANCE.NS",
    "ONGC.NS",
    "SUNPHARMA.NS",
    "DRREDDY.NS",
    "MARUTI.NS",
    "TATAMOTORS.NS",
    "BHARTIARTL.NS",
    "ITC.NS",
    "BAJFINANCE.NS",
    "HDFCLIFE.NS"
]

for symbol in stocks:
    try:
        stock = yf.Ticker(symbol)
        data = stock.history(period="1d")

        print(f"\n{'='*40}")
        print(f"Stock: {symbol}")

        if data.empty:
            print("No data available")
        else:
            latest = data.iloc[-1]

            print("Open:", latest["Open"])
            print("High:", latest["High"])
            print("Low:", latest["Low"])
            print("Close:", latest["Close"])
            print("Volume:", latest["Volume"])

    except Exception as e:
        print(f"Error fetching {symbol}: {e}")