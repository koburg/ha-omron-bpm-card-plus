"""Configuration flow for the encrypted Omron archive."""

import voluptuous as vol

from homeassistant import config_entries
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import selector

from .const import DOMAIN


class OmronBpmConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        errors = {}
        registry = dr.async_get(self.hass)
        omron_entries = {
            entry.entry_id for entry in self.hass.config_entries.async_entries("omron")
        }
        devices = [
            device
            for device in registry.devices.values()
            if not device.disabled and device.config_entries.intersection(omron_entries)
        ]
        if user_input is not None:
            device_id = user_input["device_id"]
            if not any(device.id == device_id for device in devices):
                errors["base"] = "invalid_device"
            else:
                await self.async_set_unique_id(device_id)
                self._abort_if_unique_id_configured()
                device = registry.async_get(device_id)
                return self.async_create_entry(
                    title=device.name_by_user or device.name or "Omron",
                    data={"device_id": device_id},
                )
        options = [
            selector.SelectOptionDict(
                value=device.id,
                label=device.name_by_user or device.name or device.id,
            )
            for device in devices
        ]
        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema(
                {
                    vol.Required("device_id"): selector.SelectSelector(
                        selector.SelectSelectorConfig(options=options)
                    )
                }
            ),
            errors={"base": "no_devices"} if not devices else errors,
        )
