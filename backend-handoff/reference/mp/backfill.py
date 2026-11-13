"""One-off: build FIFO purchase lots for trades made BEFORE migration 001.

Replays each portfolio's existing `transactions` in time order:
  BUY  -> new lot
  SELL -> consumes the oldest lots, writing lot_sale_allocations
Then compares the result with `holdings`. If holdings show MORE shares than the
replay explains (e.g. seeded holdings with no BUY row), it adds one
BACKFILL_OPENING lot at holdings.average_buy_price, dated before the first
trade. Mismatches it cannot explain are reported, never "fixed" silently.
Cash and holdings are NOT modified. Portfolios that already have lots are skipped.

    python -m mp.backfill --dry-run          # report only (rolls back)
    python -m mp.backfill                    # write
Connection: MP_MYSQL_HOST / _PORT / _USER / _PASSWORD / _DATABASE env vars
(needs `pip install mysql-connector-python`), or --sqlite PATH for testing.
"""
from __future__ import annotations

import argparse
import os
from datetime import timedelta
from decimal import Decimal

from .db import DB, connect_sqlite, utcnow
from .ledger import PERSONAL, Ledger, money


class _DryRun(Exception):
    pass


def backfill(db, L: Ledger = PERSONAL, dry_run: bool = False) -> list[dict]:
    report = []
    accounts = [r[L.acct_id] for r in db.q(f"SELECT {L.acct_id} FROM {L.accounts} ORDER BY {L.acct_id}")]
    for acct in accounts:
        try:
            with db.transaction():
                if db.one(f"SELECT 1 AS x FROM {L.lots} WHERE {L.acct_id} = ? LIMIT 1{db.FOR_UPDATE}", (acct,)):
                    report.append({"account": acct, "status": "skipped (already has lots)"})
                    continue
                report.append(_replay(db, L, acct))
                if dry_run:
                    raise _DryRun
        except _DryRun:
            pass
    return report


def _replay(db, L, acct) -> dict:
    now = utcnow()
    txs = db.q(f"SELECT transaction_id, company_id, transaction_type, quantity, price_per_share, transaction_time "
               f"FROM {L.transactions} WHERE {L.acct_id} = ? ORDER BY transaction_time, transaction_id", (acct,))
    open_lots: dict[int, list[dict]] = {}
    problems, n_lots, n_alloc = [], 0, 0
    for t in txs:
        cid, qty, price = t["company_id"], int(t["quantity"]), money(t["price_per_share"])
        if str(t["transaction_type"]).upper() == "BUY":
            lid = db.x(f"INSERT INTO {L.lots} ({L.acct_id}, company_id, buy_transaction_id, purchase_price, original_quantity, "
                       "remaining_quantity, purchase_timestamp, lot_status, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', 'TRADE', ?)",
                       (acct, cid, t["transaction_id"], price, qty, qty, t["transaction_time"], now))
            open_lots.setdefault(cid, []).append({"lot_id": lid, "pp": price, "rem": qty, "orig": qty})
            n_lots += 1
            continue
        left = qty
        for lot in open_lots.get(cid, []):
            if not left:
                break
            if not lot["rem"]:
                continue
            take = min(left, lot["rem"])
            lot["rem"] -= take
            left -= take
            cost, proceeds = money(lot["pp"] * take), money(price * take)
            db.x(f"INSERT INTO {L.allocations} (sell_transaction_id, lot_id, quantity, purchase_price, sell_price, cost_basis, "
                 "proceeds, realized_pl, allocated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                 (t["transaction_id"], lot["lot_id"], take, lot["pp"], price, cost, proceeds, proceeds - cost, t["transaction_time"]))
            db.x(f"UPDATE {L.lots} SET remaining_quantity = ?, lot_status = ? WHERE lot_id = ?",
                 (lot["rem"], "CLOSED" if lot["rem"] == 0 else "PARTIALLY_SOLD", lot["lot_id"]))
            n_alloc += 1
        if left:
            problems.append(f"SELL #{t['transaction_id']} of company {cid}: {left} share(s) had no earlier BUY to match")
    first = txs[0]["transaction_time"] - timedelta(seconds=1) if txs else now
    for h in db.q(f"SELECT company_id, quantity, average_buy_price FROM {L.holdings} WHERE {L.acct_id} = ?", (acct,)):
        replayed = sum(l["rem"] for l in open_lots.get(h["company_id"], []))
        diff = int(h["quantity"]) - replayed
        if diff > 0:
            db.x(f"INSERT INTO {L.lots} ({L.acct_id}, company_id, buy_transaction_id, purchase_price, original_quantity, "
                 "remaining_quantity, purchase_timestamp, lot_status, source, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, 'OPEN', 'BACKFILL_OPENING', ?)",
                 (acct, h["company_id"], money(Decimal(h["average_buy_price"])), diff, diff, first, now))
            problems.append(f"company {h['company_id']}: added opening lot of {diff} share(s) at average price")
        elif diff < 0:
            problems.append(f"company {h['company_id']}: holdings show {h['quantity']} but trades leave {replayed} — CHECK MANUALLY")
    return {"account": acct, "status": "backfilled", "lots": n_lots, "allocations": n_alloc, "notes": problems}


def _mysql() -> DB:
    import mysql.connector  # pip install mysql-connector-python
    conn = mysql.connector.connect(host=os.environ.get("MP_MYSQL_HOST", "127.0.0.1"),
                                   port=int(os.environ.get("MP_MYSQL_PORT", 3306)),
                                   user=os.environ["MP_MYSQL_USER"], password=os.environ.get("MP_MYSQL_PASSWORD", ""),
                                   database=os.environ["MP_MYSQL_DATABASE"], autocommit=False)
    return DB(conn, "mysql")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--sqlite")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    db = connect_sqlite(a.sqlite) if a.sqlite else _mysql()
    for line in backfill(db, dry_run=a.dry_run):
        print(line)
