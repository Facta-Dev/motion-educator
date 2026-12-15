"""The data layer: SQLite adapter, schema and seed data.

Every SQL statement in the kit lives in this package (``schema.sql`` and
``sqlite.py``). The domain layer talks to it through ``kit.domain.ports``.
"""
from datetime import datetime, timezone


def now():
    """UTC timestamp in the format the registry has always written."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
