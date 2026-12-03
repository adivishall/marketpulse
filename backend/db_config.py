"""Database settings for app.py and the update scripts.

Values come from environment variables, or from a backend/.env file
(copy .env.example to .env and fill in your own MySQL password).
.env is private: never commit it or put it in a shared ZIP.
"""
import os
from pathlib import Path

ENV_FILE = Path(__file__).with_name(".env")


def load_env_file(path=ENV_FILE):
    """Read KEY=VALUE lines into os.environ without overriding real env vars."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


load_env_file()

if "DB_PASSWORD" not in os.environ:
    raise SystemExit(
        "DB_PASSWORD is not set. Copy backend/.env.example to backend/.env "
        "and put your MySQL password there."
    )

DB_CONFIG = {
    "host": os.environ.get("DB_HOST", "localhost"),
    "port": int(os.environ.get("DB_PORT", "3306")),
    "user": os.environ.get("DB_USER", "root"),
    "password": os.environ["DB_PASSWORD"],
    "database": os.environ.get("DB_NAME", "course_project"),
}
