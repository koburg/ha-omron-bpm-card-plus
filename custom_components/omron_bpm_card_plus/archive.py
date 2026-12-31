"""Encrypted measurement archive, independent of Home Assistant."""

from collections import Counter
from datetime import datetime
import hashlib
import json
from pathlib import Path
import threading

from sqlcipher3 import dbapi2 as sqlite


class ArchiveError(Exception):
    """A safe-to-display archive error."""


def _normalize(record):
    if not isinstance(record, dict):
        raise ArchiveError("Ugyldig måling.")
    try:
        user = record["user"]
        when = record["measured_at"]
        values = [record["sys"], record["dia"], record["bpm"]]
        if type(user) is not int or user < 1:
            raise ValueError
        if not isinstance(when, str) or datetime.fromisoformat(when).utcoffset() is None:
            raise ValueError
        if any(type(value) is not int or value <= 0 for value in values):
            raise ValueError
        flags = ("irregular_pulse", "body_movement", "possible_afib", "cuff_loose", "improper_position")
        if any(record.get(flag) is not None and type(record[flag]) is not bool for flag in flags):
            raise ValueError
        if any(record.get(key) is not None and not isinstance(record[key], str)
               for key in ("user_alias", "device_time")):
            raise ValueError
        if any(record.get(key) is not None and type(record[key]) is not int
               for key in ("slot", "sequence")):
            raise ValueError
    except (KeyError, ValueError, TypeError):
        raise ArchiveError("Måling mangler bruger, tidspunkt eller gyldige værdier.") from None
    allowed = (
        "user", "user_alias", "measured_at", "device_time", "sys", "dia", "bpm",
        "irregular_pulse", "body_movement", "possible_afib", "cuff_loose",
        "improper_position", "slot", "sequence",
    )
    return {key: record[key] for key in allowed if key in record}


def _fingerprint(record):
    identity = [record[key] for key in ("user", "measured_at", "sys", "dia", "bpm")]
    return hashlib.sha256(
        json.dumps(identity, separators=(",", ":"), ensure_ascii=False).encode()
    ).hexdigest()


class Archive:
    """Keep the passphrase in memory only, and serialize database operations."""

    def __init__(self, path):
        self.path = Path(path)
        self._password = None
        self._lock = threading.RLock()

    @property
    def unlocked(self):
        return self._password is not None

    def unlock(self, password, allow_create=True):
        if not isinstance(password, str) or len(password) < 12 or "\x00" in password:
            raise ArchiveError("Koden skal indeholde mindst 12 tegn.")
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            existing = self.path.exists()
            if not existing and not allow_create:
                raise ArchiveError("Arkivfilen mangler. Gendan den fra din sikkerhedskopi.")
            connection = sqlite.connect(str(self.path))
            try:
                # SQLCipher's key pragma does not accept a bound parameter.
                escaped = password.replace("'", "''")
                connection.execute(f"PRAGMA key = '{escaped}'")
                if not connection.execute("PRAGMA cipher_version").fetchone():
                    raise ArchiveError("SQLCipher er ikke tilgængelig.")
                connection.execute("PRAGMA temp_store = MEMORY")
                connection.execute("SELECT count(*) FROM sqlite_master").fetchone()
                if existing:
                    row = connection.execute(
                        "SELECT value FROM archive_meta WHERE key = 'schema_version'"
                    ).fetchone()
                    if row != ("1",):
                        raise ArchiveError("Ukendt databaseformat.")
                else:
                    connection.execute(
                        "CREATE TABLE archive_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)"
                    )
                    connection.execute(
                        "INSERT INTO archive_meta VALUES ('schema_version', '1')"
                    )
                    connection.execute(
                        "CREATE TABLE measurements ("
                        "id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL, "
                        "sequence INTEGER, user INTEGER NOT NULL, measured_at TEXT NOT NULL, "
                        "payload TEXT NOT NULL, UNIQUE(fingerprint, sequence))"
                    )
                    connection.commit()
            except sqlite.DatabaseError as exc:
                raise ArchiveError("Databasen kunne ikke åbnes: forkert kode eller beskadiget fil.") from exc
            finally:
                connection.close()
            self._password = password

    def lock(self):
        with self._lock:
            self._password = None

    def _connect(self):
        if self._password is None:
            raise ArchiveError("Arkivet er låst.")
        connection = sqlite.connect(str(self.path))
        escaped = self._password.replace("'", "''")
        connection.execute(f"PRAGMA key = '{escaped}'")
        connection.execute("PRAGMA temp_store = MEMORY")
        return connection

    def import_snapshot(self, snapshot):
        if not isinstance(snapshot, dict) or not isinstance(snapshot.get("records"), list):
            raise ArchiveError("Ugyldigt svar fra Omron.")
        if not isinstance(snapshot.get("unread_users"), dict):
            raise ArchiveError("Omron-svaret mangler læsestatus for brugerne.")
        if snapshot["unread_users"]:
            raise ArchiveError("Ikke alle brugerområder kunne læses; importen blev afbrudt.")
        records = [_normalize(record) for record in snapshot["records"]]
        if type(snapshot.get("count")) is not int or snapshot["count"] != len(records):
            raise ArchiveError("Antallet i Omron-svaret stemmer ikke.")
        with self._lock:
            connection = self._connect()
            try:
                counts = Counter()
                inserted = 0
                with connection:
                    for record in records:
                        fingerprint = _fingerprint(record)
                        counts[fingerprint] += 1
                        existing = connection.execute(
                            "SELECT count(*) FROM measurements WHERE fingerprint = ?",
                            (fingerprint,),
                        ).fetchone()[0]
                        if counts[fingerprint] > existing:
                            connection.execute(
                                "INSERT INTO measurements "
                                "(fingerprint, user, measured_at, payload) VALUES (?, ?, ?, ?)",
                                (fingerprint, record["user"], record["measured_at"],
                                 json.dumps(record, ensure_ascii=False)),
                            )
                            inserted += 1
                return inserted
            finally:
                connection.close()

    def add_event(self, data):
        record = _normalize(data)
        sequence = record.get("sequence")
        if type(sequence) is not int:
            raise ArchiveError("Målingen mangler Omrons sekvensnummer.")
        fingerprint = _fingerprint(record)
        with self._lock:
            connection = self._connect()
            try:
                with connection:
                    if connection.execute(
                        "SELECT 1 FROM measurements WHERE fingerprint = ? AND sequence = ?",
                        (fingerprint, sequence),
                    ).fetchone():
                        return False
                    prior = connection.execute(
                        "SELECT id FROM measurements WHERE fingerprint = ? AND sequence IS NULL "
                        "ORDER BY id LIMIT 1", (fingerprint,)
                    ).fetchone()
                    if prior:
                        connection.execute(
                            "UPDATE measurements SET sequence = ? WHERE id = ?",
                            (sequence, prior[0]),
                        )
                    else:
                        connection.execute(
                            "INSERT INTO measurements "
                            "(fingerprint, sequence, user, measured_at, payload) "
                            "VALUES (?, ?, ?, ?, ?)",
                            (fingerprint, sequence, record["user"], record["measured_at"],
                             json.dumps(record, ensure_ascii=False)),
                        )
                return True
            finally:
                connection.close()

    def query(self, user, limit=500, offset=0):
        if (type(user) is not int or user < 1 or type(limit) is not int
                or not 1 <= limit <= 1000 or type(offset) is not int or offset < 0):
            raise ArchiveError("Ugyldigt brugerfilter.")
        with self._lock:
            connection = self._connect()
            try:
                rows = connection.execute(
                    "SELECT payload FROM measurements WHERE user = ? "
                    "ORDER BY datetime(measured_at) DESC, id DESC LIMIT ? OFFSET ?",
                    (user, limit, offset),
                ).fetchall()
                total = connection.execute(
                    "SELECT count(*) FROM measurements WHERE user = ?", (user,)
                ).fetchone()[0]
                return {"records": [json.loads(row[0]) for row in rows], "total": total}
            finally:
                connection.close()
