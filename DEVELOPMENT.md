# Development Notes

## Architecture

Static single-page app — vanilla HTML/CSS/JS, no build step, no bundler. Global objects instead of ES modules to maintain `file://` compatibility.

### File structure

```
weather/
├── index.html              # Entry point: styles, controls HTML, script tags
├── radar.html              # Standalone animated rain radar (Leaflet + RainViewer)
├── js/
│   ├── api.js              # Data layer: Open-Meteo, BrightSky, fogcast station
│   ├── plot.js             # Temperature and UV/Wind Plotly panels
│   ├── comparePanel.js     # Compare panel (multi-model overlay)
│   ├── overviewPanel.js    # Calendar overview panel
│   ├── fogPanel.js         # Fog panel: calibrated sun / brightness, cloud section (Konstanz)
│   ├── fogModel.js         # Generated coefficients for the Fog panel (fit_fog_model.py)
│   ├── fogLayerPanel.js    # Fog layer panel: cloud layer / sun / inversion on a time axis
│   ├── sunRunsPanel.js     # Sun by run panel: today's sun per hour, per ICON model run
│   ├── visRegistry.js      # Panel router + actuals panel
│   ├── main.js             # Orchestration, URL state, event handlers
│   ├── locationPicker.js   # Map picker modal (Leaflet loaded on-demand)
│   ├── locationSearch.js   # Geocoding search modal
│   ├── swipeNavigation.js  # Touch swipe + keyboard pan
│   └── weatherIcons.js     # WMO code → emoji mapping
└── AGENTS.md               # Architecture notes for AI coding assistants
```

### Key globals

| Global | Module | Purpose |
|---|---|---|
| `window.WeatherAPI` | `api.js` | Fetch, cache, process all data |
| `window.WeatherPlot` | `plot.js` | Temperature + UV/Wind panels |
| `window.ComparePanel` | `comparePanel.js` | Multi-model compare panel |
| `window.OverviewPanel` | `overviewPanel.js` | Calendar overview panel |
| `window.VisRegistry` | `visRegistry.js` | Panel routing |
| `window.SwipeNavigation` | `swipeNavigation.js` | Swipe + keyboard nav |
| `window._savedXRange` | `main.js` | Persists exact x-axis range across panel switches |
| `window.applyActiveView` | `main.js` | Applies saved range after any panel renders |

---

## Data flow

```
User action
    → fetchAndPlot() [main.js]
        → WeatherAPI.getWeatherDataWithFallback(location, model)
            → getForecastData()       [Open-Meteo, cached 1h]
            → getObservationData()    [BrightSky + fogcast, Konstanz only]
        → VisRegistry.renderPanel(panel, data, location, model, config)
            → panel-specific render function
                → applyActiveView()   [restores saved x-axis range]
```

---

## Panels

### Compare (`comparePanel.js`)
Default panel. Fetches multiple models in parallel. State (`selectedModelIds`, `selectedParams`, `showAllModels`, `showAllParams`) persists across re-renders. Symbol size adjusts dynamically with view range (1d→26px, 2d→20px, 5d→13px, all→9px).

### Temperature / UV & Wind (`plot.js`)
Plotly multi-subplot charts. Compact layout applied automatically when `window.innerWidth < 768` (removes axis titles, tightens margins). Dew point toggle in controls bar (temperature panel only). Wind direction shown as Unicode arrows (↑↗→↘↓↙←↖) on the wind speed trace.

### Overview (`overviewPanel.js`)
Async render — fetches BrightSky historical data for past days of the current week in parallel with the forecast render. Calendar grid uses `repeat(7, minmax(0, 1fr))` columns; container has `min-width: 980px` so `#plot` handles horizontal scroll on mobile.

### Fog (`fogPanel.js`, `fogModel.js`)
Konstanz only for the calibrated part. Raw models are far too sunny under winter high fog, so the panel post-processes them in the browser: logistic regression for the chance of ≥ 1 h / ≥ 3 h of sun, linear quantile regression for hours of sun and for brightness (daily global radiation ÷ clear-sky radiation). Inputs are daily sunshine and radiation from ICON-D2, ICON-EU, ECMWF and ARPEGE plus the previous day's measurement (BrightSky → DWD Konstanz). The chance of ≥ 1 h of sun also uses the sea-level pressure difference Payerne − Strasbourg (ICON-EU, mean of 06–15 UTC), the predictor of Courvoisier's fog-top rule: negative means Bise (models too sunny), strongly positive means south-westerly flow (models too grey). It lowers the cross-validated Brier score of that chance by about 15 % at every lead and is kept out of ≥ 3 h, which it does not improve; ≥ 3 h is rescaled with the same factor so the two stay consistent. Without the pressure data the panel falls back to the coefficients fitted without it. The median of the hours of sun then follows the chance of ≥ 1 h: 0 h when that chance is below 50 %, at least 1 h otherwise. A linear regression cannot land on the 0 h of a grey day (46 % of winter days); the rule lowers the cross-validated error of the median by 0.13–0.20 h at every lead, in every winter. Coefficients live in the generated `js/fogModel.js`; refit with `python fit_fog_model.py` (needs numpy, pandas, scipy, requests). Fitted on winter days (Nov–Feb) only.
Each card also shows the chance of at least 20 minutes of sun for every daylight hour (`hourlyChances` in `fogPanel.js`). It is a logistic model on the two daily probabilities plus the time of day (`leads[..].hourly` in `fogModel.js`), not on hourly model output, and is capped at the daily chance. Near Konstanz the Fog layer panel's sun row shows the same hourly chances in percent, with the measured share of each past hour that was sunny.

The track-record table recomputes the forecast for each of the past 7 days from the Open-Meteo previous-runs archive (`*_previous_day1`) and shows it next to the measurement. The time-height section interpolates `icon_seamless` pressure-level cloud cover onto a 25 m grid; levels are ~200 m apart, so base and top are coarse.

### Fog layer (`fogLayerPanel.js`)
The same fog information as a timeline in the style of the Temperature panel (Plotly on `#plot`, so 1d/2d/5d, swipe and arrow keys apply). Three rows on one time axis: cloud cover by height with the top and base of the lowest layer, a strip where fog reaches the ground and a readout of the current top; sunshine per hour (model, plus measured near Konstanz); temperature at the ground and at about 1500 m with the inversion shaded. Works for any location covered by ICON; the calibrated "chance of sun" day labels appear near Konstanz only. Heights are rough (pressure levels ~200 m apart).

### Sun by run (`sunRunsPanel.js`)
Yesterday, today or tomorrow (buttons; `?day=-1|0|1`): the minutes of sun in each daylight hour (local time) for ICON-CH1, ICON-CH2, ICON-D2 and ICON-EU, one row per run with the newest on top, so you can see whether successive runs move towards sun or grey. Data from the Open-Meteo single-runs API; the panel walks back from the current run cycle until it has four runs that cover all of today's hours, so the newest shown run can be a few hours old. For tomorrow, runs that reach only part of the day are shown with the rest hatched (ICON-CH1 reaches 33 h, the in-between runs of ICON-EU 30 h). Yesterday is a quick check of which model got it right. Near Konstanz the top row is the DWD measurement (BrightSky, observations only; hours not yet measured are hatched) and each model shows its hit rate for "at least 1 h of sun, yes/no" over 154 winter days (fixed numbers in `MODELS`). Pure DOM, no Plotly; works for any location the models cover.

### Actuals (`visRegistry.js`)
Pure DOM, no Plotly. Renders a comparison table: Observed (fogcast station) | Observed (BrightSky) | Forecast.

---

## View range persistence

`window._savedXRange = { start, end }` is set by every function that changes the x-axis range:
- `WeatherPlot.adjustViewRange` / `viewOneDay`
- `ComparePanel.relayoutView` / `viewAll` / `animateRange`
- `SwipeNavigation.panTime`

After each panel renders, `window.applyActiveView()` clamps the saved range to the new panel's data boundaries and calls `Plotly.relayout`.

---

## Observations (Konstanz only)

| Source | Fields used | Notes |
|---|---|---|
| fogcast station | `temperature`, `water_temperature` | Hourly averages; fetched from 2h before UTC midnight to cover Berlin midnight |
| BrightSky (DWD) | `temperature`, `wind_speed/gust/direction`, `humidity`, `precipitation_10`, `pressure_msl`, `icon` | Times converted to Europe/Berlin; `tz=Europe/Berlin` passed to API |

BrightSky also used in the Overview panel to fill past week days with observed tiles.

---

## Error handling

Open-Meteo failures show a red dismissible banner. Observations (BrightSky, fogcast) are fetched independently and fail silently — the forecast still renders.

---

## Caching

Forecast cache key: `${lat},${lon},${model.id}` — 1 hour TTL in `localStorage`. Model metadata cached separately per model with 1 hour TTL.

---

## Mobile layout

- Controls bar: 2 rows (row 1: location + radar + view buttons + panel; row 2: model, hidden for Compare)
- `compact = window.innerWidth < 768`: removes axis titles, shortens tick format, tightens margins
- `dragmode: false` in all Plotly layouts — prevents accidental zoom on touch
- Swipe left/right pans time; swipe up/down cycles panels (always active)

---

## Keyboard shortcuts

`1/2/5/a` view range · `t/u/c/o/f/l` panels · `r` radar · `←/→` pan · `↑/↓` panels · `Esc` toggle controls · `?` help overlay
