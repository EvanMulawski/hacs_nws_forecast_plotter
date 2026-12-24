/**
 * NWS Forecast Plotter card for Home Assistant.
 * Plain JavaScript with no build step: this file is what the browser runs.
 */

const CARD_TYPE = "nws-forecast-plotter-card";
const EDITOR_TYPE = "nws-forecast-plotter-card-editor";
const WS_TYPE = "nws_forecast_plotter/forecast";

const HOUR = 3600000;
const MINUTE = 60000;
const RETRY_DELAY = MINUTE;
const MOVE_THRESHOLD = 0.01; // Degrees, roughly 1 km. NWS grid cells are 2.5 km.
const LEVELS = ["", "SChc", "Chc", "Lkly", "Ocnl"];
const LEVEL_NAMES = ["", "slight chance", "chance", "likely", "occasional"];
const KNOTS_PER_MPH = 0.868976;

// Dash patterns identify series without relying on color alone.
const SERIES = {
  temperature: { label: "Temperature", color: "temperature", dash: "" },
  dewpoint: { label: "Dewpoint", color: "dewpoint", dash: "7 3" },
  wind_chill: { label: "Wind chill", color: "wind-chill", dash: "2 3" },
  heat_index: { label: "Heat index", color: "heat-index", dash: "9 3 2 3" },
  wind: { label: "Surface wind", color: "wind", dash: "" },
  gusts: { label: "Gusts", color: "gusts", dash: "7 3" },
  sky_cover: { label: "Sky cover", color: "sky-cover", dash: "" },
  precipitation: { label: "Precipitation potential", color: "precipitation", dash: "7 3" },
  humidity: { label: "Relative humidity", color: "humidity", dash: "2 3" },
  rain: { label: "Rain", color: "rain" },
  thunder: { label: "Thunder", color: "thunder" },
  snow: { label: "Snow", color: "snow" },
  freezing_rain: { label: "Freezing rain", color: "freezing-rain" },
  sleet: { label: "Sleet", color: "sleet" },
};

const LINE_PANELS = [
  { unit: "°F", suffix: "°", keys: ["temperature", "dewpoint", "wind_chill", "heat_index"] },
  { unit: "mph", suffix: "", keys: ["wind", "gusts"], floor: 0, minSpan: 20 },
  { unit: "%", suffix: "%", keys: ["sky_cover", "precipitation", "humidity"], domain: [0, 100] },
];
const BAR_PANELS = [
  { key: "rain", digits: 2 },
  { key: "thunder" },
  { key: "snow", digits: 1 },
  { key: "freezing_rain", digits: 2, amountLabel: "ice" },
  { key: "sleet" },
];

// The layout is designed around this size, and scales with the font_size option.
const BASE_FONT_SIZE = 12;

const DEFAULTS = {
  hours: 48,
  refresh_interval: 15,
  hide_empty: true,
  show_header: true,
  show_title: true,
  show_issued: true,
  font_size: BASE_FONT_SIZE,
  show: Object.fromEntries(Object.keys(SERIES).map((key) => [key, true])),
};
const LIMITS = { hours: [6, 168], refresh_interval: [5, 1440], font_size: [8, 32] };

const withDefaults = (config) => ({
  ...DEFAULTS,
  ...config,
  show: { ...DEFAULTS.show, ...(config.show || {}) },
});

const escapeHtml = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]
  );

const isNumber = (value) =>
  value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));

const px = (value) => Math.round(value * 10) / 10;

/** Split an ISO time into its instant and the wall clock at the forecast location. */
function parseTime(iso) {
  const wall = new Date(`${iso.slice(0, 19)}Z`);
  return { epoch: Date.parse(iso), wall, hour: wall.getUTCHours() };
}

/** Whether the sun is below the horizon (accurate to a few minutes). */
function isNight(epoch, latitude, longitude) {
  const rad = Math.PI / 180;
  const days = epoch / 86400000 - 10957.5;
  const anomaly = rad * (357.529 + 0.98560028 * days);
  const ecliptic =
    rad *
    (280.459 + 0.98564736 * days + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly));
  const tilt = rad * 23.439;
  const declination = Math.asin(Math.sin(tilt) * Math.sin(ecliptic));
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(ecliptic), Math.cos(ecliptic));
  const sidereal = rad * (280.46061837 + 360.98564736629 * days + longitude);
  const elevation = Math.asin(
    Math.sin(rad * latitude) * Math.sin(declination) +
      Math.cos(rad * latitude) * Math.cos(declination) * Math.cos(sidereal - ascension)
  );
  return elevation < rad * -0.833;
}

function niceScale(min, max, target) {
  const rough = Math.max(max - min, 1) / target;
  const step = [1, 2, 5, 10, 20, 25, 50, 100].find((value) => value >= rough) || 100;
  const low = Math.floor(min / step) * step;
  const high = Math.max(Math.ceil(max / step) * step, low + step);
  const ticks = [];
  for (let value = low; value <= high; value += step) ticks.push(value);
  return { low, high, ticks };
}

/** Coordinates for a config, or an error explaining why there are none. */
function resolveLocation(hass, config) {
  const fromAttributes = (state) =>
    state && isNumber(state.attributes.latitude) && isNumber(state.attributes.longitude)
      ? {
          latitude: Number(state.attributes.latitude),
          longitude: Number(state.attributes.longitude),
        }
      : undefined;

  if (config.entity) {
    const state = hass.states[config.entity];
    if (!state) return { error: `Entity not found: ${config.entity}` };
    const direct = fromAttributes(state);
    if (direct) return direct;
    // Trackers without GPS still report the zone they are in.
    const zone =
      state.state === "home"
        ? hass.states["zone.home"]
        : Object.values(hass.states).find(
            (item) =>
              item.entity_id.startsWith("zone.") &&
              item.attributes.friendly_name === state.state
          );
    return (
      fromAttributes(zone) || {
        error: `${state.attributes.friendly_name || config.entity} has no location right now`,
      }
    );
  }
  if (isNumber(config.latitude) && isNumber(config.longitude)) {
    return { latitude: Number(config.latitude), longitude: Number(config.longitude) };
  }
  return { latitude: hass.config.latitude, longitude: hass.config.longitude };
}

const STYLES = `
  :host {
    display: block;
    --nfp-text: var(--primary-text-color, #212121);
    --nfp-muted: var(--secondary-text-color, #727272);
    --nfp-surface: var(--ha-card-background, var(--card-background-color, #fff));
    --nfp-grid: color-mix(in srgb, var(--nfp-text) 12%, transparent);
    --nfp-axis: color-mix(in srgb, var(--nfp-text) 35%, transparent);
    --nfp-night: color-mix(in srgb, var(--nfp-text) 7%, transparent);
    --nfp-temperature: var(--nws-forecast-temperature-color, var(--red-color, #f44336));
    --nfp-dewpoint: var(--nws-forecast-dewpoint-color, var(--green-color, #4caf50));
    --nfp-wind-chill: var(--nws-forecast-wind-chill-color, var(--blue-color, #2196f3));
    --nfp-heat-index: var(--nws-forecast-heat-index-color, var(--orange-color, #ff9800));
    --nfp-wind: var(--nws-forecast-wind-color, var(--purple-color, #926bc7));
    --nfp-gusts: var(--nws-forecast-gusts-color,
      color-mix(in srgb, var(--indigo-color, #3f51b5) 70%, var(--nfp-text)));
    --nfp-sky-cover: var(--nws-forecast-sky-cover-color, var(--blue-color, #2196f3));
    --nfp-precipitation: var(--nws-forecast-precipitation-color,
      color-mix(in srgb, var(--brown-color, #795548) 75%, var(--nfp-text)));
    --nfp-humidity: var(--nws-forecast-humidity-color, var(--green-color, #4caf50));
    --nfp-rain: var(--nws-forecast-rain-color, var(--green-color, #4caf50));
    --nfp-thunder: var(--nws-forecast-thunder-color, var(--red-color, #f44336));
    --nfp-snow: var(--nws-forecast-snow-color, var(--light-blue-color, #03a9f4));
    --nfp-freezing-rain: var(--nws-forecast-freezing-rain-color, var(--purple-color, #926bc7));
    --nfp-sleet: var(--nws-forecast-sleet-color, var(--deep-orange-color, #ff6f22));
  }
  ha-card { overflow: hidden; }
  .content { padding: 16px; font-size: calc(${BASE_FONT_SIZE}px * var(--nfp-scale, 1)); color: var(--nfp-text); }
  .header {
    display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between;
    gap: 4px 16px; margin-bottom: 1em;
  }
  .title {
    font-family: var(--ha-card-header-font-family, inherit);
    font-size: calc(var(--ha-font-size-l, 16px) * var(--nfp-scale, 1)); font-weight: var(--ha-font-weight-medium, 500);
  }
  .meta { color: var(--nfp-muted); }
  .panel + .panel { margin-top: 1em; }
  .legend {
    display: flex; flex-wrap: wrap; gap: 2px 1.2em; align-items: center;
    line-height: 1.5; margin-bottom: 2px;
  }
  .legend span { display: inline-flex; align-items: center; gap: 0.5em; }
  .legend .total, .legend .unit { color: var(--nfp-muted); }
  .legend .unit { margin-left: auto; }
  .legend svg { flex: none; }
  .plot { display: block; width: 100%; overflow: visible; }
  .plot text {
    font-family: inherit; font-size: 11px; fill: var(--nfp-muted);
    font-variant-numeric: tabular-nums;
  }
  .plot .day { fill: var(--nfp-text); font-weight: 600; }
  .plot .value {
    paint-order: stroke; stroke: var(--nfp-surface); stroke-width: 3px; stroke-linejoin: round;
  }
  .plot .amount { fill: var(--nfp-text); font-size: 10px; }
  .grid { stroke: var(--nfp-grid); stroke-width: 1; shape-rendering: crispEdges; }
  .axis { stroke: var(--nfp-axis); stroke-width: 1; shape-rendering: crispEdges; }
  .night { fill: var(--nfp-night); }
  .grid, .axis, .line { vector-effect: non-scaling-stroke; }
  .line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: butt; }
  .barb { stroke: var(--nfp-text); stroke-width: 1.2; fill: none; }
  .barb .flag { fill: var(--nfp-text); }
  .message { padding: 24px 0; text-align: center; color: var(--nfp-muted); }
  .warning { margin-top: 1em; color: var(--nfp-muted); }
  .error { color: var(--error-color, #db4437); }
`;

class NwsForecastPlotterCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `<style>${STYLES}</style><ha-card><div class="content"></div></ha-card>`;
    this._content = this.shadowRoot.querySelector(".content");
    this._width = 0;
    this._request = 0;
    this._resizeObserver = new ResizeObserver(([entry]) => {
      const width = Math.floor(entry.contentRect.width);
      if (width !== this._width) {
        this._width = width;
        cancelAnimationFrame(this._frame);
        this._frame = requestAnimationFrame(() => this._render());
      }
    });
  }

  static getConfigElement() {
    return document.createElement(EDITOR_TYPE);
  }

  static getStubConfig() {
    return {};
  }

  setConfig(config) {
    if (config.entity !== undefined && config.entity !== null && typeof config.entity !== "string") {
      throw new Error("entity must be an entity ID");
    }
    if (config.show !== undefined && (config.show === null || typeof config.show !== "object" || Array.isArray(config.show))) {
      throw new Error("show must be a mapping of data types to true or false");
    }
    const unknown = Object.keys(config.show || {}).filter((key) => !(key in SERIES));
    if (unknown.length) throw new Error(`Unknown data type in show: ${unknown.join(", ")}`);
    if (!config.entity && isNumber(config.latitude) !== isNumber(config.longitude)) {
      throw new Error("Set both latitude and longitude, or neither");
    }
    const merged = withDefaults(config);
    for (const [key, [min, max]] of Object.entries(LIMITS)) {
      const value = Number(merged[key]);
      if (!isNumber(merged[key]) || value < min || value > max) {
        throw new Error(`${key} must be between ${min} and ${max}`);
      }
      merged[key] = value;
    }
    const previous = this._config;
    this._config = merged;
    if (!this._hass) return;

    this._checkLocation(true);
    if (previous && previous.refresh_interval !== merged.refresh_interval && this._forecast) {
      this._scheduleRefresh();
    }
    this._render();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (!this._config) return;
    this._checkLocation(first);
    const locale = JSON.stringify([hass.locale, hass.language]);
    if (locale !== this._locale) {
      this._locale = locale;
      this._render();
    }
  }

  get hass() {
    return this._hass;
  }

  connectedCallback() {
    this._resizeObserver.observe(this._content);
    if (this._hass && this._config) this._scheduleRefresh();
  }

  disconnectedCallback() {
    this._resizeObserver.disconnect();
    cancelAnimationFrame(this._frame);
    clearTimeout(this._timer);
    this._timer = undefined;
    // Drop any reply still on its way, so it cannot restart the timer.
    this._request += 1;
  }

  getCardSize() {
    return 14;
  }

  getGridOptions() {
    return { columns: "full", min_columns: 6 };
  }

  /** Request a forecast when the location appears, changes or moves far enough. */
  _checkLocation(immediate) {
    const location = resolveLocation(this._hass, this._config);
    if (location.error) {
      if (this._locationError !== location.error) {
        this._locationError = location.error;
        this._requested = undefined;
        this._forecast = undefined;
        this._error = undefined;
        this._request += 1;
        clearTimeout(this._timer);
        this._render();
      }
      return;
    }
    this._locationError = undefined;

    const last = this._requested;
    // Edits always count; GPS jitter does not.
    const threshold = immediate ? 0 : MOVE_THRESHOLD;
    const moved =
      !last ||
      Math.abs(last.latitude - location.latitude) > threshold ||
      Math.abs(last.longitude - location.longitude) > threshold;
    if (!moved) return;

    this._requested = location;
    if (!last) {
      this._schedule(0);
    } else if (immediate) {
      // Being edited: wait for typing to finish.
      this._schedule(800);
    } else {
      // A moving tracker: at most one request a minute.
      this._schedule(Math.max(0, (this._requestedAt || 0) + MINUTE - Date.now()));
    }
  }

  _schedule(delay) {
    clearTimeout(this._timer);
    if (this.isConnected) this._timer = setTimeout(() => this._load(), delay);
  }

  _scheduleRefresh() {
    const interval = this._config.refresh_interval * MINUTE;
    const current = this._forecast && this._forecastFor === this._requested;
    const due = current ? this._loadedAt + interval : 0;
    this._schedule(Math.max(0, due - Date.now()));
  }

  async _load() {
    const location = resolveLocation(this._hass, this._config);
    if (location.error) return;
    this._requested = location;
    this._requestedAt = Date.now();
    const request = ++this._request;
    try {
      const forecast = await this._hass.callWS({
        type: WS_TYPE,
        latitude: location.latitude,
        longitude: location.longitude,
        refresh_interval: this._config.refresh_interval,
      });
      if (request !== this._request) return;
      this._forecast = { ...forecast, times: forecast.times.map(parseTime) };
      this._forecastFor = location;
      this._loadedAt = Date.now();
      this._error = undefined;
      if (forecast.error) this._schedule(RETRY_DELAY + 5000);
      else this._scheduleRefresh();
    } catch (err) {
      if (request !== this._request) return;
      this._error =
        err && err.code === "unknown_command"
          ? "Add the NWS Forecast Plotter integration under Settings > Devices & services"
          : (err && err.message) || "The forecast could not be loaded";
      // Never show one place's forecast as if it were another's.
      const shown = this._forecastFor;
      if (
        shown &&
        (Math.abs(shown.latitude - location.latitude) > MOVE_THRESHOLD ||
          Math.abs(shown.longitude - location.longitude) > MOVE_THRESHOLD)
      ) {
        this._forecast = undefined;
      }
      this._schedule(RETRY_DELAY + 5000);
    }
    this._render();
  }

  /** Plots are laid out at the base font size, then scaled up or down as a whole. */
  get _scale() {
    return this._config.font_size / BASE_FONT_SIZE;
  }

  get _plotWidth() {
    return this._width / this._scale;
  }

  get _language() {
    return (this._hass.locale && this._hass.locale.language) || this._hass.language || "en";
  }

  _timeFormat(options) {
    const format = this._hass.locale && this._hass.locale.time_format;
    const hour12 = format === "12" ? true : format === "24" ? false : undefined;
    const language = format === "system" ? undefined : this._language;
    return new Intl.DateTimeFormat(language, {
      ...options,
      ...(options.hour && hour12 !== undefined
        ? hour12
          ? { hour12: true }
          : { hourCycle: "h23" }
        : {}),
    });
  }

  _render() {
    if (!this._hass || !this._config || !this._width) return;
    this._content.style.setProperty("--nfp-scale", this._scale);
    if (this._locationError || (!this._forecast && this._error)) {
      this._content.innerHTML = `${this._header()}<div class="message error" role="alert">${escapeHtml(
        this._locationError || this._error
      )}</div>`;
      return;
    }
    if (!this._forecast) {
      this._content.innerHTML = `${this._header()}<div class="message">Loading forecast…</div>`;
      return;
    }

    const view = this._view();
    const panels = view
      ? [
          ...LINE_PANELS.map((panel) => this._linePanel(view, panel)),
          ...BAR_PANELS.map((panel) => this._barPanel(view, panel)),
        ].join("")
      : "";
    const empty = view
      ? "Nothing to show for the selected data types"
      : "The last forecast received has expired";
    this._content.innerHTML = `${this._header()}${
      panels || `<div class="message">${empty}</div>`
    }${this._warning(view)}`;
  }

  _header() {
    const { show_header: header, show_title: showTitle, show_issued: showIssued } = this._config;
    if (!header) return "";
    const forecast = this._forecast;
    let title = "";
    if (showTitle) {
      const text = this._config.title || (forecast && forecast.location) || "NWS forecast";
      title = `<div class="title">${escapeHtml(text)}</div>`;
    }
    let meta = "";
    if (showIssued && forecast && forecast.issued) {
      const issued = this._timeFormat({
        weekday: "short",
        hour: "numeric",
        minute: "2-digit",
        timeZone: "UTC",
      }).format(parseTime(forecast.issued).wall);
      meta = `<div class="meta">NWS forecast issued ${escapeHtml(issued)}</div>`;
    }
    return title || meta ? `<div class="header">${title}${meta}</div>` : "";
  }

  _warning(view) {
    const { fetched, error, amounts_available: available, weather } = this._forecast;
    const messages = [];
    if (error || this._error) {
      const time = this._timeFormat({ weekday: "short", hour: "numeric", minute: "2-digit" });
      messages.push(
        `Showing the forecast from ${time.format(new Date(fetched))}: ${error || this._error}`
      );
    }
    const wintry = ["snow", "freezing_rain"].some(
      (key) =>
        view && this._config.show[key] && weather[key].slice(view.start, view.end).some(Boolean)
    );
    if (wintry && !available) messages.push("Snow and ice amounts are unavailable");
    return messages.length
      ? `<div class="warning">${messages.map(escapeHtml).join("<br>")}</div>`
      : "";
  }

  /** Everything the panels share: visible hours, x scale and time ticks. */
  _view() {
    const { times, latitude, longitude } = this._forecast;
    const now = Date.now();
    const start = times.findIndex((time) => time.epoch + HOUR > now);
    if (start < 0) return undefined;
    const end = Math.min(times.length, start + this._config.hours);
    const hours = times.slice(start, end);

    const narrow = this._plotWidth < 600;
    const left = narrow ? 34 : 42;
    const right = this._plotWidth - (narrow ? 4 : 10);
    const first = hours[0].epoch;
    const span = hours[hours.length - 1].epoch + HOUR - first;
    const x = (epoch) => left + ((epoch - first) / span) * (right - left);
    const hourWidth = ((right - left) * HOUR) / span;
    const step = (minimum) =>
      [1, 2, 3, 6, 12, 24].find((hoursApart) => hoursApart * hourWidth >= minimum) || 24;

    // Merge ten-minute samples into night bands.
    const nights = [];
    let nightStart;
    for (let epoch = first; epoch <= first + span; epoch += 10 * MINUTE) {
      const night = epoch < first + span && isNight(epoch, latitude, longitude);
      if (night && nightStart === undefined) nightStart = epoch;
      if (!night && nightStart !== undefined) {
        nights.push([nightStart, epoch]);
        nightStart = undefined;
      }
    }

    return {
      start, end, hours, left, right, x, hourWidth, nights, narrow,
      tickStep: step(narrow ? 36 : 44),
      gridStep: step(9),
      valueStep: step(34),
    };
  }

  /** Night shading, vertical grid lines and hour labels for one panel. */
  _frameSvg(view, top, bottom, labelY) {
    const hourFormat = this._timeFormat({ hour: "numeric", timeZone: "UTC" });
    const dayFormat = new Intl.DateTimeFormat(this._language, {
      weekday: "short",
      ...(view.narrow ? {} : { day: "numeric" }),
      timeZone: "UTC",
    });
    let svg = view.nights
      .map(
        ([from, to]) =>
          `<rect class="night" x="${px(view.x(from))}" y="${top}" width="${px(
            view.x(to) - view.x(from)
          )}" height="${bottom - top}"/>`
      )
      .join("");
    for (const { epoch, wall, hour } of view.hours) {
      const x = px(view.x(epoch));
      if (hour % view.gridStep === 0) {
        svg += `<line class="${hour === 0 ? "axis" : "grid"}" x1="${x}" x2="${x}" y1="${top}" y2="${bottom}"/>`;
      }
      if (hour % view.tickStep === 0 && x < view.right - 12) {
        svg +=
          hour === 0
            ? `<text class="day" x="${x}" y="${labelY}" text-anchor="middle">${escapeHtml(dayFormat.format(wall))}</text>`
            : `<text x="${x}" y="${labelY}" text-anchor="middle">${escapeHtml(hourFormat.format(wall))}</text>`;
      }
    }
    return svg;
  }

  _svg(height, label, body) {
    return `<svg class="plot" role="img" aria-label="${escapeHtml(label)}" height="${px(height * this._scale)}" viewBox="0 0 ${
      this._plotWidth
    } ${height}">${body}</svg>`;
  }

  _linePanel(view, panel) {
    const lines = panel.keys
      .filter((key) => this._config.show[key])
      .map((key) => ({
        key,
        ...SERIES[key],
        values: this._forecast.series[key].slice(view.start, view.end),
      }))
      .filter((line) => line.values.some((value) => value !== null));
    if (!lines.length) return "";

    const all = lines.flatMap((line) => line.values.filter((value) => value !== null));
    const minimum = panel.floor ?? Math.min(...all);
    const scale = panel.domain
      ? { low: 0, high: 100, ticks: [0, 25, 50, 75, 100] }
      : niceScale(minimum, Math.max(...all, minimum + (panel.minSpan || 10)), 5);

    const barbs = lines.some((line) => line.key === "wind");
    const top = 16;
    const bottom = top + (view.narrow ? 110 : 130);
    const labelY = bottom + (barbs ? 46 : 15);
    const y = (value) =>
      bottom - ((value - scale.low) / (scale.high - scale.low)) * (bottom - top);

    let svg = this._frameSvg(view, top, bottom, labelY);
    for (const tick of scale.ticks) {
      const tickY = px(y(tick));
      svg += `<line class="${tick === scale.low ? "axis" : "grid"}" x1="${view.left}" x2="${view.right}" y1="${tickY}" y2="${tickY}"/>`;
      svg += `<text x="${view.left - 6}" y="${tickY + 4}" text-anchor="end">${tick}${panel.suffix}</text>`;
    }

    // Later series are drawn first, so the main one ends up on top.
    for (const line of [...lines].reverse()) {
      let path = "";
      let drawing = false;
      line.values.forEach((value, index) => {
        if (value === null) {
          drawing = false;
          return;
        }
        const point = `${px(view.x(view.hours[index].epoch))} ${px(y(value))}`;
        const isolated = !drawing && (line.values[index + 1] ?? null) === null;
        path += `${drawing ? "L" : "M"}${point}${isolated ? "h3" : ""}`;
        drawing = true;
      });
      svg += `<path class="line" d="${path}" style="stroke:var(--nfp-${line.color})" stroke-dasharray="${line.dash}"/>`;
    }

    svg += this._valueLabels(view, lines, y, top, bottom, panel.suffix);
    if (barbs) svg += this._windBarbs(view, bottom + 18);

    const legend = lines
      .map(
        (line) =>
          `<span><svg width="${px(20 * this._scale)}" height="${px(8 * this._scale)}" viewBox="0 0 20 8" aria-hidden="true"><line x1="0" x2="20" y1="4" y2="4" stroke-width="2" stroke-dasharray="${line.dash}" style="stroke:var(--nfp-${line.color})"/></svg>${line.label}</span>`
      )
      .join("");
    const summary = lines
      .map((line) => {
        const values = line.values.filter((value) => value !== null);
        return `${line.label} ${Math.min(...values)} to ${Math.max(...values)} ${panel.unit}`;
      })
      .join(", ");
    return `<div class="panel"><div class="legend">${legend}<span class="unit">${
      panel.unit
    }</span></div>${this._svg(labelY + 5, summary, svg)}</div>`;
  }

  /** Label values at regular hours, skipping any that would overlap another. */
  _valueLabels(view, lines, y, top, bottom, suffix) {
    const placed = [];
    let svg = "";
    for (const line of lines) {
      view.hours.forEach(({ epoch, hour }, index) => {
        const value = line.values[index];
        if (value === null || hour % view.valueStep !== 0) return;
        const text = `${Math.round(value)}${suffix}`;
        const half = text.length * 3.2 + 2;
        const x = Math.max(view.left + half, Math.min(view.right - half, view.x(epoch)));
        const baseline = [y(value) - 6, y(value) + 15].find(
          (candidate) =>
            candidate - 10 >= top - 16 &&
            candidate <= bottom - 1 &&
            !placed.some(
              (other) =>
                Math.abs(other.x - x) < other.half + half && Math.abs(other.y - candidate) < 12
            )
        );
        if (baseline === undefined) return;
        placed.push({ x, y: baseline, half });
        svg += `<text class="value" x="${px(x)}" y="${px(baseline)}" text-anchor="middle" style="fill:color-mix(in srgb, var(--nfp-${line.color}) 55%, var(--nfp-text))">${text}</text>`;
      });
    }
    return svg;
  }

  /** Standard wind barbs: the staff points to where the wind comes from. */
  _windBarbs(view, centerY) {
    const { wind, wind_direction: direction } = this._forecast.series;
    const every = [1, 2, 3, 6, 12].find((step) => step * view.hourWidth >= 24) || 12;
    let svg = "";
    view.hours.forEach(({ epoch, hour }, index) => {
      const speed = wind[view.start + index];
      const from = direction[view.start + index];
      const x = view.x(epoch);
      if (speed === null || hour % every !== 0 || x < view.left + 8 || x > view.right - 8) return;
      let knots = Math.round((speed * KNOTS_PER_MPH) / 5) * 5;
      if (knots === 0 || from === null) {
        svg += `<circle class="barb" cx="${px(x)}" cy="${centerY}" r="3"/>`;
        return;
      }
      let marks = "";
      let position = -11;
      if (knots === 5) position += 3; // A lone half barb sits in from the end.
      for (; knots >= 50; knots -= 50) {
        marks += `<path class="flag" d="M0 ${position}L7 ${position + 2}L0 ${position + 4}Z"/>`;
        position += 5;
      }
      for (; knots >= 10; knots -= 10) {
        marks += `<path d="M0 ${position}L7 ${position - 3}"/>`;
        position += 3;
      }
      if (knots >= 5) marks += `<path d="M0 ${position}L4 ${position - 1.7}"/>`;
      svg += `<g class="barb" transform="translate(${px(x)} ${centerY}) rotate(${from})"><path d="M0 11V-11"/>${marks}</g>`;
    });
    return svg;
  }

  _barPanel(view, { key, digits, amountLabel }) {
    if (!this._config.show[key]) return "";
    const levels = this._forecast.weather[key].slice(view.start, view.end);
    const amounts = digits
      ? this._forecast.amounts[key].slice(view.start, view.end)
      : levels.map(() => null);
    const total = amounts.reduce((sum, amount) => sum + (amount || 0), 0);
    const smallest = 10 ** -(digits || 0);
    const measurable = Boolean(digits) && total >= smallest / 2;
    const present = levels.some(Boolean) || measurable;
    if (!present && this._config.hide_empty) return "";

    const { label, color } = SERIES[key];
    const top = 8;
    const bottom = top + 56;
    const boxes = measurable ? this._amountBoxes(view, amounts, smallest, digits, bottom + 3) : "";
    const labelY = bottom + (boxes ? 33 : 15);

    let svg = this._frameSvg(view, top, bottom, labelY);
    for (let level = 0; level <= 4; level += 1) {
      const y = bottom - level * 14;
      svg += `<line class="${level ? "grid" : "axis"}" x1="${view.left}" x2="${view.right}" y1="${y}" y2="${y}"/>`;
      if (level) {
        svg += `<text x="${view.left - 6}" y="${y + 4}" text-anchor="end">${LEVELS[level]}</text>`;
      }
    }
    const gap = view.hourWidth > 8 ? 2 : 1;
    levels.forEach((level, index) => {
      if (!level) return;
      const x = view.x(view.hours[index].epoch) + gap / 2;
      const width = Math.max(1, view.hourWidth - gap);
      const height = level * 14;
      const radius = Math.min(4, width / 3);
      svg += `<path style="fill:var(--nfp-${color})" d="M${px(x)} ${bottom}v${px(radius - height)}q0 ${px(-radius)} ${px(radius)} ${px(-radius)}h${px(width - 2 * radius)}q${px(radius)} 0 ${px(radius)} ${px(radius)}V${bottom}Z"/>`;
    });
    svg += boxes;

    const amountText = measurable
      ? `${total.toFixed(digits)} in ${amountLabel ? `${amountLabel} ` : ""}total`
      : "";
    const summary = present
      ? `${label}: up to ${LEVEL_NAMES[Math.max(...levels)] || "trace"}${amountText ? `, ${amountText}` : ""}`
      : `${label}: none expected`;
    return `<div class="panel"><div class="legend"><span><svg width="${px(10 * this._scale)}" height="${px(10 * this._scale)}" viewBox="0 0 10 10" aria-hidden="true"><rect width="10" height="10" rx="2" style="fill:var(--nfp-${color})"/></svg>${label}</span>${
      amountText ? `<span class="total">${amountText}</span>` : ""
    }</div>${this._svg(labelY + 5, summary, svg)}</div>`;
  }

  /** Totals per six-hour forecast period (00, 06, 12 and 18 UTC), as NWS issues them. */
  _amountBoxes(view, amounts, smallest, digits, y) {
    const periods = new Map();
    amounts.forEach((amount, index) => {
      if (!amount) return;
      const { epoch } = view.hours[index];
      const id = Math.floor(epoch / (6 * HOUR));
      const period = periods.get(id) || { from: epoch, total: 0 };
      period.to = epoch + HOUR;
      period.total += amount;
      periods.set(id, period);
    });
    let svg = "";
    for (const { from, to, total } of periods.values()) {
      const text = total < smallest / 2 ? `<${smallest}` : total.toFixed(digits);
      const x = view.x(from) + 1;
      const width = view.x(to) - view.x(from) - 2;
      svg += `<rect x="${px(x)}" y="${y}" width="${px(Math.max(width, 1))}" height="14" rx="3" class="night"/>`;
      if (width >= text.length * 5.8) {
        svg += `<text class="amount" x="${px(x + width / 2)}" y="${y + 10.5}" text-anchor="middle">${escapeHtml(text)}</text>`;
      }
    }
    return svg;
  }
}

const EDITOR_LABELS = {
  title: "Title",
  entity: "Location entity",
  latitude: "Latitude",
  longitude: "Longitude",
  hours: "Hours to show",
  refresh_interval: "Refresh interval",
  font_size: "Font size",
  hide_empty: "Hide precipitation types that are not in the forecast",
  show_header: "Show header",
  show_title: "Show title",
  show_issued: "Show issue time",
};
const EDITOR_HELPERS = {
  title: "Defaults to the place name from NWS",
  entity:
    "A zone, person, device tracker or any entity with a latitude and longitude. Overrides the coordinates below.",
  font_size: "The graphs grow with the text",
  show_header: "Turn off to hide both the title and the issue time",
  latitude: "Leave the location fields empty to use your Home Assistant location",
};
const EDITOR_SCHEMA = [
  { name: "title", selector: { text: {} } },
  { name: "entity", selector: { entity: {} } },
  {
    type: "grid",
    name: "",
    schema: [
      { name: "latitude", selector: { number: { min: -90, max: 90, step: "any", mode: "box" } } },
      { name: "longitude", selector: { number: { min: -180, max: 180, step: "any", mode: "box" } } },
      {
        name: "hours",
        selector: {
          number: { min: LIMITS.hours[0], max: LIMITS.hours[1], mode: "box", unit_of_measurement: "h" },
        },
      },
      {
        name: "refresh_interval",
        selector: {
          number: {
            min: LIMITS.refresh_interval[0],
            max: LIMITS.refresh_interval[1],
            mode: "box",
            unit_of_measurement: "min",
          },
        },
      },
    ],
  },
  {
    name: "font_size",
    selector: {
      number: {
        min: LIMITS.font_size[0],
        max: LIMITS.font_size[1],
        step: 1,
        mode: "slider",
        unit_of_measurement: "px",
      },
    },
  },
  { name: "hide_empty", selector: { boolean: {} } },
  { name: "show_header", selector: { boolean: {} } },
  {
    type: "grid",
    name: "",
    schema: [
      { name: "show_title", selector: { boolean: {} } },
      { name: "show_issued", selector: { boolean: {} } },
    ],
  },
  {
    type: "expandable",
    name: "show",
    title: "Data types",
    expanded: true,
    schema: [
      {
        type: "grid",
        name: "",
        schema: Object.keys(SERIES).map((name) => ({ name, selector: { boolean: {} } })),
      },
    ],
  },
];

/** Home Assistant loads its form element lazily; opening a built-in editor pulls it in. */
async function ensureForm() {
  if (customElements.get("ha-form") || !window.loadCardHelpers) return;
  const helpers = await window.loadCardHelpers();
  const card = await helpers.createCardElement({ type: "entities", entities: [] });
  if (card.constructor.getConfigElement) await card.constructor.getConfigElement();
}

class NwsForecastPlotterCardEditor extends HTMLElement {
  setConfig(config) {
    this._config = config;
    this._update();
  }

  set hass(hass) {
    this._hass = hass;
    this._update();
  }

  _update() {
    if (!this._hass || !this._config) return;
    if (!this._form) {
      ensureForm().catch((err) => console.warn("Could not preload the form", err));
      this._form = document.createElement("ha-form");
      this._form.schema = EDITOR_SCHEMA;
      this._form.computeLabel = ({ name }) =>
        EDITOR_LABELS[name] || (SERIES[name] && SERIES[name].label) || name;
      this._form.computeHelper = ({ name }) => EDITOR_HELPERS[name];
      this._form.addEventListener("value-changed", (event) => {
        event.stopPropagation();
        this._changed(event.detail.value);
      });
      this.appendChild(this._form);
    }
    this._form.hass = this._hass;
    this._form.data = withDefaults(this._config);
  }

  /** Save only what differs from the defaults, to keep the YAML short. */
  _changed(value) {
    const config = { ...value };
    for (const [key, fallback] of Object.entries(DEFAULTS)) {
      if (config[key] === fallback) delete config[key];
    }
    for (const key of ["title", "entity", "latitude", "longitude", "hours", "refresh_interval", "font_size"]) {
      if (config[key] === undefined || config[key] === null || config[key] === "") {
        delete config[key];
      }
    }
    config.show = Object.fromEntries(
      Object.entries(value.show || {}).filter(([, shown]) => !shown)
    );
    if (!Object.keys(config.show).length) delete config.show;
    this._config = config;
    this.dispatchEvent(
      new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true })
    );
  }
}

if (!customElements.get(CARD_TYPE)) {
  customElements.define(CARD_TYPE, NwsForecastPlotterCard);
  customElements.define(EDITOR_TYPE, NwsForecastPlotterCardEditor);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: CARD_TYPE,
    name: "NWS Forecast Plotter",
    description: "Hourly National Weather Service forecast graphs",
    preview: true,
    documentationURL: "https://github.com/EvanMulawski/hacs_nws_forecast_plotter",
  });
}
