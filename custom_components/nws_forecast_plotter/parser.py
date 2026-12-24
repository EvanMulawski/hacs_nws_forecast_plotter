"""Pure parsing helpers for the NWS digitalDWML and gridpoint feeds."""

from __future__ import annotations

from datetime import datetime, timedelta
import re
from typing import Any
from xml.etree.ElementTree import Element, ParseError

from defusedxml import DefusedXmlException
from defusedxml.ElementTree import fromstring

MM_PER_INCH = 25.4
HOUR = timedelta(hours=1)

# (output key, DWML tag, DWML "type" attribute)
SERIES = (
    ("temperature", "temperature", "hourly"),
    ("dewpoint", "temperature", "dew point"),
    ("wind_chill", "temperature", "wind chill"),
    ("heat_index", "temperature", "heat index"),
    ("wind", "wind-speed", "sustained"),
    ("gusts", "wind-speed", "gust"),
    ("wind_direction", "direction", "wind"),
    ("sky_cover", "cloud-amount", "total"),
    ("precipitation", "probability-of-precipitation", None),
    ("humidity", "humidity", "relative"),
)

PRECIPITATION_TYPES = ("rain", "thunder", "snow", "freezing_rain", "sleet")

# 1 = slight chance, 2 = chance, 3 = likely, 4 = occasional or certain.
COVERAGE_LEVELS = {
    "slight chance": 1,
    "isolated": 1,
    "patchy": 1,
    "chance": 2,
    "scattered": 2,
    "areas": 2,
    "likely": 3,
    "numerous": 3,
}
CERTAIN = 4

_DURATION = re.compile(r"^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$")


class ForecastParseError(ValueError):
    """The response is not a usable forecast."""


def _number(element: Element) -> float | None:
    try:
        return float(element.text) if element.text else None
    except ValueError:
        return None


def _values(element: Element | None, count: int) -> list[float | None]:
    values = [] if element is None else [_number(v) for v in element.findall("value")]
    return (values + [None] * count)[:count]


def _categories(weather_type: str) -> tuple[str, ...]:
    """Map a DWML weather type to the panels it belongs to."""
    name = weather_type.lower()
    if "thunder" in name:
        return ("thunder",)
    if "freezing rain" in name or "freezing drizzle" in name:
        return ("freezing_rain",)
    if "ice pellets" in name or "sleet" in name:
        return ("sleet",)
    if "blowing" in name or "drifting" in name:
        return ()
    if "snow" in name or "flurries" in name:
        return ("snow",)
    if "rain" in name or "drizzle" in name:
        return ("rain",)
    return ()


def _parse_weather(element: Element | None, count: int) -> dict[str, list[int]]:
    weather = {key: [0] * count for key in PRECIPITATION_TYPES}
    if element is None:
        return weather
    for index, conditions in enumerate(element.findall("weather-conditions")[:count]):
        for value in conditions.findall("value"):
            coverage = (value.get("coverage") or "").lower()
            level = COVERAGE_LEVELS.get(coverage, CERTAIN)
            for category in _categories(value.get("weather-type") or ""):
                weather[category][index] = max(weather[category][index], level)
    return weather


def parse_dwml(content: bytes) -> dict[str, Any]:
    """Parse a digitalDWML document into hourly arrays."""
    try:
        root = fromstring(content)
    except (ParseError, DefusedXmlException, ValueError) as err:
        raise ForecastParseError("NWS did not return a forecast document") from err

    parameters = root.find("data/parameters")
    if root.tag != "dwml" or parameters is None:
        raise ForecastParseError("NWS returned no forecast for this location")

    times = [
        element.text.strip()
        for element in root.findall("data/time-layout/start-valid-time")
        if element.text
    ]
    if not times:
        raise ForecastParseError("NWS returned a forecast without any hours")
    count = len(times)

    series = {}
    for key, tag, kind in SERIES:
        path = tag if kind is None else f"{tag}[@type='{kind}']"
        series[key] = _values(parameters.find(path), count)

    weather = _parse_weather(parameters.find("weather"), count)
    # hourly-qpf is the liquid equivalent of all precipitation, so melted snow would
    # count as rain unless it is limited to the hours with rain in the forecast.
    rain = [
        amount if level else None
        for amount, level in zip(
            _values(parameters.find("hourly-qpf"), count), weather["rain"], strict=True
        )
    ]

    return {
        "location": root.findtext("data/location/area-description")
        or root.findtext("data/location/city"),
        "issued": root.findtext("head/product/creation-date"),
        "times": times,
        "series": series,
        "weather": weather,
        "amounts": {
            "rain": rain,
            "snow": [None] * count,
            "freezing_rain": [None] * count,
        },
    }


def _duration(value: str) -> timedelta:
    match = _DURATION.match(value)
    if not match:
        raise ValueError(f"Unsupported duration: {value}")
    weeks, days, hours, minutes = (int(part or 0) for part in match.groups())
    return timedelta(weeks=weeks, days=days, hours=hours, minutes=minutes)


def hourly_amounts(layer: dict[str, Any] | None, times: list[str]) -> list[float | None]:
    """Spread a gridpoint accumulation layer (mm) evenly over hours, in inches."""
    amounts: dict[datetime, float] = {}
    for item in (layer or {}).get("values", []):
        if item.get("value") is None:
            continue
        start_text, _, duration_text = item["validTime"].partition("/")
        start = datetime.fromisoformat(start_text)
        hours = max(1, round(_duration(duration_text) / HOUR))
        for offset in range(hours):
            amounts[start + offset * HOUR] = item["value"] / hours / MM_PER_INCH

    result = []
    for time in times:
        amount = amounts.get(datetime.fromisoformat(time))
        result.append(None if amount is None else round(amount, 4))
    return result
