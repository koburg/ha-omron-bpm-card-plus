"""Verify WebSocket authorization and archive actions against Home Assistant."""

import asyncio
from pathlib import Path
from types import SimpleNamespace

import homeassistant  # Home Assistant must initialize its voluptuous compatibility first.
import pytest
from homeassistant.exceptions import Unauthorized

from custom_components.omron_bpm_card_plus import (
    DOMAIN,
    Runtime,
    _entries,
    _import,
    _import_json,
    _lock,
    _query,
    _status,
    _unlock,
)
from custom_components.omron_bpm_card_plus.archive import Archive


class Connection:
    def __init__(self, admin=True):
        self.user = SimpleNamespace(is_admin=admin)
        self.result = None
        self.error = None

    def send_result(self, message_id, result):
        self.result = result

    def send_error(self, message_id, code, message):
        self.error = (code, message)


class Hass:
    def __init__(self, archive):
        entry = SimpleNamespace(data={"device_id": "device"})
        self.data = {DOMAIN: {"test-entry": Runtime(archive, "device", lambda: None, entry)}}
        self.config_entries = SimpleNamespace(
            async_update_entry=lambda entry, data: setattr(entry, "data", data)
        )
        self.bus = SimpleNamespace(async_fire=lambda *args: None)
        self.tasks = []

    def async_create_background_task(self, coro, name, eager_start=False):
        task = asyncio.create_task(coro)
        self.tasks.append(task)
        return task

    async def async_add_executor_job(self, func, *args):
        return await asyncio.to_thread(func, *args)


def dispatch(hass, handler, connection, payload):
    async def run():
        handler(hass, connection, {"id": 1, "entry_id": "test-entry", **payload})
        await asyncio.gather(*hass.tasks)
        hass.tasks.clear()
    asyncio.run(run())


def test_all_websocket_operations_require_admin(tmp_path):
    hass = Hass(Archive(tmp_path / "test.db"))
    for handler in (_entries, _import, _import_json, _lock, _query, _status, _unlock):
        with pytest.raises(Unauthorized):
            handler(hass, Connection(admin=False), {"id": 1, "entry_id": "test-entry"})


def test_unlock_import_query_and_lock(tmp_path):
    archive = Archive(tmp_path / "test.db")
    hass = Hass(archive)
    conn = Connection()
    dispatch(hass, _unlock, conn, {"password": "test passphrase 123"})
    assert conn.result == {"unlocked": True}
    record = {
        "user": 1, "measured_at": "2026-01-02T10:00:00+01:00",
        "sys": 120, "dia": 80, "bpm": 65,
    }
    data = {"count": 1, "records": [record], "unread_users": {}}
    dispatch(hass, _import_json, conn, {"snapshot": data})
    assert conn.result == {"inserted": 1}
    dispatch(hass, _query, conn, {"user": 1})
    assert conn.result["records"] == [record]
    dispatch(hass, _lock, conn, {})
    assert conn.result == {"unlocked": False}
    dispatch(hass, _query, conn, {"user": 1})
    assert conn.error[0] == "archive_error"
