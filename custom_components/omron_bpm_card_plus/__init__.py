"""Local, encrypted Omron measurement archive and dashboard card."""

from dataclasses import dataclass
import logging
from pathlib import Path

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv

from .archive import Archive, ArchiveError
from .const import DOMAIN, EVENT_MEASUREMENT, FRONTEND_URL

_LOGGER = logging.getLogger(__name__)


@dataclass
class Runtime:
    archive: Archive
    device_id: str
    unsubscribe: object
    entry: ConfigEntry


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    hass.data.setdefault(DOMAIN, {})
    await hass.http.async_register_static_paths(
        [StaticPathConfig(FRONTEND_URL, str(Path(__file__).parent / "card.js"), True)]
    )
    for command in (_entries, _status, _unlock, _lock, _query, _import, _import_json):
        websocket_api.async_register_command(hass, command)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    archive = Archive(hass.config.path(".storage", f"{DOMAIN}_{entry.entry_id}.db"))

    @callback
    def handle_event(event):
        if event.data.get("device_id") != entry.data["device_id"]:
            return
        if not archive.unlocked:
            _LOGGER.warning("Omron archive is locked; import the device memory after unlocking")
            return
        hass.async_create_task(_store_event(hass, entry.entry_id, archive, dict(event.data)))

    unsubscribe = hass.bus.async_listen(EVENT_MEASUREMENT, handle_event)
    hass.data[DOMAIN][entry.entry_id] = Runtime(
        archive=archive, device_id=entry.data["device_id"], unsubscribe=unsubscribe, entry=entry
    )
    return True


async def _store_event(hass, entry_id, archive, event):
    try:
        changed = await hass.async_add_executor_job(archive.add_event, event)
        if changed:
            hass.bus.async_fire(f"{DOMAIN}_updated", {"entry_id": entry_id})
    except ArchiveError as err:
        _LOGGER.error("Could not save an Omron measurement: %s", err)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    runtime = hass.data[DOMAIN].pop(entry.entry_id)
    runtime.unsubscribe()
    await hass.async_add_executor_job(runtime.archive.lock)
    return True


def _runtime(hass, connection, msg):
    runtime = hass.data[DOMAIN].get(msg["entry_id"])
    if runtime is None:
        raise HomeAssistantError("Integrationen er ikke tilgængelig.")
    return runtime


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/entries"})
@websocket_api.require_admin
@websocket_api.async_response
async def _entries(hass, connection, msg):
    entries = [
        {"entry_id": entry.entry_id, "title": entry.title}
        for entry in hass.config_entries.async_entries(DOMAIN)
        if entry.entry_id in hass.data[DOMAIN]
    ]
    connection.send_result(msg["id"], entries)


@websocket_api.websocket_command(
    {vol.Required("type"): f"{DOMAIN}/status", vol.Required("entry_id"): cv.string}
)
@websocket_api.require_admin
@websocket_api.async_response
async def _status(hass, connection, msg):
    runtime = _runtime(hass, connection, msg)
    connection.send_result(msg["id"], {"unlocked": runtime.archive.unlocked})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/unlock",
        vol.Required("entry_id"): cv.string,
        vol.Required("password"): cv.string,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _unlock(hass, connection, msg):
    runtime = _runtime(hass, connection, msg)
    try:
        await hass.async_add_executor_job(
            runtime.archive.unlock, msg["password"], not runtime.entry.data.get("initialized", False)
        )
    except ArchiveError as err:
        connection.send_error(msg["id"], "archive_error", str(err))
        return
    if not runtime.entry.data.get("initialized", False):
        hass.config_entries.async_update_entry(
            runtime.entry, data={**runtime.entry.data, "initialized": True}
        )
    connection.send_result(msg["id"], {"unlocked": True})


@websocket_api.websocket_command(
    {vol.Required("type"): f"{DOMAIN}/lock", vol.Required("entry_id"): cv.string}
)
@websocket_api.require_admin
@websocket_api.async_response
async def _lock(hass, connection, msg):
    runtime = _runtime(hass, connection, msg)
    await hass.async_add_executor_job(runtime.archive.lock)
    hass.bus.async_fire(f"{DOMAIN}_updated", {"entry_id": msg["entry_id"], "locked": True})
    connection.send_result(msg["id"], {"unlocked": False})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/query",
        vol.Required("entry_id"): cv.string,
        vol.Required("user"): vol.All(int, vol.Range(min=1, max=10)),
        vol.Optional("offset", default=0): vol.All(int, vol.Range(min=0)),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _query(hass, connection, msg):
    runtime = _runtime(hass, connection, msg)
    try:
        result = await hass.async_add_executor_job(
            runtime.archive.query, msg["user"], 500, msg.get("offset", 0)
        )
    except ArchiveError as err:
        connection.send_error(msg["id"], "archive_error", str(err))
        return
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {vol.Required("type"): f"{DOMAIN}/import", vol.Required("entry_id"): cv.string}
)
@websocket_api.require_admin
@websocket_api.async_response
async def _import(hass, connection, msg):
    runtime = _runtime(hass, connection, msg)
    if not runtime.archive.unlocked:
        connection.send_error(msg["id"], "archive_locked", "Arkivet er låst.")
        return
    try:
        snapshot = await hass.services.async_call(
            "omron",
            "read_stored_records",
            {"device_id": runtime.device_id},
            blocking=True,
            return_response=True,
        )
        inserted = await hass.async_add_executor_job(runtime.archive.import_snapshot, snapshot)
    except (ArchiveError, HomeAssistantError) as err:
        connection.send_error(msg["id"], "import_failed", str(err))
        return
    connection.send_result(msg["id"], {"inserted": inserted})


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/import_json",
        vol.Required("entry_id"): cv.string,
        vol.Required("snapshot"): dict,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
async def _import_json(hass, connection, msg):
    runtime = _runtime(hass, connection, msg)
    try:
        inserted = await hass.async_add_executor_job(
            runtime.archive.import_snapshot, msg["snapshot"]
        )
    except ArchiveError as err:
        connection.send_error(msg["id"], "import_failed", str(err))
        return
    hass.bus.async_fire(f"{DOMAIN}_updated", {"entry_id": msg["entry_id"]})
    connection.send_result(msg["id"], {"inserted": inserted})
