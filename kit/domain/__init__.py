"""The domain layer: ports, pure validation, metrics and application services.

Services depend only on the Protocols in ``ports.py``; the SQLite adapter in
``kit.data.sqlite`` satisfies them structurally. No SQL and no ``sqlite3``
import belongs here.
"""
