/**
 * Sun by run panel — sunshine hour by hour, one row per model run
 *
 * Shows yesterday, today or tomorrow (buttons; `?day=-1|0|1` in the URL, kept in step
 * with replaceState because main.js rebuilds the URL without it).
 * For each of four ICON models the newest run sits on top (marked "← newest"),
 * with the three runs before it underneath, so you can see whether successive
 * runs are converging on sun or on grey. Near Konstanz the top row is what the
 * DWD station measured so far, and each model carries its hit rate there.
 *
 * Cells: minutes of sun in that hour (0-60), one hue light → dark; the number is
 * shown from 1 minute. Right: the day's total in hours. Columns are the local
 * hours of today whose middle has the sun above the horizon.
 *
 * Data (browser, no backend):
 *  - Open-Meteo single-runs API: `sunshine_duration` of one run (`run=` UTC init
 *    time). A run that is not published yet answers with an error or gaps, so we
 *    walk back from the current cycle in steps of the model's run interval until
 *    four runs cover all of today's columns.
 *  - BrightSky (DWD Konstanz 02712), observations only; BrightSky also returns
 *    MOSMIX forecasts for the same station, which are dropped.
 * Time convention (both sources, timezone=UTC): the value at hh:00 is the hour
 * that ends at hh:00.
 *
 * Signature: render(data, location, model, config) — `data` and `model` are
 * unused; the panel fetches what it needs itself. Uses FogPanel.isNear /
 * sunGeometry, so js/fogPanel.js must load first.
 */
window.SunRunsPanel = (function () {
  const RUNS_SHOWN = 4;
  const MAX_TRIES = 16;               // candidate runs per model at most
  const RUN_CACHE_MS = 6 * 3600 * 1000;   // a published run never changes
  const OBS_CACHE_MS = 10 * 60 * 1000;

  // Grid, range and run interval as on open-meteo.com/en/docs (meteoswiss-api, dwd-api),
  // checked 5 Dec 2026. `hit`: share of winter days on which "at least 1 h of sun, yes/no"
  // came out right at DWD Konstanz, 154 days from 1 Nov 2025 to 4 Dec 2026, inputs from
  // the Open-Meteo historical-forecast archive (it mixes short lead times, so the rates
  // are on the kind side). Always saying "no sun" scores 64 %. Fixed numbers, not refitted.
  // `reachH(runHourUtc)`: last forecast hour of a run, measured in the single-runs archive
  // on 5 Dec 2026 (ICON-EU: 120 h for 00/06/12/18 UTC, 30 h for the runs in between).
  const MODELS = [
    { id: 'meteoswiss_icon_ch1', name: 'ICON-CH1', step: 3, grid: '1 km', range: '33 h', hit: 81, reachH: () => 33 },
    { id: 'meteoswiss_icon_ch2', name: 'ICON-CH2', step: 6, grid: '2 km', range: '5 days', hit: 73, reachH: () => 120 },
    { id: 'icon_d2', name: 'ICON-D2', step: 3, grid: '2.1 km', range: '2 days', hit: 72, reachH: () => 48 },
    { id: 'icon_eu', name: 'ICON-EU', step: 3, grid: '6.5 km', range: '5 days', hit: 71, reachH: h => (h % 6 === 0 ? 120 : 30) }
  ];
  const DAY_NAMES = { '-1': 'yesterday', '0': 'today', '1': 'tomorrow' };
  const HIT_BASELINE = 64;

  // Colour scale: 0 min light grey → 60 min dark amber (same stops as the template figure).
  const STOPS = [[233, 236, 239], [253, 233, 168], [249, 195, 60], [229, 138, 0]];

  let renderToken = 0;
  let dayOffset = null;      // -1 yesterday, 0 today, 1 tomorrow; read from ?day= on first render
  let lastArgs = null;
  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const pad2 = n => String(n).padStart(2, '0');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function colour(min) {
    const x = Math.max(0, Math.min(1, min / 60)) * (STOPS.length - 1);
    const i = Math.min(Math.floor(x), STOPS.length - 2), f = x - i;
    const c = STOPS[i].map((v, k) => Math.round(v + (STOPS[i + 1][k] - v) * f));
    return `rgb(${c.join(',')})`;
  }

  const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

  /** Today's date in Europe/Berlin as YYYY-MM-DD. */
  function berlinToday(now) {
    return now.toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  }

  /** Local (Berlin) clock hour of a UTC instant. */
  function berlinHour(ms) {
    return +new Date(ms).toLocaleString('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' });
  }

  /**
   * Columns: UTC hours of the local day `day` with the sun above the horizon at
   * their start or end (so the hours of sunrise and sunset are included).
   * Each column is keyed by the UTC label "YYYY-MM-DDTHH:00" of the hour's end.
   */
  function columns(day, lat, lon) {
    const out = [];
    const start = Date.parse(day + 'T00:00:00Z') - 3 * 3600 * 1000;   // local midnight is 22-23 UTC the day before
    for (let k = 0; k < 30; k++) {
      const endMs = start + k * 3600 * 1000;
      const startMs = endMs - 3600 * 1000;
      if (new Date(startMs).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' }) !== day) continue;
      const st = new Date(startMs);
      // sunGeometry() evaluates the middle of the hour ending at hourEnd: ±0.5 gives start and end.
      const sg = he => window.FogPanel.sunGeometry(st.toISOString().slice(0, 10), he, lat, lon).se;
      const he = st.getUTCHours() + 1;
      if (sg(he - 0.5) <= 0 && sg(he + 0.5) <= 0) continue;
      out.push({ key: new Date(endMs).toISOString().slice(0, 13) + ':00', endMs, from: berlinHour(startMs), to: berlinHour(endMs) });
    }
    return out;
  }

  /** Fetch JSON with a localStorage cache; only answers that pass `keep` are cached. */
  async function cachedJson(url, key, ttl, keep = () => true) {
    const S = window.WeatherStorage;
    const hit = S && S.getCached(key);
    if (hit) return hit;
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (S && keep(j)) S.setCached(key, j, ttl);
    return j;
  }

  /**
   * Minutes of sun per column for one run, or null if the run is not usable: started after
   * the first column began, not published (yet), or with a gap inside its range. Columns
   * beyond the run's range are null (drawn hatched), which only happens for tomorrow.
   */
  async function fetchRun(m, runMs, lat, lon, cols) {
    if (cols.some(c => c.endMs <= runMs)) return null;
    const reachMs = runMs + m.reachH(new Date(runMs).getUTCHours()) * 3600 * 1000;
    const run = new Date(runMs).toISOString().slice(0, 16);
    const url = `https://single-runs-api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&hourly=sunshine_duration&models=${m.id}&run=${run}&timezone=UTC`;
    // A run that is still being published answers with nulls: use and cache it only when complete.
    const pick = j => {
      const h = j && j.hourly;
      if (!h || !h.time || !h.sunshine_duration) return null;
      const idx = {};
      h.time.forEach((t, i) => { idx[t] = h.sunshine_duration[i]; });
      const vals = cols.map(c => (c.endMs <= reachMs ? idx[c.key] : null));
      const inside = cols.filter(c => c.endMs <= reachMs).length;
      if (!inside || vals.some((v, i) => cols[i].endMs <= reachMs && !isNum(v))) return null;
      return vals.map(v => (v === null ? null : v / 60));
    };
    try {
      const j = await cachedJson(url, `sunruns:${m.id}:${run}:${lat.toFixed(3)},${lon.toFixed(3)}`, RUN_CACHE_MS, j => !!pick(j));
      const vals = pick(j);
      return vals ? { runMs, vals } : null;
    } catch (_) { return null; }
  }

  /** The newest RUNS_SHOWN complete runs of one model, newest first. */
  async function findRuns(m, lat, lon, cols, nowMs) {
    const stepMs = m.step * 3600 * 1000;
    // Run cycles are multiples of the step from 00 UTC. A run must start before the first
    // column ends, so for today and yesterday the search starts there instead of now.
    const first = Math.floor(Math.min(nowMs, cols[0].endMs - 1) / stepMs) * stepMs;
    const found = [];
    // Try a batch of candidates at once (newest first), then the next batch if needed.
    for (let tried = 0; tried < MAX_TRIES && found.length < RUNS_SHOWN;) {
      const n = Math.min(RUNS_SHOWN + 2, MAX_TRIES - tried);
      const batch = await Promise.all(Array.from({ length: n }, (_, k) =>
        fetchRun(m, first - (tried + k) * stepMs, lat, lon, cols)));
      batch.forEach(r => { if (r && found.length < RUNS_SHOWN) found.push(r); });
      tried += n;
    }
    return found;
  }

  /** Measured minutes of sun per column at DWD Konstanz (null = not measured yet). */
  async function fetchObs(day, cols) {
    const FM = window.FogModel || { lat: 47.668, lon: 9.178 };
    // Daylight hours of a local day all fall inside the UTC day of the same date.
    const next = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
    const url = `https://api.brightsky.dev/weather?lat=${FM.lat}&lon=${FM.lon}&date=${day}&last_date=${next}&tz=UTC`;
    const j = await cachedJson(url, `sunruns:obs:${day}`, OBS_CACHE_MS);
    const type = {};
    (j.sources || []).forEach(s => { type[s.id] = s.observation_type; });
    const byKey = {};
    (j.weather || []).forEach(r => {
      if (type[r.source_id] === 'forecast' || !isNum(r.sunshine)) return;
      byKey[r.timestamp.slice(0, 13) + ':00'] = r.sunshine;
    });
    const vals = cols.map(c => (c.key in byKey ? byKey[c.key] : null));
    let lastMs = null;
    Object.keys(byKey).forEach(k => { const t = Date.parse(k + 'Z'); if (lastMs === null || t > lastMs) lastMs = t; });
    return { vals, lastMs };
  }

  function styleOnce() {
    if (document.getElementById('sunruns-style')) return;
    const s = document.createElement('style');
    s.id = 'sunruns-style';
    s.textContent = `
      #sunruns-panel { max-width: 1040px; margin: 0 auto; padding: 12px 12px 48px; box-sizing: border-box; color: #191919; }
      #sunruns-panel h2 { font-size: 17px; margin: 6px 0 6px; }
      #sunruns-panel .sr-sub { color: #666; font-size: 13px; margin: 0 0 12px; }
      #sunruns-panel .sr-scroll { overflow-x: auto; }
      #sunruns-panel .sr-grid { display: grid; gap: 3px; align-items: center; font-size: 12.5px; min-width: 520px; }
      #sunruns-panel .sr-lab { text-align: right; padding-right: 6px; white-space: nowrap; color: #222;
        position: sticky; left: 0; z-index: 1; background: #fff; align-self: stretch; display: flex; align-items: center; justify-content: flex-end; }
      #sunruns-panel .sr-lab b { font-weight: 700; }
      #sunruns-panel .sr-new { color: #b35c00; font-weight: 600; margin-left: 5px; }
      #sunruns-panel .sr-cell { height: 30px; border-radius: 3px; display: flex; align-items: center; justify-content: center;
        font-variant-numeric: tabular-nums; color: #222; }
      #sunruns-panel .sr-todo { background: repeating-linear-gradient(135deg, #fff 0 4px, #d6d6d6 4px 5px); border: 1px solid #d0d0d0; box-sizing: border-box; }
      #sunruns-panel .sr-sum { padding-left: 6px; white-space: nowrap; font-variant-numeric: tabular-nums; }
      #sunruns-panel .sr-head { color: #555; font-size: 12px; text-align: center; padding-bottom: 2px; }
      #sunruns-panel .sr-headlab { color: #888; font-size: 12px; }
      #sunruns-panel .sr-model { grid-column: 1 / -1; margin-top: 12px; font-size: 13px; color: #555; }
      #sunruns-panel .sr-model b { font-size: 15px; color: #111; margin-right: 8px; }
      #sunruns-panel .sr-legend { display: flex; align-items: center; gap: 8px; margin: 16px 0 4px; font-size: 12px; color: #555; }
      #sunruns-panel .sr-legend i { display: inline-block; width: 180px; height: 10px; border-radius: 3px; }
      #sunruns-panel .sr-note { color: #666; font-size: 12px; margin-top: 8px; }
      #sunruns-panel .sr-days { display: inline-flex; border: 1px solid #007AFF; border-radius: 8px; overflow: hidden; margin: 0 0 12px; }
      #sunruns-panel .sr-days button { border: 0; background: #fff; color: #007AFF; font-size: 14px; padding: 7px 14px; min-height: 36px; cursor: pointer; }
      #sunruns-panel .sr-days button + button { border-left: 1px solid #007AFF; }
      #sunruns-panel .sr-days button.on { background: #007AFF; color: #fff; }
    `;
    document.head.appendChild(s);
  }

  /** Run start as "today 06 UTC" / "yesterday 21 UTC", relative to the real today. */
  function runLabel(runMs, today) {
    const d = new Date(runMs), runDay = d.toISOString().slice(0, 10);
    const when = runDay === today ? 'today' : runDay === addDays(today, -1) ? 'yesterday'
      : runDay === addDays(today, -2) ? '2 days ago' : runDay.slice(5);
    return `${when} ${pad2(d.getUTCHours())} UTC`;
  }

  function cellsHtml(vals, emptyTitle) {
    return vals.map(v => v === null
      ? `<div class="sr-cell sr-todo" title="${emptyTitle}"></div>`
      : `<div class="sr-cell" style="background:${colour(v)}">${v >= 1 ? Math.round(v) : ''}</div>`).join('');
  }

  const total = vals => vals.reduce((s, v) => s + (v || 0), 0) / 60;

  function gridHtml(cols, today, obs, results, near) {
    let h = `<div class="sr-lab sr-headlab">Run</div>` +
      cols.map(c => `<div class="sr-head">${c.from}–${c.to}</div>`).join('') +
      `<div class="sr-sum sr-headlab">Total</div>`;
    if (obs) {
      const done = obs.vals.every(v => v !== null);
      const upto = done || obs.lastMs === null ? '' : ` (to ${pad2(berlinHour(obs.lastMs))}:00)`;
      h += `<div class="sr-lab"><b>measured${upto}</b></div>${cellsHtml(obs.vals, 'not measured yet')}` +
        `<div class="sr-sum">${total(obs.vals).toFixed(1)} h${done ? '' : ' so far'}</div>`;
    }
    results.forEach(({ m, runs, failed }) => {
      const info = `${m.grid} grid · ${m.range} ahead` + (near ? ` · hit rate ${m.hit} %` : '');
      h += `<div class="sr-model"><b>${m.name}</b>${info}</div>`;
      if (failed || !runs.length) {
        h += `<div class="sr-lab"></div><div style="grid-column: span ${cols.length + 1}; color:#888">No complete run available right now.</div>`;
        return;
      }
      runs.forEach((r, k) => {
        const partial = r.vals.some(v => v === null);
        h += `<div class="sr-lab">${runLabel(r.runMs, today)}${k === 0 ? ' <span class="sr-new">← newest</span>' : ''}</div>` +
          cellsHtml(r.vals, 'beyond the range of this run') +
          `<div class="sr-sum">${partial ? '≥ ' : ''}${total(r.vals).toFixed(1)} h</div>`;
      });
    });
    return `<div class="sr-grid" style="grid-template-columns: max-content repeat(${cols.length}, minmax(30px, 1fr)) max-content">${h}</div>`;
  }

  /** Keep ?day= in the address bar in step with the panel (main.js rebuilds the URL without it). */
  function syncUrl() {
    try {
      const u = new URL(window.location.href);
      if (dayOffset) u.searchParams.set('day', String(dayOffset)); else u.searchParams.delete('day');
      if (u.href !== window.location.href) window.history.replaceState(window.history.state, '', u.href);
    } catch (_) {}
  }

  async function render(data, location, model, config) {
    lastArgs = [data, location, model, config];
    if (dayOffset === null) {
      const d = +new URLSearchParams(window.location.search).get('day');
      dayOffset = d === -1 || d === 1 ? d : 0;
    }
    syncUrl();
    const token = ++renderToken;
    const plot = document.getElementById('plot');
    if (!plot) return;
    if (window.Plotly && plot.classList && plot.classList.contains('js-plotly-plot')) {
      try { Plotly.purge(plot); } catch (_) {}
    }
    plot.classList.remove('js-plotly-plot');
    plot.removeAttribute('data-start-time');
    plot.removeAttribute('data-end-time');
    styleOnce();
    const stillCurrent = () => {
      const sel = document.getElementById('panelSelect');
      return token === renderToken && !!document.getElementById('sunruns-panel') && (!sel || sel.value === 'sun_runs');
    };

    const FM = window.FogModel || { lat: 47.668, lon: 9.178 };
    const lat = location && isNum(+location.lat) ? +location.lat : FM.lat;
    const lon = location && isNum(+location.lon) ? +location.lon : FM.lon;
    const near = !!(window.FogPanel && window.FogPanel.isNear(lat, lon));
    const place = String((location && location.name) || '').replace(/[^\p{L}\p{N} .,\-]/gu, '').trim();
    const now = new Date(), today = berlinToday(now), day = addDays(today, dayOffset);
    const cols = columns(day, lat, lon);
    const dateText = new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
    const showObs = near && dayOffset <= 0;

    plot.innerHTML = `<div id="sunruns-panel">
      <h2>☀️ Sun ${DAY_NAMES[dayOffset]} by model run${place ? ' · ' + esc(place) : ''}</h2>
      <div class="sr-days">${[-1, 0, 1].map(o =>
        `<button type="button" data-day="${o}" class="${o === dayOffset ? 'on' : ''}">${DAY_NAMES[o][0].toUpperCase() + DAY_NAMES[o].slice(1)}</button>`).join('')}</div>
      <p class="sr-sub">${esc(dateText)}: minutes of sunshine in each hour (local time), per ICON model and run, newest run on top.
        ${showObs ? 'Top row: measured at the DWD station Konstanz.' : near ? '' : 'Measurements and hit rates are only shown near Konstanz.'}
        ${dayOffset === 1 ? 'Hatched: beyond the range of that run (ICON-CH1 reaches 33 h, the 03/09/15/21 UTC runs of ICON-EU 30 h); its total is then a lower bound.' : ''}</p>
      <div class="sr-scroll" id="sunruns-grid">Loading runs…</div>
      <div class="sr-legend">0 <i style="background:linear-gradient(90deg, ${STOPS.map(c => `rgb(${c.join(',')})`).join(', ')})"></i> 60 minutes of sun in the hour</div>
      <p class="sr-note">Runs are labelled by their start time in UTC. A run appears once it covers the whole day, so the newest
        run of a model can be a few hours old (for tomorrow, runs that reach only part of the day are shown too). Under winter high fog the raw models are usually too sunny; the Fog panel corrects for that.
        ${near ? `Hit rate: share of winter days (November–February, 154 days since November 2025) on which the model's "at least 1 h of sun, yes or no" was right at Konstanz;
        always saying "no sun" scores ${HIT_BASELINE} %. Taken from an archive that mixes recent runs, so it is on the kind side.` : ''}
        Data: Open-Meteo single-runs API${near ? ', BrightSky (DWD)' : ''}.</p>
    </div>`;

    document.querySelectorAll('#sunruns-panel .sr-days button').forEach(b => b.addEventListener('click', () => {
      const o = +b.dataset.day;
      if (o === dayOffset) return;
      dayOffset = o;
      render(...lastArgs).catch(err => console.error('SunRunsPanel render error:', err));
    }));

    if (!cols.length) {
      document.getElementById('sunruns-grid').textContent = 'The sun does not rise here on this day.';
      return;
    }

    const track = (label, p) => (window.LoadStatus && window.LoadStatus.track ? window.LoadStatus.track(label, p, v => !!v) : p);
    const obsP = showObs
      ? track('Sun by run: measured', fetchObs(day, cols)).catch(e => { console.warn('Sun by run: measurement failed', e); return null; })
      : Promise.resolve(null);
    const runsP = Promise.all(MODELS.map(m =>
      track('Sun by run: ' + m.name, findRuns(m, lat, lon, cols, now.getTime()).then(runs => (runs.length ? runs : null)))
        .then(runs => ({ m, runs: runs || [], failed: !runs }))
        .catch(e => { console.warn('Sun by run:', m.name, e); return { m, runs: [], failed: true }; })));

    const [obs, results] = await Promise.all([obsP, runsP]);
    if (!stillCurrent()) return;
    document.getElementById('sunruns-grid').innerHTML = gridHtml(cols, today, obs, results, near);
  }

  return { render, MODELS };
})();
