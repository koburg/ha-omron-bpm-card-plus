"""Verify the configuration flow against Home Assistant."""

import asyncio
from types import SimpleNamespace

import homeassistant

from custom_components.omron_bpm_card_plus import config_flow


def test_flow_offers_omron_devices(monkeypatch):
    device = SimpleNamespace(
        id="device-id", name="Example", name_by_user=None,
        disabled=False, config_entries={"omron-entry"},
    )
    registry = SimpleNamespace(devices={"device-id": device})
    monkeypatch.setattr(config_flow.dr, "async_get", lambda hass: registry)
    flow = config_flow.OmronBpmConfigFlow()
    flow.hass = SimpleNamespace(
        config_entries=SimpleNamespace(
            async_entries=lambda domain: [SimpleNamespace(entry_id="omron-entry")]
        )
    )
    result = asyncio.run(flow.async_step_user())
    assert result["type"] == "form"
    assert result["errors"] == {}
    assert result["data_schema"]({"device_id": "device-id"})["device_id"] == "device-id"


def test_flow_explains_when_no_devices_exist(monkeypatch):
    monkeypatch.setattr(config_flow.dr, "async_get", lambda hass: SimpleNamespace(devices={}))
    flow = config_flow.OmronBpmConfigFlow()
    flow.hass = SimpleNamespace(
        config_entries=SimpleNamespace(async_entries=lambda domain: [])
    )
    result = asyncio.run(flow.async_step_user())
    assert result["errors"] == {"base": "no_devices"}
