# AGENTS.md — A Readme.md for Coding Agents

This file captures project knowledge and guardrails so agents can make safe, high‑impact edits quickly. 

---

## Quick facts

- **Type**: Static single‑page web app (no build, opens via file:// or any static host).
- **Stack**: Vanilla HTML/CSS/JS with Plotly.js; global objects instead of ES modules.
- **Entry**: `index.html` loads scripts in order; no bundler.
- **Key globals**: `window.WeatherAPI`, `window.WeatherPlot`, `window.ComparePanel`, `window.OverviewPanel`, `window.VisRegistry`, `window.LocationPicker`, `window.LocationSearch`, `window.SwipeNavigation`, `window._savedXRange`, `window.applyActiveView`.
- **Primary DOM**: `#controls` (fixed top control bar), `#fade-button` (manual toggle), `#plot` (content area).
- **URL contracts**: Full app state encoded in query params (`lat`, `lon`, `name`, `model`, `panel`, `view`).

---

## Architecture overview

- `index.html`
  - Styles for mobile‑friendly controls and a fullscreen plot area.
  - Persistent, fixed `#fade-button` at top‑right to manually toggle `#controls` visibility.
  
- `manifest.json` + `icon.svg` / `icon-180.png` / `icon-512.png` → Installable app (PWA)
  - Makes the page installable via "Add to Home Screen" / Chrome's install prompt,
    the same manifest-only setup the `radtour` page uses. **No service worker** —
    Chrome dropped that requirement (Android 109+, desktop 110+), and there is no
    offline mode: Plotly loads from a CDN and forecasts need the network.
  - `scope` / `start_url` are `"."`, so the whole `/weather/` directory (including
    `radar.html`) stays inside the installed app.
  - Regenerate the PNGs from the SVG with:
    `rsvg-convert -w 180 -h 180 icon.svg -o icon-180.png` (and `-w 512 -h 512`).
    Keep artwork inside the 20-80 box of the 100x100 viewBox so the `maskable`
    icon is not clipped on Android.

- `js/storage.js` → Namespaced `localStorage` wrapper (`window.WeatherStorage`)
  - Must load **before** `api.js`. Every key this app writes is prefixed `weather:`
    (caches: `weather:cache:`), because `oduerr.github.io` is one origin for all
    GitHub Pages projects and unprefixed keys collide with them.
  - The prefix isolates key names, **not quota** — the ~5 MB budget is per origin.
    So `setCached()` also keeps the namespace under `BUDGET_CHARS` (1.5M chars),
    evicting oldest-first, and never throws: a full bucket costs the cache, not
    the render. Preferences written with `set()` are never evicted.
  - Migrates and removes the legacy unprefixed keys (`weatherDataCache`, `meta_*`)
    on load.

- `js/loadStatus.js` → Loading card (`window.LoadStatus`)
  - `fetchAndPlot()` calls `start()`/`done(id)`; `api.js` wraps each request in
    `track(label, promise, isOk)`, so the card lists every source with ⏳/✓/✗ and
    its time. Appears only after 400 ms, so cached renders do not flash.

- `js/api.js` → Data layer
  - Caching via `WeatherStorage` (1h). Live fetch with fixture fallback.
  - Konstanz observations (FogCast station, BrightSky, PegelOnline): the render
    waits at most `OBS_WAIT_MS` (2 s); slower sources keep loading (give up after
    30 s) and `fetchAndPlot()` redraws once when one brings data
    (`WeatherAPI.lateObservations()`). Results, failures included, stay in memory
    for 10 min, so switching views neither re-asks nor waits for a dead source.
    The FogCast station API is often down and never answers.
  - Forecast: Open‑Meteo (deterministic vs ensemble endpoints/variables).
  - Observations: Konstanz station + BrightSky (Konstanz only).
  
- `js/plot.js` → Visualization
  
- `js/visRegistry.js` → Panel router
  - Implements numbers‑only `actuals` panel (Observed Station, Observed BrightSky, Forecast Model). No Plotly in this view.

- `js/main.js` → Orchestration & URL state
  - Dropdown population (`#locationSelect`, `#modelSelect`, `#panelSelect`).
  - View buttons (`1d`, `2d`, `5d`, `all`) update both plot and URL (`view` param).
  - Manual controls toggle wired to `#fade-button` only.

- `js/locationPicker.js` → Map picker modal (Leaflet loaded on‑demand)
  - Adds options to location dropdown: separator, `SEARCH_LOCATION`, `CURRENT_LOCATION`, `MAP_PICKER`.
  
- `js/locationSearch.js` → Location search modal + geolocation
  - Uses Open‑Meteo Geocoding API. Keyboard navigation and selection.
  - Navigates via the canonical URL updater and triggers `fetchAndPlot`.

- `js/comparePanel.js` → Compare panel (multi-model overlay)
  - Fetches multiple models in parallel; state persists across re-renders.
  - Symbol size restyles dynamically via `Plotly.restyle` when view range changes.

- `js/hourlyPanel.js` → Hourly tiles panel
  - No Plotly (like `actuals`); pure DOM under `#plot`.
  - Vertical day groups, each a horizontal `scroll-snap` row of tiles.
  - Tiles default to every `STEP_H` (3) hours; tapping a tile toggles `expanded` (a module Set keyed by `date-blockIndex`) and re-renders in place, drilling that block into its individual hours. `lastRender` holds the last args for the in-place re-render; scroll positions are preserved.
  - Per tile: weather symbol, temp (blue→red colour scale), UV, wind (speed + direction arrow), precip prob + amount bar. Day/night tint via hourly `is_day` (fallback: sunrise/sunset). Sunrise/sunset marker tiles inserted by time.
  - Starts at the current Berlin hour; first tile marked "Now". Reuses `WeatherIcons` + plot.js wind-arrow convention. `is_day` is requested in `api.js` hourly vars.

- `js/fogPanel.js` + `js/fogModel.js` → Fog panel (`window.FogPanel`, `window.FogModel`)
  - Konstanz fog / high-fog outlook: calibrated chance of ≥ 1 h / ≥ 3 h sun, hours of sun and
    "brightness" (daily radiation as a share of a clear-sky day) for today + 2 days; a 7-day
    track record (forecast 24 h ahead vs. measured); a time-height section of model cloud cover.
  - Fetches its own data (ignores `data` and `model`): Open-Meteo forecast (4 models at the
    fixed point `FogModel.lat/lon`, `timezone=UTC`), Open-Meteo previous-runs (`_previous_day1`),
    BrightSky (measured `sunshine` / `solar`, DWD Konstanz), Open-Meteo previous-runs
    `pressure_msl` (ICON-EU) at Payerne and Strasbourg (`FogModel.pressureGradient`; one call gives
    the live forecast and `_previous_day1`), Open-Meteo `icon_seamless`
    pressure levels for the selected location. Cached 30 min via `WeatherStorage` (`fog:*` keys).
  - `fogModel.js` is **generated** by `fit_fog_model.py` (logistic + linear-quantile coefficients
    per lead, all ≥ 0; `prob['1dp']` is P(≥ 1 h) with the Payerne − Strasbourg pressure difference
    as last input, used whenever the panel has it, else `prob['1']`). With `sunMedianFollowsP1` the panel overrides the median of the hours of sun after the
    regression: 0 h when P(≥ 1 h) < 0.5, else at least 1 h; the 10/90 % values are kept on either side of it. Do not edit it by hand; rerun the script to refit. The clear-sky formula
    exists twice (`clear_sky_day` in the script, `clearSkyDay` in the panel) and must stay identical.
  - Cards and track record only render within `NEAR_KM` (15 km) of the station; the cloud
    section renders for any location.
  - Its Plotly chart lives in `#fog-chart`, **not** `#plot`, so view buttons / swipe / saved
    x-range do not apply to it. The panel removes the `js-plotly-plot` class from `#plot`.
  - `render()` is async and guarded by a render token, so a slow fetch cannot overwrite a
    panel the user has switched to in the meantime.

- `js/fogLayerPanel.js` → Fog layer panel (`window.FogLayerPanel`, panel id `fog_layer`)
  - The fog / high-fog layer on a time axis, built like the Temperature panel: **one Plotly
    chart on `#plot`** (sets `data-start-time` / `data-end-time`, calls `applyActiveView()` or
    the default view), so view buttons, swipe and arrow keys work on it.
  - Rows: cloud cover by height (heatmap + top / base of the lowest layer + "fog at ground"
    strip + readout at the now line) · sunshine per hour (model bars, measured dots near
    Konstanz) · temperature at the ground and at 850 hPa with inversion shading.
  - Fetches its own data (`icon_seamless`, selected location; ignores `data` and `model`).
    Reuses `FogPanel.getJson / buildSection / loadCalibrationData / computeCalibrated / isNear`,
    so `fogPanel.js` must load first. Day labels show the calibrated chance of sun near Konstanz.
  - Top and base come from pressure levels ~200 m apart: they are median-smoothed over 3 h
    and drawn as steps that break at jumps > 200 m. Do not join them with vertical strokes.
  - Legends are in-plot row captions (annotations), because compact mode drops axis titles.
  - `render()` is async with a render token and re-checks `#panelSelect` before drawing.

- `js/sunRunsPanel.js` → Sun by run panel (`window.SunRunsPanel`, panel id `sun_runs`, key `s`)
  - Yesterday / today / tomorrow (buttons, `?day=-1|0|1`; `syncUrl()` re-adds the parameter
    because `updateUrlWithAppState()` rebuilds the URL without it). The day's sunshine hour by
    hour (local time, daylight hours only), one row per run of
    ICON-CH1 / ICON-CH2 / ICON-D2 / ICON-EU, newest run on top; near Konstanz a measured row
    (BrightSky, DWD 02712) on top and each model's hit rate after its name. Pure DOM, no Plotly.
  - Runs come from the Open-Meteo **single-runs API** (`run=` UTC init time; `start_date` is not
    allowed there). Unpublished or half-published runs answer with an error or nulls, so
    `findRuns()` walks back from the current cycle in steps of the model's run interval until
    four runs cover every column; a run must start before the first column ends. For tomorrow,
    runs that reach only part of the day are shown too (hatched beyond their range, from
    `reachH`: CH1 33 h, CH2 120 h, D2 48 h, EU 120 h at 00/06/12/18 UTC and 30 h otherwise).
    A gap *inside* a run's range means it is still being published: skipped, not cached.
    Usable answers are cached for 6 h (a published run never changes).
  - BrightSky mixes MOSMIX forecasts for the same station into `/weather`: rows whose source has
    `observation_type: 'forecast'` are dropped, so future hours stay hatched.
  - Grid, range and hit rates are constants in `MODELS` (hit rates: 154 winter days since
    Nov 2025, from the historical-forecast archive; not refitted automatically).
  - Uses `FogPanel.isNear / sunGeometry`, so `fogPanel.js` must load first. `render()` is async
    with a render token and re-checks `#panelSelect` before drawing.

- `js/overviewPanel.js` → Calendar overview panel
  - Async render; fetches BrightSky past days for current week in parallel.
  - 7-column Mon–Sun grid; `min-width: 980px` container + `#plot overflow-x: auto`.

- `js/swipeNavigation.js` → Swipe/keyboard panning
  - Horizontal swipe left → later time (map-drag convention). Vertical swipe is intentionally ignored (it collided with scrolling); panel switching is via the dropdown or ↑/↓ keys (in main.js).
  - Arrow left/right keys pan; always active (no controls-hidden gate).
  - Every range change saves to `window._savedXRange`; `window.applyActiveView()` restores after render.

---

## State management via URL

- Query params define the entire app state:
  - `lat`, `lon`, `name` (location)
  - `model` (one of `models[].id` in `main.js`)
  - `panel` (`compare`, `temperature`, `uv_wind`, `overview`, `actuals`, `hourly`, `fog`, `fog_layer`, `sun_runs`) — default `compare`
  - `view` (`1d`, `2d`, `5d`, `all`)
- Always use `updateUrlWithAppState()` when programmatically changing selections to keep history, back/forward, and deep links consistent.
- `popstate` handler restores selections and triggers a re‑render; `restoreViewFromUrl(view)` handles `view` after render.

---

## Plot patterns and guardrails

- Always set the active plot attributes `data-start-time` and `data-end-time` after computing the domain; view buttons, swipe, and navigation depend on them. (The active plot element is `#compare-chart` in compare panel mode, and `#plot` in other modes).
- Use `window.applyActiveView()` inside every panel's `Plotly.newPlot().then()` to restore the saved range. `window._savedXRange` is set by all range-changing functions (view buttons, pan, swipe).
- On mobile, Plotly toolbar is hidden; layout sizes depend on window size. Relayout on `resize` and orientation changes is already wired.
- The `actuals` panel must not create a Plotly plot. It renders a simple table under `#plot`.

---

## Panels and extension points

- Add a new panel by registering a function in `window.VisRegistry` and exposing it in the `#panelSelect` options in `index.html`. Also add to `PANELS` array and `PANEL_CONFIG` in `main.js`, and to the `validPanels` list.
- Panel renderer signature: `(data, location, model, config)` — may be `async`.
- The Overview Table panel (`overviewTable.js`) has been removed; replaced by the calendar Overview panel.
- Use existing render helpers in `WeatherPlot`; ensure to set domain attributes and to integrate with `ViewportPreserver` if you instantiate Plotly.
- Respect the `panel` query param and ensure `updateUrlWithAppState()` is called when panel changes.

---

## Models and ensemble handling

- Model list is defined in `main.js` (`models` array). Each item has `{ id, label, model, type }` where `type` is `deterministic` or `ensemble`.

---

## Observations integration

- Observations are currently Konstanz‑specific:
  - Konstanz University weather station (hourly aggregation; NaN if unavailable).
  - BrightSky historical data for the current day; `lastObsTime` computed and provided in `observations`.
- Visual renderers use a “last obs” vertical line and annotation when available.
- The `actuals` panel computes latest‑within‑6‑hours values per source and nearest‑hour forecast values for comparison.

---

## Caching and fixture fallback

- All storage goes through `window.WeatherStorage`; never call `localStorage`
  directly, or the key escapes the `weather:` namespace.
- Forecast cache key: `forecast:${lat},${lon},${model.id}`; model metadata:
  `meta:${folder}:${type}`. TTL 1 hour, one entry per key.
- One entry per location+model matters: a 16-day ensemble response is large
  (ECMWF EPS ≈ 860 KB, GFS ≈ 550 KB, ICON D2 EPS ≈ 390 KB, deterministic ≈ 40 KB),
  so a single blob holding all of them overflowed the quota after a few place
  switches and surfaced as a bogus "Open-Meteo forecast unavailable" banner.
- Debug from the console: `WeatherStorage.usage()` (characters used by this app
  and by the whole origin), `WeatherStorage.clearCache()`, `WeatherStorage.clearAll()`.

---

## UX conventions to preserve

- Mobile‑first controls; touch targets ≥44px.

---

## Do / Don’t for agents

- Do
  - Use existing globals and patterns; avoid ES module imports to keep file:// compatibility.
  - Persist through `WeatherStorage`, not raw `localStorage`, and treat every cache
    write as best effort — a failed write must never block a render.
  - Update URL via `updateUrlWithAppState()` on any state change; preserve history.
  - Capture/apply viewport when replotting to preserve user zoom/pan.
  - Set `data-start-time`/`data-end-time` on the active plot container (`#plot` or `#compare-chart`) when Plotly is active.
  - Keep `#fade-button` semantics manual‑only; ensure its z‑index stays above `#controls`.
  - Keep changes minimal; prefer adding new modules/functions over invasive edits.

- Don’t
  - Don’t introduce build steps, bundlers, or module syntax that breaks file://.
  - Don’t rely on timers or non‑deterministic auto‑fade logic for controls.
  - Don’t create Plotly charts inside the `actuals` panel.

## Project memories to preserve

- Controls toggle must remain manual via `#fade-button` (fixed top‑right, z‑index > `#controls`).
- `actuals` panel is a numbers‑only view comparing Observed (Station/BrightSky) versus Forecast, with per‑source timestamps and model label; no Plotly instance should be created for this panel.
- The app must remain usable via file:// without a build step; use globals, not ES module syntax.


## Finishing up
- When you make changes that require different architectures and go beyond this document, ask the user and then also update this document (AGENTS.md) accordingly.
- You don't need to start a server to test your changes the user will take care of it

