/**
 * Fog layer panel — the fog / high-fog layer on a time axis
 *
 * Same kind of view as the Temperature panel: one Plotly chart on #plot with a
 * shared time axis, night shading, a "now" line, weekday labels, and the usual
 * view buttons (1d / 2d / 5d / all), swipe and arrow-key panning.
 *
 * Rows, top to bottom:
 *  1. Cloud cover by height (ICON, pressure levels) with the base and top of the
 *     lowest cloud layer. Shows whether you are in the fog, under it or above it.
 *  2. Sunshine per hour: what the model expects and, near Konstanz, what the DWD
 *     station measured.
 *  3. Temperature at the ground and about 1000 m higher. When it is warmer up
 *     there, an inversion is holding the fog in.
 *
 * Near Konstanz each day is labelled with the calibrated chance of sun from the
 * Fog panel (js/fogPanel.js + js/fogModel.js); past days show measured sunshine.
 *
 * Fetches its own data (ignores `data` and `model`): Open-Meteo `icon_seamless`
 * for the selected location, cached 30 min. Reuses helpers from window.FogPanel,
 * so js/fogPanel.js must load first.
 *
 * Signature: render(data, location, model, config)
 */
window.FogLayerPanel = (function () {
  const MIN_SPAN_M = 500, MAX_SPAN_M = 2000;   // metres shown above the ground (adapts to the layer)
  const UPPER_HPA = 850;               // "up on the mountain" level (about 1500 m)
  const C = {
    ink: '#191919', ink2: '#666666', grid: '#ececec',
    layer: '#f47230', base: '#0b2a55', sunModel: '#f2a600', sunModelFill: 'rgba(242, 166, 0, 0.28)', sunObs: '#191919',
    tGround: '#1b64be', tUpper: '#b3261e', fog: '#4a4f57', inversion: 'rgba(179, 38, 30, 0.14)'
  };
  let renderToken = 0;

  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const F = () => window.FogPanel;

  function loadData(lat, lon) {
    const levels = F().LEVELS, vars = [];
    ['cloud_cover', 'geopotential_height'].forEach(v => levels.forEach(l => vars.push(`${v}_${l}hPa`)));
    vars.push(`temperature_${UPPER_HPA}hPa`, 'temperature_2m', 'sunshine_duration');
    return F().getJson('Fog layer: cloud profile',
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=${vars.join(',')}` +
      `&daily=sunrise,sunset&models=icon_seamless&past_days=2&forecast_days=5&timezone=Europe%2FBerlin`,
      `foglayer:${(+lat).toFixed(3)},${(+lon).toFixed(3)}`);
  }

  /** BrightSky UTC timestamp -> Berlin wall-clock ISO string like the forecast times. */
  function toBerlin(ts) {
    return new Date(ts).toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' }).replace(' ', 'T').slice(0, 16);
  }

  function nightShapes(daily, start, end) {
    const shapes = [];
    const rise = (daily && daily.sunrise) || [], set = (daily && daily.sunset) || [];
    const add = (a, b) => {
      if (!a || !b || b <= a) return;
      shapes.push({
        type: 'rect', xref: 'x', yref: 'paper', x0: a, x1: b, y0: 0, y1: 1,
        fillcolor: 'rgba(0, 0, 0, 0.08)', layer: 'below', line: { width: 0 }
      });
    };
    if (rise.length && start < rise[0]) add(start, rise[0]);
    for (let i = 0; i < set.length; i++) add(set[i], rise[i + 1] || end);
    return shapes;
  }

  /** Chart height that fits below the control bar without scrolling. */
  function plotHeight() {
    const plot = document.getElementById('plot');
    const top = plot ? Math.max(0, plot.getBoundingClientRect().top) : 0;
    return Math.max(window.innerHeight - top - 4, 320);
  }

  /** Metres above ground to show: enough headroom over the highest layer top, within limits. */
  function spanFor(profile) {
    const probe = F().buildSection(profile, { span: MAX_SPAN_M, keepEmpty: true });
    const tops = probe.top.filter(isNum);
    const highest = tops.length ? Math.max(...tops) - probe.ground : 0;
    return Math.min(MAX_SPAN_M, Math.max(MIN_SPAN_M, Math.ceil((highest + 150) / 100) * 100));
  }

  function build(profile, cal, location) {
    const h = profile.hourly, times = h.time || [];
    const compact = window.innerWidth < 768;
    const span = spanFor(profile);
    const sec = F().buildSection(profile, { span, keepEmpty: true });
    const ground = sec.ground, yTop = ground + span;
    const start = times[0], end = times[times.length - 1];
    const now = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' }).replace(' ', 'T');

    // Row domains (bottom -> top): temperature, sunshine, cloud section
    const short = plotHeight() < 520;      // e.g. phone in landscape: tighter rows
    const dom = short
      ? { temp: [0, 0.22], sun: [0.29, 0.5], cloud: [0.57, 1] }
      : { temp: [0, 0.2], sun: [0.27, 0.45], cloud: [0.52, 1] };
    const HOUR = 3600 * 1000;
    const shift = (t, ms) => new Date(new Date(t).getTime() + ms).toLocaleString('sv-SE').replace(' ', 'T').slice(0, 16);
    // Levels are ~200 m apart, so hour-to-hour wiggles are noise: take a 3-hour
    // running median, draw steps, and break the line at real jumps (> 200 m) or gaps
    // instead of joining them with a vertical stroke.
    const median3 = vals => vals.map((v, i) => {
      if (!isNum(v)) return null;
      const w = [vals[i - 1], v, vals[i + 1]].filter(isNum).sort((a, b) => a - b);
      return w[Math.floor(w.length / 2)];
    });
    // A value with no similar neighbour (within 200 m) is a one-hour fragment: drop it.
    const dropLonely = vals => vals.map((v, i) => {
      if (!isNum(v)) return null;
      const near = n => isNum(n) && Math.abs(n - v) <= 200;
      return near(vals[i - 1]) || near(vals[i + 1]) ? v : null;
    });
    const stepped = (vals, maxJump = 200) => {
      const x = [], y = [];
      let prev = null;
      sec.times.forEach((t, i) => {
        const v = vals[i];
        if (!isNum(v)) { if (prev !== null) { x.push(null); y.push(null); } prev = null; return; }
        if (prev !== null && Math.abs(v - prev) > maxJump) { x.push(null); y.push(null); }
        x.push(t, shift(t, HOUR)); y.push(v, v);
        prev = v;
      });
      return { x, y };
    };
    const topLine = dropLonely(median3(sec.top)), baseLine = dropLonely(median3(sec.base));
    const atGround = baseLine.map(b => (isNum(b) && b <= ground + 30 ? ground + span * 0.012 : null));

    // --- row 1: cloud section ---
    const traces = [
      {
        type: 'heatmap', x: sec.times, y: sec.zGrid, z: sec.z, zmin: 0, zmax: 100, zsmooth: false,
        xaxis: 'x', yaxis: 'y', hoverongaps: false,
        colorscale: [[0, 'rgba(255,255,255,0)'], [0.2, '#dbeafd'], [0.5, '#84b9f3'], [0.75, '#519ced'], [1, '#2370cd']],
        showscale: false,
        hovertemplate: '%{x|%a %H:%M} · %{y:.0f} m<br>%{z:.0f} % cloud<extra></extra>'
      },
      {
        type: 'scatter', mode: 'lines', ...stepped(topLine), xaxis: 'x', yaxis: 'y', connectgaps: false,
        line: { color: C.layer, width: compact ? 2 : 2.5 }, name: 'Top',
        hovertemplate: 'top of layer %{y:.0f} m<extra></extra>'
      },
      {
        type: 'scatter', mode: 'lines', ...stepped(baseLine.map((b, i) => (atGround[i] === null ? b : null)), 0), xaxis: 'x', yaxis: 'y', connectgaps: false,
        line: { color: C.base, width: compact ? 1.5 : 2, dash: 'dash' }, name: 'Base',
        hovertemplate: 'base of layer %{y:.0f} m<extra></extra>'
      },
      {
        type: 'scatter', mode: 'lines', ...stepped(atGround), xaxis: 'x', yaxis: 'y', connectgaps: false,
        line: { color: C.fog, width: compact ? 5 : 6 }, name: 'Fog at the ground',
        hovertemplate: 'fog at the ground<extra></extra>'
      }
    ];

    // --- row 2: sunshine per hour ---
    // Near Konstanz: calibrated chance of at least 20 min of sun in each hour (%), with
    // the measured share of each past hour that was sunny (%) on the same axis.
    // Elsewhere: raw model minutes of sun per hour (no calibration exists there).
    const hourly = [];
    if (cal && cal.result) {
      cal.result.days.forEach(d => (d.f && d.f.hours || []).forEach(hh => {
        const t = toBerlin(new Date(Date.parse(d.day + 'T00:00:00Z') + hh.hourEnd * HOUR).toISOString());
        hourly.push({ t: shift(t, -HOUR / 2), p: hh.p * 100 });   // bar centred on the hour
      }));
    }
    const sunPct = hourly.length > 0;
    if (sunPct) {
      traces.push({
        type: 'bar', x: hourly.map(r => r.t), y: hourly.map(r => Math.max(r.p, 0.6)), xaxis: 'x', yaxis: 'y2', name: 'Chance of sun',
        marker: { color: C.sunModel, line: { color: '#d28e05', width: 1 } }, width: HOUR * 0.8,
        customdata: hourly.map(r => r.p),
        hovertemplate: 'chance of ≥ 20 min sun this hour: %{customdata:.0f} %<extra></extra>'
      });
    } else {
      // zero hours are left out, so their outline does not draw a line along the axis
      const sunModel = (h.sunshine_duration || []).map(v => (isNum(v) && v > 0 ? v / 60 : null));
      traces.push({
        type: 'bar', x: times, y: sunModel, xaxis: 'x', yaxis: 'y2', name: 'Raw model',
        marker: { color: 'rgba(242, 166, 0, 0.45)', line: { color: 'rgba(242, 166, 0, 0.8)', width: 1 } }, width: 3600 * 1000 * 0.8, offset: -3600 * 1000 * 0.9,
        hovertemplate: 'model: %{y:.0f} min of sun (often too sunny in fog)<extra></extra>'
      });
    }
    let hasObs = false;
    if (cal && cal.obs && Array.isArray(cal.obs.weather)) {
      const ox = [], oy = [];
      cal.obs.weather.forEach(r => {
        if (!isNum(r.sunshine)) return;
        const t = toBerlin(r.timestamp);
        if (t >= start && t <= now) { ox.push(t); oy.push(sunPct ? r.sunshine / 60 * 100 : r.sunshine); }
      });
      if (ox.length) {
        hasObs = true;
        traces.push({
          type: 'scatter', mode: 'lines+markers', x: ox.map(t => shift(t, -HOUR / 2)), y: oy,
          xaxis: 'x', yaxis: 'y2', name: 'Measured',
          line: { color: C.sunObs, width: 1 }, marker: { color: C.sunObs, size: compact ? 4 : 6, line: { color: '#fff', width: 1 } },
          hovertemplate: sunPct ? 'measured: sun during %{y:.0f} % of the hour<extra></extra>' : 'measured: %{y:.0f} min of sun<extra></extra>'
        });
      }
    }

    // --- row 3: temperature at the ground and higher up ---
    const tUpper = h[`temperature_${UPPER_HPA}hPa`] || [];
    const tGround = h.temperature_2m || [];
    const inv = tUpper.map((v, i) => (isNum(v) && isNum(tGround[i]) ? Math.max(v, tGround[i]) : null));
    let invMax = 0;
    tUpper.forEach((v, i) => { if (isNum(v) && isNum(tGround[i]) && times[i] >= now.slice(0, 13)) invMax = Math.max(invMax, v - tGround[i]); });
    traces.push(
      // light fill between the two curves wherever it is warmer higher up (inversion)
      { type: 'scatter', mode: 'lines', x: times, y: tGround, xaxis: 'x', yaxis: 'y3', line: { width: 0 }, hoverinfo: 'skip' },
      { type: 'scatter', mode: 'lines', x: times, y: inv, xaxis: 'x', yaxis: 'y3', line: { width: 0 }, fill: 'tonexty', fillcolor: C.inversion, hoverinfo: 'skip' },
      {
        type: 'scatter', mode: 'lines', x: times, y: tGround, xaxis: 'x', yaxis: 'y3', name: 'Ground',
        line: { color: C.tGround, width: 2 }, hovertemplate: 'at the ground: %{y:.1f} °C<extra></extra>'
      },
      {
        type: 'scatter', mode: 'lines', x: times, y: tUpper, xaxis: 'x', yaxis: 'y3', name: 'Higher up',
        line: { color: C.tUpper, width: 2 }, hovertemplate: 'at about 1500 m: %{y:.1f} °C<extra></extra>'
      }
    );

    // --- annotations: weekday (+ chance of sun / measured sun near Konstanz) ---
    const dayInfo = {};
    if (cal && cal.result) {
      // forecast days: calibrated chance of at least 1 h of sun; past days: what was measured
      cal.result.days.forEach(d => { if (d.f) dayInfo[d.day] = `${compact ? 'sun' : 'chance of sun'} ${Math.round(d.f.p1 * 100)} %`; });
      cal.result.past.forEach(d => { if (d.m) dayInfo[d.day] = `${d.m.sun.toFixed(1)} h sun`; });
    }
    const days = [...new Set(times.map(t => t.slice(0, 10)))];
    const annotations = days.map(day => {
      const noon = new Date(`${day}T12:00:00`);
      const wd = noon.toLocaleDateString('en-US', { weekday: compact ? 'short' : 'long' });
      // Always two lines, so every weekday sits on the same baseline.
      const extra = `<br><span style="font-size:${compact ? 10 : 12}px;font-weight:400">${dayInfo[day] || (cal && cal.result ? '–' : '&nbsp;')}</span>`;
      return {
        x: `${day}T12:00:00`, y: 1, yanchor: 'bottom', yshift: 2, xref: 'x', yref: 'paper',
        text: `<b>${wd}</b>${extra}`, showarrow: false, align: 'center',
        font: { size: compact ? 11 : 14, color: 'black' }
      };
    });
    // Row captions sit inside each row's top-left corner, so they survive compact mode.
    const sw = (color, glyph) => `<span style="color:${color}">${glyph}</span>`;
    const caption = (y, html) => ({
      xref: 'paper', yref: 'paper', x: 0, xanchor: 'left', y, yanchor: 'top', xshift: 4, yshift: -2,
      text: html, showarrow: false, align: 'left', font: { size: compact ? 10 : 12, color: C.ink },
      bgcolor: 'rgba(255,255,255,0.8)', borderpad: 2
    });
    annotations.push(
      // Phone captions are shorter: they must fit a 360 px wide screen on one line.
      caption(dom.cloud[1], compact
        ? `<b>Cloud by height</b> · ${sw('#84b9f3', '■')}${sw('#2370cd', '■')} cloud  ${sw(C.layer, '━')} top  ${sw(C.base, '╍')} base  ${sw(C.fog, '▬')} fog`
        : `<b>Cloud by height</b> (m, ±100) · ${sw('#dbeafd', '■')}${sw('#84b9f3', '■')}${sw('#2370cd', '■')} 0→100 %  ${sw(C.layer, '━')} top  ${sw(C.base, '╍')} base  ${sw(C.fog, '▬')} fog at ground`),
      caption(dom.sun[1], compact
        ? (sunPct
          ? `<b>Sun per hour (%)</b> · ${sw(C.sunModel, '■')} chance${hasObs ? `  ${sw(C.sunObs, '●')} measured` : ''}`
          : `<b>Sun (min/h)</b> · ${sw(C.sunModel, '□')} model, too sunny in fog${hasObs ? `  ${sw(C.sunObs, '●')} meas.` : ''}`)
        : (sunPct
          ? `<b>Sun per hour (%)</b> · ${sw(C.sunModel, '■')} chance of ≥ 20 min of sun${hasObs ? `  ${sw(C.sunObs, '●')} measured share of the hour` : ''}`
          : `<b>Sun per hour (min)</b> · ${sw(C.sunModel, '□')} model, often too sunny in fog${hasObs ? `  ${sw(C.sunObs, '●')} measured` : ''}`)),
      caption(dom.temp[1], compact
        ? `<b>Temp (°C)</b> · ${sw(C.tGround, '━')} ground  ${sw(C.tUpper, '━')} 1500 m${invMax >= 1 ? `  ${sw(C.tUpper, '░')} inversion +${Math.round(invMax)}°` : ''}`
        : `<b>Temperature (°C)</b> · ${sw(C.tGround, '━')} ground  ${sw(C.tUpper, '━')} about 1500 m${invMax >= 1 ? `  ${sw(C.tUpper, '░')} inversion, up to +${Math.round(invMax)} °C` : ''}`),
      {
        xref: 'paper', yref: 'y', x: 1, xanchor: 'right', y: ground, yanchor: 'bottom', xshift: -4,
        text: `ground ${Math.round(ground)} m`, showarrow: false, font: { size: compact ? 10 : 11, color: C.ink2 }
      }
    );

    // Readout at the "now" line: the answer to "how high do I have to go?"
    const iNow = sec.times.reduce((best, t, i) => (t <= now ? i : best), -1);
    if (iNow >= 0) {
      const topNow = isNum(topLine[iNow]) ? topLine[iNow] : sec.top[iNow];
      const text = isNum(topNow)
        ? `${atGround[iNow] !== null ? 'fog at ground · ' : ''}top ≈ <b>${Math.round(topNow / 50) * 50} m</b>`
        : 'no low cloud';
      // Normally just right of the now line under the caption; on short screens (phone
      // landscape) the row is too low for that, so it goes to the top-right corner.
      annotations.push(short ? {
        xref: 'paper', yref: 'paper', x: 1, y: dom.cloud[1], xanchor: 'right', yanchor: 'top', xshift: -4, yshift: -3,
        text: `now: ${text}`, showarrow: false, font: { size: 11, color: C.ink }, bgcolor: 'rgba(255,255,255,0.9)', bordercolor: C.layer, borderwidth: 1, borderpad: 3
      } : {
        xref: 'x', yref: 'paper', x: now, y: dom.cloud[1], xanchor: 'left', yanchor: 'top', xshift: 6, yshift: compact ? -24 : -28,
        text, showarrow: false, font: { size: compact ? 11 : 13, color: C.ink }, bgcolor: 'rgba(255,255,255,0.9)', bordercolor: C.layer, borderwidth: 1, borderpad: 3
      });
    }

    const tAll = (h.temperature_2m || []).concat(tUpper).filter(isNum);
    const tMin = tAll.length ? Math.floor(Math.min(...tAll) - 1) : -5, tMax = tAll.length ? Math.ceil(Math.max(...tAll) + 2.5) : 10;

    const layout = {
      title: compact ? { text: '' } : {
        text: `🌫️ Fog layer – ${location.name || ''} | 📍 ${(+location.lat).toFixed(2)}°N, ${(+location.lon).toFixed(2)}°E, ⛰️ ${Math.round(ground)} m | ICON (pressure levels, about 200 m apart)`,
        x: 0.05, xanchor: 'left', y: 1, yref: 'container', yanchor: 'top', pad: { t: 6 }, font: { size: 12 }
      },
      width: window.innerWidth,
      height: plotHeight(),
      margin: compact ? { l: 38, r: 10, t: 46, b: 26 } : { l: 56, r: 24, t: 78, b: 32 },
      xaxis: {
        tickformat: '%H:%M', tickmode: 'auto', showgrid: true, gridcolor: C.grid, tickangle: 0,
        tickfont: { size: compact ? 10 : 12 },
        rangeslider: { visible: false }, anchor: 'y3', range: [start, end]
      },
      yaxis: {
        domain: dom.cloud, anchor: 'x',
        range: [ground, yTop], showgrid: true, gridcolor: C.grid, tickfont: { size: compact ? 10 : 12 }
      },
      yaxis2: {
        domain: dom.sun, anchor: 'x', range: sunPct ? [-15, 140] : [-9, 84], tickvals: sunPct ? [0, 50, 100] : [0, 30, 60], zeroline: true, zerolinecolor: '#c2c2c2',
        showgrid: true, gridcolor: C.grid, tickfont: { size: compact ? 10 : 12 }
      },
      yaxis3: {
        domain: dom.temp, anchor: 'x', range: [tMin, tMax], nticks: 4,
        showgrid: true, gridcolor: C.grid, zeroline: true, zerolinecolor: '#c2c2c2', tickfont: { size: compact ? 10 : 12 }
      },
      shapes: [
        ...nightShapes(profile.daily, start, end),
        { type: 'line', x0: now, x1: now, y0: 0, y1: 1, xref: 'x', yref: 'paper', line: { color: 'red', dash: 'dash', width: 2 } },
        { type: 'line', xref: 'paper', yref: 'y', x0: 0, x1: 1, y0: ground, y1: ground, line: { color: C.ink2, width: 1 } }
      ],
      bargap: 0,
      showlegend: false,
      dragmode: false,
      hovermode: 'closest',
      annotations
    };
    return { traces, layout, start, end };
  }

  async function render(data, location, model, config) {
    const token = ++renderToken;
    const plot = document.getElementById('plot');
    if (!plot || !F()) return;
    if (window.Plotly && plot.classList && plot.classList.contains('js-plotly-plot')) {
      try { Plotly.purge(plot); } catch (_) {}
    }
    plot.classList.remove('js-plotly-plot');
    plot.innerHTML = '<div id="foglayer-loading" style="padding:24px;color:#666;font:14px -apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif">Loading fog layer…</div>';
    const current = () => {
      const sel = document.getElementById('panelSelect');
      return token === renderToken && (!sel || sel.value === 'fog_layer');
    };

    const lat = +location.lat, lon = +location.lon;
    // Calibrated day labels and measured sunshine are extras: never block the chart on them.
    const calPromise = F().isNear(lat, lon)
      ? F().loadCalibrationData(window.FogModel)
          .then(cal => ({ obs: cal.obs, result: F().computeCalibrated(cal) }))
          .catch(e => { console.warn('Fog layer: calibrated labels unavailable', e); return null; })
      : Promise.resolve(null);

    let profile, cal;
    try {
      [profile, cal] = await Promise.all([loadData(lat, lon), calPromise]);
    } catch (e) {
      console.warn('Fog layer: profile unavailable', e);
      if (current()) plot.innerHTML = '<div style="padding:24px;color:#666">Cloud profile unavailable right now.</div>';
      return;
    }
    if (!current()) return;
    if (!profile || !profile.hourly || !(profile.hourly.time || []).length) {
      plot.innerHTML = '<div style="padding:24px;color:#666">No cloud profile for this location.</div>';
      return;
    }

    const fig = build(profile, cal, location);
    plot.innerHTML = '';
    plot.setAttribute('data-start-time', fig.start);
    plot.setAttribute('data-end-time', fig.end);
    await Plotly.newPlot('plot', fig.traces, fig.layout, { displayModeBar: false, doubleClick: false, scrollZoom: false });
    if (!current()) return;
    // Same rule as the Temperature panel: keep a saved / restored range, else the default view.
    const vp = window.ViewportPreserver;
    const keep = window._savedXRange || (vp && (vp.hasPending() || vp.wasJustApplied()));
    if (!keep && config && config.defaultView && window.WeatherPlot && window.WeatherPlot.adjustViewRange) {
      window.WeatherPlot.adjustViewRange(parseInt(config.defaultView));
    } else if (typeof window.applyActiveView === 'function') {
      window.applyActiveView();
    }
  }

  return { render, build };
})();
