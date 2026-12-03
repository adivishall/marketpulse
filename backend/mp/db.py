"""Tiny database wrapper so the same service code runs on SQLite (dev/tests)
and MySQL (production).

Service code writes SQL with `?` placeholders and appends `db.FOR_UPDATE` to
SELECTs that must lock rows. On MySQL the placeholders become `%s` and the
locking clause becomes ` FOR UPDATE`; on SQLite, `BEGIN IMMEDIATE` takes a
database-wide write lock instead, which gives the same atomicity.
"""
from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from datetime import date, datetime, timezone
from decimal import Decimal

sqlite3.register_adapter(Decimal, lambda d: str(d))
sqlite3.register_adapter(datetime, lambda d: d.isoformat(" "))
sqlite3.register_adapter(date, lambda d: d.isoformat())
sqlite3.register_converter("DECIMAL", lambda b: Decimal(b.decode()))
sqlite3.register_converter("DATETIME", lambda b: datetime.fromisoformat(b.decode()))
sqlite3.register_converter("DATE", lambda b: date.fromisoformat(b.decode()))


def utcnow() -> datetime:
    """Naive UTC timestamp, second precision (matches MySQL DATETIME)."""
    return datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)


class DB:
    def __init__(self, conn, dialect: str):
        assert dialect in ("sqlite", "mysql")
        self.conn = conn
        self.dialect = dialect
        self._depth = 0

    @property
    def FOR_UPDATE(self) -> str:
        return " FOR UPDATE" if self.dialect == "mysql" else ""

    def _sql(self, sql: str) -> str:
        return sql.replace("?", "%s") if self.dialect == "mysql" else sql

    def _cursor(self):
        if self.dialect == "mysql":
            return self.conn.cursor(dictionary=True) if hasattr(self.conn, "is_connected") else self.conn.cursor()
        return self.conn.cursor()

    def q(self, sql: str, params=()) -> list[dict]:
        cur = self._cursor()
        cur.execute(self._sql(sql), tuple(params))
        rows = cur.fetchall()
        if rows and not isinstance(rows[0], dict):
            cols = [c[0] for c in cur.description]
            rows = [dict(zip(cols, r)) for r in rows]
        cur.close()
        return list(rows)

    def one(self, sql: str, params=()) -> dict | None:
        rows = self.q(sql, params)
        return rows[0] if rows else None

    def x(self, sql: str, params=()) -> int:
        """Execute a write; returns lastrowid (INSERT) or rowcount."""
        cur = self._cursor()
        cur.execute(self._sql(sql), tuple(params))
        rid = cur.lastrowid if sql.lstrip().upper().startswith("INSERT") else cur.rowcount
        cur.close()
        return rid

    @contextmanager
    def transaction(self):
        """Atomic block. Nested calls join the outer transaction."""
        if self._depth:
            self._depth += 1
            try:
                yield self
            finally:
                self._depth -= 1
            return
        self._depth = 1
        if self.dialect == "sqlite":
            self.conn.execute("BEGIN IMMEDIATE")
        else:
            self.conn.start_transaction() if hasattr(self.conn, "start_transaction") else self.conn.begin()
        try:
            yield self
            self.conn.commit()
        except BaseException:
            self.conn.rollback()
            raise
        finally:
            self._depth = 0


def connect_sqlite(path: str) -> DB:
    conn = sqlite3.connect(path, detect_types=sqlite3.PARSE_DECLTYPES, isolation_level=None,
                           timeout=15, check_same_thread=False)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return DB(conn, "sqlite")
