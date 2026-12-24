"""Caching NWS client shared by every card."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import UTC, datetime
import logging
from time import monotonic
from typing import Any

from aiohttp import ClientError, ClientSession

from .parser import ForecastParseError, hourly_amounts, parse_dwml

_LOGGER = logging.getLogger(__name__)

DWML_URL = "https://forecast.weather.gov/MapClick.php"
API_URL = "https://api.weather.gov"
# Generic on purpose: do not add anything identifying the user.
HEADERS = {"User-Agent": "nws-forecast-plotter-homeassistant"}

TIMEOUT = 30
RETRY_AFTER = 60
MAX_STALE = 12 * 3600
EVICT_AFTER = 24 * 3600


class ForecastError(Exception):
    """A forecast could not be retrieved."""


@dataclass
class _Entry:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    data: dict[str, Any] | None = None
    fetched: float = 0
    error: str | None = None
    failed: float = 0
    used: float = 0
    grid_url: str | None = None


class ForecastClient:
    """Fetch forecasts, sharing results between cards and devices."""

    def __init__(self, session: ClientSession) -> None:
        """Initialize the client."""
        self._session = session
        self._entries: dict[tuple[float, float], _Entry] = {}

    async def async_get(
        self, latitude: float, longitude: float, max_age: float
    ) -> dict[str, Any]:
        """Return a forecast no older than max_age seconds when NWS is reachable."""
        self._evict()
        # NWS accepts at most four decimals.
        key = (round(latitude, 4), round(longitude, 4))
        entry = self._entries.setdefault(key, _Entry())
        entry.used = monotonic()

        async with entry.lock:
            now = monotonic()
            fresh = entry.data is not None and now - entry.fetched < max_age
            backing_off = entry.error is not None and now - entry.failed < RETRY_AFTER
            if not fresh and not backing_off:
                await self._refresh(key, entry)

            usable = (
                entry.data is not None and monotonic() - entry.fetched < MAX_STALE
            )
            if not usable:
                raise ForecastError(entry.error or "No forecast available")
            return {**entry.data, "error": entry.error}

    async def _refresh(self, key: tuple[float, float], entry: _Entry) -> None:
        try:
            data = await self._fetch(key, entry)
        except ForecastError as err:
            _LOGGER.debug("Forecast refresh failed: %s", err)
            entry.error = str(err)
            entry.failed = monotonic()
            return
        entry.data = data
        entry.fetched = monotonic()
        entry.error = None

    async def _fetch(self, key: tuple[float, float], entry: _Entry) -> dict[str, Any]:
        content, grid = await asyncio.gather(
            self._fetch_dwml(key), self._fetch_grid(key, entry)
        )
        try:
            data = parse_dwml(content)
        except ForecastParseError as err:
            raise ForecastError(str(err)) from err

        amounts_available = grid is not None
        if grid is not None:
            try:
                data["amounts"]["snow"] = hourly_amounts(
                    grid.get("snowfallAmount"), data["times"]
                )
                data["amounts"]["freezing_rain"] = hourly_amounts(
                    grid.get("iceAccumulation"), data["times"]
                )
            except (AttributeError, KeyError, TypeError, ValueError) as err:
                _LOGGER.debug("Unexpected accumulation data: %s", err)
                amounts_available = False

        return {
            **data,
            "latitude": key[0],
            "longitude": key[1],
            "fetched": datetime.now(UTC).isoformat(),
            "amounts_available": amounts_available,
        }

    async def _fetch_dwml(self, key: tuple[float, float]) -> bytes:
        params = {
            "lat": f"{key[0]:.4f}",
            "lon": f"{key[1]:.4f}",
            "FcstType": "digitalDWML",
        }
        try:
            async with asyncio.timeout(TIMEOUT):
                async with self._session.get(
                    DWML_URL, params=params, headers=HEADERS
                ) as response:
                    if response.status in (400, 404):
                        raise ForecastError(
                            "NWS has no forecast for this location "
                            "(only the US and its territories are covered)"
                        )
                    if response.status != 200:
                        raise ForecastError(f"NWS returned HTTP {response.status}")
                    return await response.read()
        except TimeoutError as err:
            raise ForecastError("NWS did not respond in time") from err
        except ClientError as err:
            raise ForecastError("Could not connect to NWS") from err

    async def _fetch_grid(
        self, key: tuple[float, float], entry: _Entry
    ) -> dict[str, Any] | None:
        """Fetch the accumulation source. Optional, so failures return None."""
        try:
            async with asyncio.timeout(TIMEOUT):
                if entry.grid_url is None:
                    point = await self._get_json(
                        f"{API_URL}/points/{key[0]:g},{key[1]:g}"
                    )
                    url = point["properties"]["forecastGridData"]
                    if not url.startswith(f"{API_URL}/"):
                        return None
                    entry.grid_url = url
                return (await self._get_json(entry.grid_url))["properties"]
        except (TimeoutError, ClientError, KeyError, TypeError, ValueError) as err:
            _LOGGER.debug("Accumulation data unavailable: %r", err)
            # Grid assignments occasionally change, so look it up again next time.
            entry.grid_url = None
            return None

    async def _get_json(self, url: str) -> dict[str, Any]:
        async with self._session.get(url, headers=HEADERS) as response:
            response.raise_for_status()
            return await response.json(content_type=None)

    def _evict(self) -> None:
        """Drop locations nobody asks for any more, such as a phone's old positions."""
        cutoff = monotonic() - EVICT_AFTER
        for key, entry in list(self._entries.items()):
            if entry.used < cutoff and not entry.lock.locked():
                del self._entries[key]
