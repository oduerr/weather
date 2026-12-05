// Live station values, shared by the map (root) and the helicopter page (heli/). Only used on the web server (config live:true).
// Swiss stations: MeteoSchweiz 10-minute file (CORS allowed); also refills the hourly values the same way prep_web.py does.
// German stations: Bright Sky current_weather (DWD SYNOP, CORS allowed); latest reading only.
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const it = items[i++]; try { await fn(it); } catch (e) { /* keep build-time value */ } } })); }
const num = v => v === '' || v == null || isNaN(+v) ? null : +v;
const mean = a => a.length ? a.reduce((p, x) => p + x, 0) / a.length : null;

async function liveSMN(s, REF, H) {
  const a = s.id.toLowerCase(), r = await fetch(`https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn/${a}/ogd-smn_${a}_t_now.csv`, { cache: 'no-cache' });
  if (!r.ok) return;
  const L = (await r.text()).trim().split(/\r?\n/), hd = L[0].split(';'), ix = c => hd.indexOf(c);
  const iT = ix('tre200s0'), iR = ix('ure200s0'), iS = ix('sre000z0'), iG = ix('gre000z0'), it = ix('reference_timestamp');
  const rows = L.slice(1).map(l => { const f = l.split(';'), m = /(\d+)\.(\d+)\.(\d+) (\d+):(\d+)/.exec(f[it]); if (!m) return null;
    const g = i => i < 0 ? null : num(f[i]); return { t: Date.UTC(+m[3], m[2] - 1, +m[1], +m[4], +m[5]), T: g(iT), RH: g(iR), sun: g(iS), glob: g(iG) }; }).filter(Boolean).sort((p, q) => p.t - q.t);
  const ok = rows.filter(x => x.T != null || x.RH != null); if (!ok.length) return;
  const last = ok[ok.length - 1];
  if (!s.now || last.t > new Date(s.now.t).getTime()) {
    const w1 = rows.filter(x => x.t > last.t - 3600e3 && x.sun != null);
    s.now = { t: new Date(last.t).toISOString(), T: last.T, RH: last.RH, sun10: last.sun, sun60: w1.length >= 4 ? w1.reduce((p, x) => p + x.sun, 0) : null, live: 'MeteoSchweiz' };
  }
  H.forEach((h, k) => {   // hour k = window (t-1h, t]; only hours that are complete or running
    const tt = REF.getTime() + h * 3600e3; if (tt - 3600e3 >= Date.now()) return;
    const w = rows.filter(x => x.t > tt - 3600e3 && x.t <= tt); if (!w.length) return;
    const sv = w.filter(x => x.sun != null).map(x => x.sun);
    s.obs[k] = { T: w[w.length - 1].T, RH: mean(w.filter(x => x.RH != null).map(x => x.RH)), sun: sv.length >= 4 ? sv.reduce((p, x) => p + x, 0) : null, glob: mean(w.filter(x => x.glob != null).map(x => x.glob)) };
  });
}
async function liveDWD(s) {
  const id = s.id.replace(/^DWD/, ''), r = await fetch(`https://api.brightsky.dev/current_weather?dwd_station_id=${id}`, { cache: 'no-cache' });
  if (!r.ok) return;
  const j = await r.json(), w = j.weather, src = (j.sources || []).find(q => w && q.id === w.source_id);
  if (!w || !src || src.dwd_station_id !== id) return;   // Bright Sky may fall back to a neighbour station: ignore that
  const t = new Date(w.timestamp).getTime(); if (s.now && t <= new Date(s.now.t).getTime()) return;
  s.now = { t: new Date(t).toISOString(), T: w.temperature, RH: w.relative_humidity, sun10: null, sun60: w.sunshine_60 ?? null, live: 'DWD über Bright Sky' };
}
// Update ST in place; returns the newest reading time (ms) or 0.
export async function liveUpdate(ST, REF, H) {
  await pool(ST, 8, s => s.src === 'DWD' ? liveDWD(s) : liveSMN(s, REF, H));
  return Math.max(0, ...ST.map(s => s.now ? new Date(s.now.t).getTime() : 0));
}
export const liveNote = 'Schweizer Stationen direkt bei MeteoSchweiz (Open Data), deutsche Stationen über <a href="https://brightsky.dev/" target="_blank" rel="noopener">Bright Sky</a> (Quelle: Deutscher Wetterdienst, CC BY 4.0)';
