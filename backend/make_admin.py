"""Give an existing account the admin role, so it can create Trading Arena competitions.

    python make_admin.py <username>

Needs migration 004 (it creates the user_roles table). The user must sign out
and in again to see the "Create competition" button.
"""
import sys

import mysql.connector
from db_config import DB_CONFIG

if len(sys.argv) != 2:
    raise SystemExit("Usage: python make_admin.py <username>")

connection = mysql.connector.connect(**DB_CONFIG)
cursor = connection.cursor()
try:
    cursor.execute("SELECT user_id FROM users WHERE username = %s", (sys.argv[1],))
    row = cursor.fetchone()
    if not row:
        raise SystemExit(f"No user called {sys.argv[1]!r}. Register it in the app first.")
    cursor.execute("INSERT IGNORE INTO user_roles (user_id, role) VALUES (%s, 'admin')", (row[0],))
    connection.commit()
    print(f"{sys.argv[1]} is now an admin. Sign out and in again to see admin options.")
except mysql.connector.Error as e:
    if e.errno == 1146:
        raise SystemExit("Run migrations/004_alerts_notifications_competitions.sql first.")
    raise
finally:
    cursor.close()
    connection.close()
