"""Tests for encrypted storage using fictional measurements."""

import importlib.util
from pathlib import Path
import sqlite3

import pytest

path = Path(__file__).parents[1] / "custom_components/omron_bpm_card_plus/archive.py"
spec = importlib.util.spec_from_file_location("archive_under_test", path)
archive_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archive_module)
Archive = archive_module.Archive
ArchiveError = archive_module.ArchiveError


@pytest.fixture
def record():
    return {
        "user": 1,
        "measured_at": "2026-01-02T10:00:00+01:00",
        "sys": 120,
        "dia": 80,
        "bpm": 65,
        "cuff_loose": False,
    }


@pytest.fixture
def archive(tmp_path):
    result = Archive(tmp_path / "measurements.db")
    result.unlock("long secure password")
    return result


def snapshot(records):
    return {"count": len(records), "records": records, "unread_users": {}}


def test_encrypted_wrong_key_and_restart(archive, record):
    archive.import_snapshot(snapshot([record]))
    archive.lock()
    with pytest.raises(ArchiveError, match="låst"):
        archive.query(1)
    with pytest.raises(ArchiveError):
        archive.unlock("wrong password 123")
    assert not archive.unlocked
    with sqlite3.connect(archive.path) as connection:
        with pytest.raises(sqlite3.DatabaseError):
            connection.execute("SELECT * FROM measurements").fetchall()
    assert b"2026-01-02" not in archive.path.read_bytes()
    archive.unlock("long secure password")
    assert archive.query(1)["records"] == [record]


def test_import_is_idempotent_and_preserves_duplicate_occurrences(archive, record):
    assert archive.import_snapshot(snapshot([record, record])) == 2
    assert archive.import_snapshot(snapshot([record, record])) == 0
    assert archive.query(1)["total"] == 2


def test_event_reconciles_snapshot_and_sequence(archive, record):
    archive.import_snapshot(snapshot([record]))
    assert archive.add_event({**record, "sequence": 12})
    assert not archive.add_event({**record, "sequence": 12})
    assert archive.add_event({**record, "sequence": 13})
    assert archive.query(1)["total"] == 2
    assert archive.import_snapshot(snapshot([record, record])) == 0


def test_invalid_or_partial_import_does_not_change_archive(archive, record):
    with pytest.raises(ArchiveError, match="brugerområder"):
        archive.import_snapshot({"count": 1, "records": [record], "unread_users": {"2": "failed"}})
    with pytest.raises(ArchiveError, match="mangler"):
        archive.import_snapshot(snapshot([record, {**record, "bpm": None}]))
    with pytest.raises(ArchiveError, match="mangler"):
        archive.import_snapshot(snapshot([{**record, "cuff_loose": "false"}]))
    with pytest.raises(ArchiveError, match="læsestatus"):
        archive.import_snapshot({"count": 1, "records": [record]})
    assert archive.query(1)["total"] == 0


def test_users_separated_and_ordered(archive, record):
    earlier = {**record, "measured_at": "2026-01-01T10:00:00+01:00"}
    other = {**record, "user": 2}
    archive.import_snapshot(snapshot([earlier, other, record]))
    result = archive.query(1)
    assert result["total"] == 2
    assert result["records"] == [record, earlier]
    assert archive.query(1, limit=1, offset=1)["records"] == [earlier]
    assert archive.query(2)["records"] == [other]


def test_password_with_quotes_is_accepted(tmp_path, record):
    archive = Archive(tmp_path / "quoted.db")
    archive.unlock("a very 'long' password")
    archive.import_snapshot(snapshot([record]))
    archive.lock()
    archive.unlock("a very 'long' password")
    assert archive.query(1)["total"] == 1


def test_missing_existing_archive_is_not_silently_recreated(tmp_path):
    archive = Archive(tmp_path / "missing.db")
    with pytest.raises(ArchiveError, match="mangler"):
        archive.unlock("long secure password", allow_create=False)
    assert not archive.path.exists()
