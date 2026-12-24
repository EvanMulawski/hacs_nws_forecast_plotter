"""WebSocket API used by the card."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import config_validation as cv

from .client import ForecastClient, ForecastError
from .const import (
    DEFAULT_REFRESH_MINUTES,
    DOMAIN,
    MAX_REFRESH_MINUTES,
    MIN_REFRESH_MINUTES,
)

# Lets a card's timer fire slightly early and still trigger a real refresh.
TIMER_SLACK = 30


@callback
def async_register(hass: HomeAssistant) -> None:
    """Register the WebSocket commands."""
    websocket_api.async_register_command(hass, websocket_forecast)


@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/forecast",
        vol.Required("latitude"): cv.latitude,
        vol.Required("longitude"): cv.longitude,
        vol.Optional("refresh_interval", default=DEFAULT_REFRESH_MINUTES): vol.All(
            vol.Coerce(float),
            vol.Range(min=MIN_REFRESH_MINUTES, max=MAX_REFRESH_MINUTES),
        ),
    }
)
@websocket_api.async_response
async def websocket_forecast(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
) -> None:
    """Return the forecast for a location."""
    client: ForecastClient | None = hass.data.get(DOMAIN)
    if client is None:
        connection.send_error(
            msg["id"], "not_loaded", "The NWS Forecast Plotter integration is not loaded"
        )
        return
    try:
        forecast = await client.async_get(
            msg["latitude"],
            msg["longitude"],
            msg["refresh_interval"] * 60 - TIMER_SLACK,
        )
    except ForecastError as err:
        connection.send_error(msg["id"], "forecast_unavailable", str(err))
        return
    connection.send_result(msg["id"], forecast)
