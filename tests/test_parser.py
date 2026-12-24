"""Tests for the feed parsers."""

import pytest

from custom_components.nws_forecast_plotter.parser import (
    ForecastParseError,
    hourly_amounts,
    parse_dwml,
)


def test_parse_dwml(dwml: bytes) -> None:
    data = parse_dwml(dwml)
    assert data["location"] == "Boston MA"
    assert len(data["times"]) == 168
    assert data["times"][0] == "2026-12-23T23:00:00-05:00"
    for values in (*data["series"].values(), *data["weather"].values()):
        assert len(values) == 168

    series = data["series"]
    assert series["temperature"][:4] == [36, 37, 38, 40]
    assert series["gusts"][5:8] == [None, 20, 22]
    assert series["precipitation"][:3] == [9, 11, 13]
    assert series["heat_index"] == [None] * 168
    # NWS labels 1 pm to 7 pm as 0.84 inches.
    assert sum(data["amounts"]["rain"][14:20]) == pytest.approx(0.84)
    assert data["weather"]["rain"][:6] == [0, 0, 0, 1, 2, 2]
    assert max(data["weather"]["rain"]) == 4
    assert any(data["weather"]["snow"])


@pytest.mark.parametrize(
    ("weather_type", "category"),
    [
        ("thunderstorms", "thunder"),
        ("freezing rain", "freezing_rain"),
        ("freezing drizzle", "freezing_rain"),
        ("ice pellets", "sleet"),
        ("snow showers", "snow"),
        ("rain showers", "rain"),
        ("fog", None),
        ("blowing snow", None),
    ],
)
def test_weather_categories(dwml: bytes, weather_type: str, category: str | None) -> None:
    content = dwml.replace(
        b'weather-type="rain"', f'weather-type="{weather_type}"'.encode()
    ).replace(b'weather-type="snow"', b'weather-type="fog"')
    weather = parse_dwml(content)["weather"]
    assert {key for key, levels in weather.items() if any(levels)} == (
        {category} if category else set()
    )


def test_melted_snow_is_not_rain(dwml: bytes) -> None:
    data = parse_dwml(dwml.replace(b'weather-type="rain"', b'weather-type="snow"'))
    assert not any(data["amounts"]["rain"])


@pytest.mark.parametrize("content", [b"", b"<html><p>oops</html>", b"<dwml/>"])
def test_parse_dwml_rejects_other_content(content: bytes) -> None:
    with pytest.raises(ForecastParseError):
        parse_dwml(content)


def test_hourly_amounts() -> None:
    layer = {"values": [{"validTime": "2026-12-24T06:00:00+00:00/PT2H", "value": 50.8}]}
    times = [f"2026-12-24T0{hour}:00:00-05:00" for hour in range(4)]
    assert hourly_amounts(layer, times) == [None, 1.0, 1.0, None]
    assert hourly_amounts(None, times) == [None] * 4
