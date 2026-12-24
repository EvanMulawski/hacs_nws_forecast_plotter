"""NWS Forecast Plotter: hourly NWS forecast graphs for dashboards."""

from __future__ import annotations

from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url, remove_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.typing import ConfigType
from homeassistant.loader import async_get_integration

from . import websocket
from .client import ForecastClient
from .const import CARD_FILENAME, CARD_URL, DOMAIN

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def _async_card_url(hass: HomeAssistant) -> str:
    """Return the card URL, versioned so browsers pick up new releases."""
    integration = await async_get_integration(hass, DOMAIN)
    return f"{CARD_URL}?v={integration.version}"


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register what can only be registered once per Home Assistant run."""
    path = Path(__file__).parent / "frontend" / CARD_FILENAME
    await hass.http.async_register_static_paths(
        [StaticPathConfig(CARD_URL, str(path), True)]
    )
    websocket.async_register(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Start serving forecasts and load the card on every dashboard."""
    hass.data[DOMAIN] = ForecastClient(async_get_clientsession(hass))
    add_extra_js_url(hass, await _async_card_url(hass))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Stop serving forecasts and loading the card."""
    remove_extra_js_url(hass, await _async_card_url(hass))
    hass.data.pop(DOMAIN)
    return True
