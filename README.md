# NWS Forecast Plotter for Home Assistant

A dashboard card that draws the hourly National Weather Service forecast, in the style of the NWS
[hourly weather graph](https://forecast.weather.gov/MapClick.php?lat=44.27&lon=-71.3&FcstType=graphical).

![The card in a dark theme](docs/card.jpg)

- Temperature, dewpoint, wind chill and heat index
- Surface wind, gusts and wind barbs
- Sky cover, precipitation potential and relative humidity
- Rain, thunder, snow, freezing rain and sleet likelihood, with rain, snow and ice amounts
- Every data type can be turned on or off
- Follows your dashboard theme and adapts to its width (wide looks best)

Forecasts cover the United States and its territories, in US units. No API key is needed.

## Install

Requires Home Assistant 2024.7 or newer.

1. In HACS, open the menu, choose **Custom repositories**, and add
   `https://github.com/EvanMulawski/hacs_nws_forecast_plotter` with the type **Integration**.
2. Download **NWS Forecast Plotter** and restart Home Assistant.
3. Go to **Settings > Devices & services > Add integration** and add **NWS Forecast Plotter**.
4. Refresh your browser, edit a dashboard, and add the **NWS Forecast Plotter** card.

The integration loads the card itself, so there is no dashboard resource to add. To install without
HACS, copy `custom_components/nws_forecast_plotter` into your `custom_components` folder and continue
from the restart.

## Card options

Everything can be set in the visual editor.

| Option | Default | Description |
| --- | --- | --- |
| `entity` | | Entity that provides the location: a zone, person, device tracker, or anything with `latitude` and `longitude` attributes. Overrides the coordinates. |
| `latitude`, `longitude` | Home Assistant's location | Fixed location. Set both or neither. |
| `title` | Place name from NWS | Card title. |
| `hours` | `48` | Hours to show, from 6 to 168. |
| `refresh_interval` | `15` | Minutes between updates, from 5 to 1440. |
| `font_size` | `12` | Text size in pixels, from 8 to 32. The graphs grow with the text, and labels thin out to fit. |
| `show_header` | `true` | Show the header. Turn off to hide both the title and the issue time. |
| `show_title` | `true` | Show the title in the header. |
| `show_issued` | `true` | Show when NWS issued the forecast in the header. |
| `hide_empty` | `true` | Hide precipitation types that are not in the forecast. |
| `show` | All on | Data types to turn on or off. |

```yaml
type: custom:nws-forecast-plotter-card
entity: zone.home
hours: 72
refresh_interval: 30
show:
  dewpoint: false
  humidity: false
```

The names for `show` are `temperature`, `dewpoint`, `wind_chill`, `heat_index`, `wind`, `gusts`,
`sky_cover`, `precipitation`, `humidity`, `rain`, `thunder`, `snow`, `freezing_rain` and `sleet`.

If the entity moves more than about 1 km, the card updates without waiting for the next refresh, at
most once a minute.

## Reading the card

- Shaded areas are night at the forecast location. Times are local to that location.
- Precipitation bars show likelihood: slight chance (SChc), chance (Chc), likely (Lkly), and
  occasional or certain (Ocnl).
- Boxes under the bars are inches per six-hour NWS forecast period. The number beside the name is the
  total for the hours shown.
- NWS publishes one liquid amount for all precipitation. It is counted as rain only in hours with rain
  in the forecast, so in mixed rain and snow it includes the melted snow.
- Wind chill, heat index and gusts appear only when NWS forecasts them.

## Colors

Colors come from your theme. To change one, set its variable in the theme:

```yaml
my_theme:
  nws-forecast-temperature-color: "#d32f2f"
  nws-forecast-rain-color: "var(--teal-color)"
```

The variables are `nws-forecast-<name>-color`, using the `show` names with dashes, such as
`nws-forecast-wind-chill-color`.

## Data and privacy

Home Assistant fetches the forecast from `forecast.weather.gov`, and snow and ice amounts from
`api.weather.gov`. The card's coordinates are sent to both, including those of a person or tracker if
you use one as the location. Cards showing the same place share one download. If NWS is unavailable,
the card keeps showing the last forecast for up to 12 hours and says so.

This project is not affiliated with NOAA or the National Weather Service.

## Development

The card is plain JavaScript with no build step. To run the Python tests on Linux, macOS or WSL:

```sh
pip install -r requirements_test.txt
pytest
```
