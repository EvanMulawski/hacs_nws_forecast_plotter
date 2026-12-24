"""Tests for setup, the WebSocket command and caching."""

import re
from unittest.mock import patch

import pytest

from homeassistant.config_entries import SOURCE_USER
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.setup import async_setup_component

from custom_components.nws_forecast_plotter.client import DWML_URL
from custom_components.nws_forecast_plotter.const import CARD_URL, DOMAIN

DWML = re.compile(re.escape(DWML_URL))
POINTS = re.compile(r"https://api\.weather\.gov/points/")
GRID = "https://api.weather.gov/gridpoints/BOX/71,90"
REQUEST = {"type": f"{DOMAIN}/forecast", "latitude": 42.3601, "longitude": -71.0589}


@pytest.fixture
async def ws(hass, hass_ws_client):
    """Set up the integration through its config flow."""
    # The compiled frontend is not installed in the test environment.
    hass.config.components.add("frontend")
    assert await async_setup_component(hass, "http", {})
    assert await async_setup_component(hass, "websocket_api", {})
    with (
        patch(f"custom_components.{DOMAIN}.add_extra_js_url") as add,
        patch(f"custom_components.{DOMAIN}.remove_extra_js_url") as remove,
    ):
        result = await hass.config_entries.flow.async_init(
            DOMAIN, context={"source": SOURCE_USER}
        )
        assert result["type"] is FlowResultType.FORM
        result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
        assert result["type"] is FlowResultType.CREATE_ENTRY
        await hass.async_block_till_done()
        assert add.call_args.args[1].startswith(CARD_URL)
        yield await hass_ws_client(hass)
        entry = hass.config_entries.async_entries(DOMAIN)[0]
        assert await hass.config_entries.async_unload(entry.entry_id)
        remove.assert_called_once_with(*add.call_args.args)


async def _ask(ws, **extra):
    await ws.send_json_auto_id({**REQUEST, **extra})
    return await ws.receive_json()


def _mock_grid(aioclient_mock) -> None:
    aioclient_mock.get(POINTS, json={"properties": {"forecastGridData": GRID}})
    layer = {"values": [{"validTime": "2026-12-24T04:00:00+00:00/PT1H", "value": 25.4}]}
    aioclient_mock.get(GRID, json={"properties": {"snowfallAmount": layer}})


async def test_forecast_is_shared(ws, aioclient_mock, dwml) -> None:
    aioclient_mock.get(DWML, content=dwml)
    _mock_grid(aioclient_mock)
    first = await _ask(ws)
    assert first["success"]
    assert first["result"]["amounts"]["snow"][0] == 1.0
    assert first["result"]["amounts_available"] is True
    assert first["result"]["error"] is None
    assert aioclient_mock.call_count == 3
    await _ask(ws)
    assert aioclient_mock.call_count == 3


async def test_amounts_are_optional(ws, aioclient_mock, dwml) -> None:
    aioclient_mock.get(DWML, content=dwml)
    aioclient_mock.get(POINTS, status=500)
    response = await _ask(ws)
    assert response["success"]
    assert response["result"]["amounts_available"] is False


async def test_stale_forecast_survives_an_outage(ws, aioclient_mock, dwml) -> None:
    aioclient_mock.get(DWML, content=dwml)
    _mock_grid(aioclient_mock)
    await _ask(ws)
    aioclient_mock.clear_requests()
    aioclient_mock.get(DWML, status=503)
    _mock_grid(aioclient_mock)
    with patch("custom_components.nws_forecast_plotter.client.monotonic") as clock:
        from time import monotonic

        clock.return_value = monotonic() + 3600
        response = await _ask(ws)
        assert response["success"]
        assert response["result"]["error"] == "NWS returned HTTP 503"
        calls = aioclient_mock.call_count
        await _ask(ws)
        assert aioclient_mock.call_count == calls


async def test_errors(ws, aioclient_mock) -> None:
    aioclient_mock.get(DWML, status=400)
    aioclient_mock.get(POINTS, status=404)
    response = await _ask(ws)
    assert response["error"]["code"] == "forecast_unavailable"
    assert "only the US" in response["error"]["message"]
    response = await _ask(ws, refresh_interval=1)
    assert response["error"]["code"] == "invalid_format"
