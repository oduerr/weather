// Nebelcheck Bodensee: 2D map to check the ICON-CH1 fog forecast against stations and webcams.
(async () => {
const $ = id => document.getElementById(id);
const D = 'data/', RAD = Math.PI / 180;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 0) => v == null || isNaN(v) ? '–' : v.toFixed(d).replace('.', ',');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// ---------- loading ----------
let done = 0, total = 1;
const prog = () => { const p = Math.round(100 * done / total); $('lbar').firstChild.style.width = p + '%'; $('lmsg').textContent = p + ' %'; };
async function get(f, kind = 'blob') { const r = await fetch(D + f); if (!r.ok) throw new Error(f); const v = await r[kind](); done++; prog(); return v; }
const bmp = b => createImageBitmap(b);
async function pix(blob) {
  const bm = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const cv = document.createElement('canvas'); cv.width = bm.width; cv.height = bm.height; const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bm, 0, 0);
  return { w: bm.width, h: bm.height, d: cx.getImageData(0, 0, bm.width, bm.height).data };
}
total = 12;
const CFG = await fetch(D + 'config.json').then(r => r.ok ? r.json() : {}).catch(() => ({}));   // {cams:'local'|'remote', flug:true}
const REMOTE = CFG.cams === 'remote';
const [meta, LV, ST, CAMS, PL, SHEET] = await Promise.all(['meta.json', 'levels.json', 'stations.json', 'webcams.json', 'places.json', 'camsheet.json'].map(f => get(f, 'json')));
const H = meta.hours, NH = H.length, NX = meta.nx, NY = meta.ny, [BS, BN, BW, BE] = meta.box, REF = new Date(meta.ref_iso);
const LEV = LV.levels;
const [relB, fogB, hB] = await Promise.all([Promise.all(LEV.map(l => get(`relief_${l.id}.jpg`).then(bmp))), get('fogall.png'), get('height.png')]);
// fog top/base per hour (model grid)
const fp = await pix(fogB), NC = NX * NY, FOG = [];
for (let k = 0; k < NH; k++) {
  const top = new Float32Array(NC), base = new Float32Array(NC), flag = new Uint8Array(NC), o = k * 2 * NC;
  for (let i = 0; i < NC; i++) { const a = (o + i) * 4, b = (o + NC + i) * 4; flag[i] = fp.d[a + 2] > 127; top[i] = fp.d[a] * 256 + fp.d[a + 1]; base[i] = fp.d[b] * 256 + fp.d[b + 1]; }
  FOG.push({ top, base, flag });
}
const hp = await pix(hB), HW = hp.w, HH = hp.h, HT = new Float32Array(HW * HH);
for (let i = 0; i < HT.length; i++) HT[i] = (hp.d[i * 4] * 256 + hp.d[i * 4 + 1]) / 2;
done++; prog();
// fog masks per hour, loaded lazily
const fogImg = new Map();
function fogFor(k) {
  if (fogImg.has(k)) return fogImg.get(k);
  const hh = String(H[k]).padStart(2, '0');
  const p = Promise.all(['base', 'core'].map(id => fetch(D + `fog_${id}_${hh}.png`).then(r => r.blob()).then(bmp))).then(a => { fogImg.set(k, a); draw(); return a; });
  fogImg.set(k, p); return p;
}
const camImg = new Map();
const lastImg = c => { let b = null; for (const k of c.img) if (k <= K) b = k; return b; };   // hour -> object URL of the sheet / Säntis panorama
function camUrl(k, c) {   // sheet holding camera c at hour k
  const hh = String(H[k]).padStart(2, '0'), f = c.fmt === 'pano' ? `pano_${hh}_${c.sheet}.jpg` : `cams_${hh}.jpg`;
  if (camImg.has(f)) return camImg.get(f);
  const p = fetch(D + f).then(r => r.ok ? r.blob() : null).then(b => b ? URL.createObjectURL(b) : null);
  camImg.set(f, p); return p;
}
// ---------- geometry ----------
const LON0 = 9.2, KX = Math.cos(47.4 * RAD);
const X = lon => (lon - LON0) * KX;
const view = { cx: X(9.35), cy: 47.55, s: 1 };     // s = pixels per degree latitude
const cv = $('map'), ctx = cv.getContext('2d');
let CW = 0, CH = 0, DPR = 1;
const sx = lon => CW / 2 + (X(lon) - view.cx) * view.s, sy = lat => CH / 2 - (lat - view.cy) * view.s;
const unx = px => (px - CW / 2) / view.s + view.cx, uny = py => view.cy - (py - CH / 2) / view.s;
const lonOf = px => unx(px) / KX + LON0;
function cell(lon, lat) { const i = Math.round((lon - BW) / (BE - BW) * (NX - 1)), j = Math.round((BN - lat) / (BN - BS) * (NY - 1)); return i < 0 || j < 0 || i >= NX || j >= NY ? -1 : j * NX + i; }
function height(lon, lat) { const i = Math.round((lon - BW) / (BE - BW) * (HW - 1)), j = Math.round((BN - lat) / (BN - BS) * (HH - 1)); return i < 0 || j < 0 || i >= HW || j >= HH ? null : HT[j * HW + i]; }
const fogAt = (lon, lat, k) => { const c = cell(lon, lat); if (c < 0 || !FOG[k].flag[c]) return null; return { top: FOG[k].top[c], base: FOG[k].base[c] }; };
// ---------- time ----------
function sunAlt(date, lat, lon) {
  const d = date / 864e5 - 10957.5, g = (357.529 + .98560028 * d) * RAD, L = (280.459 + .98564736 * d + 1.915 * Math.sin(g) + .02 * Math.sin(2 * g)) * RAD, e = (23.439 - 3.6e-7 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L)), ha = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * RAD - ra;
  return Math.asin(Math.sin(lat * RAD) * Math.sin(dec) + Math.cos(lat * RAD) * Math.cos(dec) * Math.cos(ha)) / RAD;
}
const tDate = h => new Date(REF.getTime() + h * 3600e3);
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const loc = h => new Date(tDate(h).getTime() + 3600e3);
const hm = h => `${String(loc(h).getUTCHours()).padStart(2, '0')}:00`;
const dayl = h => { const d = loc(h); return `${WD[d.getUTCDay()]} ${d.getUTCDate()}.${d.getUTCMonth() + 1}.`; };
// sun counts as checkable while the sun is clearly up during the hour ending at h
const sunH = H.map(h => sunAlt(tDate(h - .5), 47.5, 9.3));
const nowH = () => (Date.now() - REF.getTime()) / 3600e3;
let K = clamp(Math.floor(nowH()), 0, NH - 1);
// ---------- categories ----------
function obsCat(o, k) {
  if (!o) return 'none';
  if (o.RH != null && o.RH >= 97) return 'in';
  if (sunH[k] > 3 && o.sun != null) return o.sun >= 10 ? 'sun' : 'ovc';
  return sunH[k] > 3 ? 'none' : 'night';
}
function modCat(s, k) {
  const st = s.model.state[k];
  if (st === 'in') return 'in';
  if (sunH[k] > 3) return s.model.sun[k] >= 10 ? 'sun' : 'ovc';
  return 'night';
}
const COL = { in: '#ffffff', sun: '#ffc23d', ovc: '#6b7680', night: '#23384d' };
function camCat(c, k) { const m = c.model[k]; if (!m) return 'free'; const st = m[0]; if (st === 'in') return 'in'; if (st === 'under') return 'ovc'; return sunH[k] > 0 ? 'sun' : 'night'; }
const camWord = { in: 'in der Wolke', under: 'unter der Wolke', above: 'über dem Nebel', free: 'kein Nebel' };
function agree(s, k) {   // false if cloud yes/no or sun yes/no disagrees (same rules as the score)
  const o = s.obs[k]; if (!o) return null; let n = 0, ok = true;
  if (o.RH != null) { n++; if ((o.RH >= 97) !== (s.model.state[k] === 'in')) ok = false; }
  if (sunH[k] > 3 && o.sun != null) { n++; if ((o.sun >= 10) !== (s.model.sun[k] >= 10)) ok = false; }
  return n ? ok : null;
}
// ---------- layers ----------
const layers = { fog: true, st: true, cam: true, pl: true, pk: true, bad: false };
document.querySelectorAll('.chip').forEach(b => b.onclick = () => { const l = b.dataset.l; layers[l] = !layers[l]; b.setAttribute('aria-pressed', layers[l]); draw(); });
// ---------- drawing ----------
let hits = [];       // clickable marks [x,y,r,kind,obj]
function resize() {
  const r = cv.getBoundingClientRect(); DPR = devicePixelRatio || 1; CW = r.width; CH = r.height;
  cv.width = Math.round(CW * DPR); cv.height = Math.round(CH * DPR); draw(); drawTB();
}
function imgRect(box) { const [s, n, w, e] = box; return [sx(w), sy(n), sx(e) - sx(w), sy(s) - sy(n)]; }
let raf = 0; function draw() { if (!raf) raf = requestAnimationFrame(render); }
function render() {
  raf = 0; ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#1c2a33'; ctx.fillRect(0, 0, CW, CH);
  LEV.forEach((l, i) => { const [x, y, w, h] = imgRect(l.box); if (i === 0 || view.s > 300) ctx.drawImage(relB[i], x, y, w, h); });
  // fog: base level outside the core box, core level inside
  const f = fogImg.get(K);
  if (layers.fog && f && !(f instanceof Promise)) {
    const core = imgRect(LEV[1].box);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, CW, CH); ctx.rect(core[0] + core[2], core[1], -core[2], core[3]); ctx.clip('evenodd');
    ctx.drawImage(f[0], ...imgRect(LEV[0].box)); ctx.restore();
    ctx.drawImage(f[1], ...core);
  } else if (layers.fog) fogFor(K);
  hits = [];
  const occ = [];
  const free = (x, y, w, h) => { for (const r of occ) if (x < r[0] + r[2] && x + w > r[0] && y < r[1] + r[3] && y + h > r[1]) return false; occ.push([x, y, w, h]); return true; };
  // station and webcam marks reserve their space first
  const stv = layers.st ? ST.filter(s => inView(s.lon, s.lat)) : [], cmv = layers.cam ? CAMS.filter(c => inView(c.lon, c.lat)) : [];
  for (const s of stv) occ.push([sx(s.lon) - 8, sy(s.lat) - 8, 16, 16]);
  for (const c of cmv) occ.push([sx(c.lon) - 9, sy(c.lat) - 8, 18, 16]);
  // places and peaks
  const deg = view.s;   // px per degree
  const maxV = deg < 250 ? 0 : deg < 600 ? 1500 : deg < 1500 ? 400 : 0;  // min population for villages
  ctx.textBaseline = 'middle'; let nlab = 0;
  for (const p of PL) {
    const [nm, la, lo, kind, pop, ele] = p;
    if (kind === 'peak') { if (!layers.pk) continue; if (deg < 300 && ele < 2400) continue; if (deg < 700 && ele < 1500) continue; }
    else { if (!layers.pl) continue; if (kind === 'village' && (deg < 250 || pop < maxV && deg < 1500)) continue; if (kind === 'town' && deg < 160 && pop < 30000) continue; }
    if (!inView(lo, la)) continue;
    const x = sx(lo), y = sy(la);
    let txt = nm, font, color = '#13212b';
    if (kind === 'peak') {
      const fa = fogAt(lo, la, K), out = !fa || ele > fa.top;
      txt = `${nm} ${ele}`; font = `${out ? 600 : 400} 12px "IBM Plex Sans Condensed",sans-serif`; color = out ? '#2a1a05' : '#5d6870';
    } else font = kind === 'city' ? '600 16px "IBM Plex Sans",sans-serif' : kind === 'town' ? '600 13.5px "IBM Plex Sans",sans-serif' : '12px "IBM Plex Sans",sans-serif';
    ctx.font = font; const w = ctx.measureText(txt).width, hgt = kind === 'city' ? 18 : 14;
    if (!free(x + 5, y - hgt / 2, w + 4, hgt)) continue;
    if (kind === 'peak') { ctx.fillStyle = color; ctx.beginPath(); ctx.moveTo(x, y - 4); ctx.lineTo(x + 4, y + 3); ctx.lineTo(x - 4, y + 3); ctx.fill(); }
    else { ctx.fillStyle = '#13212b'; ctx.beginPath(); ctx.arc(x, y, kind === 'village' ? 2 : 3, 0, 7); ctx.fill(); }
    ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(255,255,255,.82)'; ctx.lineJoin = 'round'; ctx.strokeText(txt, x + 6, y); ctx.fillStyle = color; ctx.fillText(txt, x + 6, y);
    if (++nlab > 320) break;
  }
  // webcams
  for (const c of cmv) {
    const x = sx(c.lon), y = sy(c.lat), cat = camCat(c, K);
    if (c.dir != null) { ctx.fillStyle = 'rgba(15,26,34,.16)'; ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, 22, (c.dir - 90 - 25) * RAD, (c.dir - 90 + 25) * RAD); ctx.fill(); }
    ctx.fillStyle = COL[cat]; ctx.strokeStyle = sel === c ? '#5fd0e6' : '#0f1a22'; ctx.lineWidth = sel === c ? 3 : 1.5;
    rr(x - 8, y - 6, 16, 12, 3); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#0f1a22'; ctx.beginPath(); ctx.arc(x, y, 3.2, 0, 7); ctx.fill();
    hits.push([x, y, 11, 'cam', c]);
  }
  // stations: left half measured, right half model
  for (const s of stv) {
    const o = obsCat(s.obs[K], K), m = modCat(s, K), a = agree(s, K);
    if (layers.bad && a !== false) continue;
    const x = sx(s.lon), y = sy(s.lat), r = 7;
    ctx.beginPath(); ctx.moveTo(x, y - r); ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2, true); ctx.closePath(); ctx.fillStyle = o === 'none' ? 'rgba(15,26,34,.25)' : COL[o]; ctx.fill();
    ctx.beginPath(); ctx.moveTo(x, y - r); ctx.arc(x, y, r, -Math.PI / 2, Math.PI / 2); ctx.closePath(); ctx.fillStyle = COL[m]; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.lineWidth = a === false ? 2.6 : 1.4; ctx.strokeStyle = a === false ? '#ff5c5c' : sel === s ? '#5fd0e6' : '#0f1a22'; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x, y + r); ctx.lineWidth = 1; ctx.strokeStyle = '#0f1a22'; ctx.stroke();
    hits.push([x, y, 9, 'st', s]);
  }
  // scale bar
  const km = (CW * .18) / view.s * 111.2, nice = [1, 2, 5, 10, 20, 50, 100].find(v => v >= km * .6) || 100, px = nice / 111.2 * view.s;
  $('scale').innerHTML = `${nice} km<i style="width:${px}px"></i>`;
  $('clock').innerHTML = `${dayl(H[K])} ${hm(H[K])} <small>MEZ · Vorhersagestunde +${H[K]}</small>`;
}
function rr(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
function inView(lon, lat) { const x = sx(lon), y = sy(lat); return x > -40 && y > -20 && x < CW + 40 && y < CH + 20; }
// ---------- interaction ----------
const ptr = new Map(); let pinch = 0, moved = false, down = null;
cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]); moved = false; down = [e.clientX, e.clientY]; if (ptr.size === 2) { const [a, b] = [...ptr.values()]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); } });
cv.addEventListener('pointermove', e => {
  const r = cv.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
  if (ptr.has(e.pointerId)) {
    const [px, py] = ptr.get(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]);
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) moved = true;
    if (ptr.size === 2) { const [a, b] = [...ptr.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoomAt(d / pinch, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top); pinch = d; return; }
    view.cx -= (e.clientX - px) / view.s; view.cy += (e.clientY - py) / view.s; draw(); $('tip').style.display = 'none'; return;
  }
  readout(mx, my); hover(mx, my, e.clientX, e.clientY);
});
const up = e => { ptr.delete(e.pointerId); pinch = 0; };
cv.addEventListener('pointerup', e => { up(e); if (!moved) click(e); });
cv.addEventListener('pointercancel', up);
cv.addEventListener('pointerleave', () => $('tip').style.display = 'none');
cv.addEventListener('wheel', e => { e.preventDefault(); const r = cv.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * .0015), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
cv.addEventListener('dblclick', e => { const r = cv.getBoundingClientRect(); zoomAt(2, e.clientX - r.left, e.clientY - r.top); });
function zoomAt(f, mx, my) { const ux = unx(mx), uy = uny(my); view.s = clamp(view.s * f, 120, 20000); view.cx = ux - (mx - CW / 2) / view.s; view.cy = uy + (my - CH / 2) / view.s; draw(); }
$('zin').onclick = () => zoomAt(1.6, CW / 2, CH / 2); $('zout').onclick = () => zoomAt(1 / 1.6, CW / 2, CH / 2);
$('zhome').onclick = () => { home(); draw(); };
if (CFG.flug) { $('zflug').hidden = false; $('zflug').onclick = () => flug(view.cy, view.cx / KX + LON0); }
$('flugX').onclick = () => { const o = $('flugbox'); o.style.display = 'none'; o.querySelector('iframe').src = 'about:blank'; };
addEventListener('keydown', e => { if (e.key === 'Escape' && $('flugbox').style.display === 'flex') $('flugX').click(); });
function home() { view.cx = X(9.3); view.cy = 47.55; view.s = Math.min(CW / (1.25 * KX), CH / .75); }
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === 'ArrowRight') { setK(K + 1); e.preventDefault(); } if (e.key === 'ArrowLeft') { setK(K - 1); e.preventDefault(); }
  if (e.key === '+' || e.key === '=') zoomAt(1.4, CW / 2, CH / 2); if (e.key === '-') zoomAt(1 / 1.4, CW / 2, CH / 2);
  if (e.key === 'Escape') select(null);
});
function nearest(mx, my) { let b = null, bd = 1e9; for (const h of hits) { const d = Math.hypot(h[0] - mx, h[1] - my); if (d < h[2] && d < bd) { bd = d; b = h; } } return b; }
function readout(mx, my) {
  const lon = lonOf(mx), lat = uny(my), z = height(lon, lat), f = fogAt(lon, lat, K);
  $('readout').textContent = `${lat.toFixed(3)}° N ${lon.toFixed(3)}° O · Gelände ${z == null ? '–' : Math.round(z) + ' m'} · ` +
    (f ? `Modell: Nebel ${Math.round(f.base)}–${Math.round(f.top)} m` + (z != null && z > f.top ? ' (Gelände schaut heraus)' : '') : 'Modell: kein Nebel');
}
async function hover(mx, my, cx_, cy_) {
  const h = nearest(mx, my), tip = $('tip'); cv.style.cursor = h ? 'pointer' : '';
  if (!h) { tip.style.display = 'none'; return; }
  tip.innerHTML = h[3] === 'st' ? stTip(h[4]) : camTip(h[4]); tip.style.display = 'block';
  const r = tip.getBoundingClientRect(); tip.style.left = Math.min(cx_ + 14, innerWidth - r.width - 8) + 'px'; tip.style.top = Math.min(cy_ + 14, innerHeight - r.height - 8) + 'px';
  if (h[3] === 'cam' && h[4].img.includes(K)) { const el = tip.querySelector('.ti'); if (el) camInto(el, h[4], K, h[4].fmt === 'pano' ? 280 : 240); }
}
const word = { in: 'in der Wolke', sun: 'Sonne', ovc: 'bedeckt, keine Sonne', night: 'Nacht', none: 'kein Messwert' };
function nowLine(s) {   // latest 10-minute reading at build time
  const n = s.now; if (!n) return '';
  const d = new Date(n.t), l = new Date(d.getTime() + 3600e3), age = Math.round((Date.now() - d) / 60000);
  const hhmm = `${String(l.getUTCHours()).padStart(2, '0')}:${String(l.getUTCMinutes()).padStart(2, '0')}`;
  const ago = age < 90 ? `vor ${age} min` : age < 48 * 60 ? `vor ${Math.round(age / 60)} h` : 'veraltet';
  const st = n.RH != null && n.RH >= 97 ? ' · in der Wolke' : n.sun10 != null && n.sun10 >= 5 ? ' · Sonne' : '';
  return `<span style="color:var(--sun)">Letzte Messung ${hhmm} MEZ</span> <span class="num" style="color:var(--dim)">(${ago}${n.live ? ', live: ' + esc(n.live) : ', Stand der Aufbereitung'})</span><br><span class="num" style="white-space:normal">T ${fmt(n.T, 1)} °C · Feuchte ${fmt(n.RH)} %${n.sun10 != null ? ` · Sonne ${fmt(n.sun10)} von 10 min` : ''}${n.sun60 != null ? `, ${fmt(n.sun60)} min in der letzten Stunde` : ''}${st}</span>`;
}
function stTip(s) {
  const o = s.obs[K], oc = obsCat(o, K), mc = modCat(s, K), a = agree(s, K);
  return `<b>${esc(s.name)}</b> <span class="num" style="color:var(--dim)">${Math.round(s.z)} m · ${esc(s.src)}</span><br>` +
    `<span class="dot" style="background:${oc === 'none' ? 'transparent' : COL[oc]}"></span> gemessen: ${word[oc]}${o ? ` <span class="num">(T ${fmt(o.T, 1)} °C, Feuchte ${fmt(o.RH)} %, Sonne ${o.sun == null ? '–' : Math.round(o.sun) + ' min'})</span>` : ''}<br>` +
    `<span class="dot" style="background:${COL[mc]}"></span> Modell: ${word[mc]} <span class="num">(T ${fmt(s.model.T[K], 1)} °C, Sonne ${Math.round(s.model.sun[K])} min)</span>` + (s.now ? '<br>' + nowLine(s) : '') +
    (a === false ? '<br><b style="color:#ff8080">Abweichung</b>' : a ? '<br>stimmt überein' : '') + '<br><span style="color:var(--dim)">Klick: alle Stunden</span>';
}
function camTip(c) {
  const m = c.model[K];
  return `<b>${esc(c.name)}</b><br><span class="num">${c.z} m</span> · Modell ${hm(H[K])}: <b>${camWord[m[0]]}</b>${m[1] != null ? ` <span class="num">(Nebel ${m[1]}–${m[2]} m)</span>` : ''}` +
    (c.img.includes(K) ? `<div class="ti" style="width:${c.fmt === 'pano' ? 280 : 240}px;height:${c.fmt === 'pano' ? 34 : 160}px;margin-top:6px;border-radius:4px"></div>` : `<br><span style="color:var(--dim)">kein Bild für diese Stunde${H[K] > nowH() ? ' (Zukunft)' : ''}</span>`);
}
async function camInto(el, c, k, w) {
  if (REMOTE) {   // image straight from the operator's server, loaded only now (hover / click)
    const u = c.url && c.url[c.img.indexOf(k)]; if (!u) return;
    const ar = c.fmt === 'pano' ? (c.ah || SHEET.ph) / (c.aw || SHEET.pw) : 2 / 3;
    Object.assign(el.style, { backgroundImage: `url("${u}")`, backgroundSize: c.fmt === 'pano' ? '100% 100%' : 'contain', backgroundPosition: 'center', backgroundRepeat: 'no-repeat', backgroundColor: '#1a242c', aspectRatio: '', width: w + 'px', height: w * ar + 'px' });
    return el;
  }
  const url = await camUrl(k, c); if (!url) return;
  if (c.fmt === 'pano') { const aw = c.aw || SHEET.pw, ah = c.ah || SHEET.ph, sc = w / aw; el.style.backgroundImage = `url(${url})`; el.style.backgroundSize = `${SHEET.pw * sc}px auto`; el.style.backgroundPosition = `0 ${-c.row * SHEET.ph * sc}px`; el.style.aspectRatio = ''; el.style.height = ah * sc + 'px'; el.style.width = w + 'px'; return el; }
  const sc = w / SHEET.tw, col = c.tile % SHEET.nc, row = Math.floor(c.tile / SHEET.nc);
  el.style.backgroundImage = `url(${url})`; el.style.backgroundSize = `${SHEET.nc * SHEET.tw * sc}px auto`;
  el.style.backgroundPosition = `${-col * SHEET.tw * sc}px ${-row * SHEET.th * sc}px`; el.style.height = SHEET.th * sc + 'px';
}
function flug(lat, lon) {   // open the 3D page in an overlay at this place and hour
  const o = $('flugbox'); o.querySelector('iframe').src = `flug/index.html?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&t=${H[K]}`; o.style.display = 'flex';
}
function click(e) { const r = cv.getBoundingClientRect(), h = nearest(e.clientX - r.left, e.clientY - r.top); select(h ? h[4] : null); }
// ---------- panel ----------
let sel = null;
function select(o) {
  sel = o; draw();
  $('overview').style.display = o ? 'none' : ''; $('detail').style.display = o ? 'block' : 'none';
  if (o) renderDetail(); else renderOverview();
  $('panel').scrollTop = 0;
}
function renderDetail() {
  const d = $('detail'), o = sel;
  if (o.model && o.model.state) {     // station
    const rows = H.map((h, k) => { const ob = o.obs[k]; if (!ob && h > nowH() + 1 && k % 3) return ''; const oc = obsCat(ob, k), mc = modCat(o, k), a = agree(o, k), past = h <= nowH();
      return `<tr class="${k === K ? 'cur' : ''}" data-k="${k}"><td class="num">${dayl(h).slice(0, 2)} ${hm(h)}</td><td><span class="dot" style="background:${oc === 'none' ? 'transparent' : COL[oc]}"></span> <span class="num">${ob ? fmt(ob.T, 1) + '°' : past ? '–' : ''}</span></td><td class="num">${ob ? fmt(ob.RH) : past ? '–' : ''}</td><td class="num">${ob && ob.sun != null ? Math.round(ob.sun) : past ? '–' : ''}</td>` +
        `<td><span class="dot" style="background:${COL[mc]}"></span> <span class="num">${fmt(o.model.T[k], 1)}°</span></td><td class="num">${Math.round(o.model.sun[k])}</td><td>${a === false ? '<b style="color:#ff8080">✕</b>' : a ? '✓' : ''}</td></tr>`; }).join('');
    d.innerHTML = `<button class="b" id="back">← Übersicht</button><h2>${esc(o.name)}</h2><p class="num" style="margin:0;color:var(--dim)">${Math.round(o.z)} m ü. M. · ${esc(o.src)} · Modellgelände ${o.model_ground} m</p>${o.now ? `<p style="background:#1a242c;border-radius:6px;padding:8px 10px;margin:8px 0">${nowLine(o)}</p>` : ''}${CFG.flug ? `<p><button class="b" id="dFlug">3D-Flug von hier</button></p>` : ''}
      <p style="font-size:13px;color:#c8d4dc">Gemessen: Temperatur, Feuchte (%), Sonne (Minuten in der Stunde; 0 = keine Sonne, – = kein Messwert, z. B. weil die Station keine Sonne misst). Modell: Temperatur auf Stationshöhe, Sonne. Klick auf eine Zeile wählt die Stunde.</p>
      <table><thead><tr><th>MEZ</th><th>gem. T</th><th>%</th><th>☀</th><th>Mod. T</th><th>☀</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
    if ($('dFlug')) $('dFlug').onclick = () => flug(o.lat, o.lon);
    d.querySelectorAll('tr[data-k]').forEach(tr => tr.onclick = () => setK(+tr.dataset.k));
  } else {                              // webcam
    const m = o.model[K];
    d.innerHTML = `<button class="b" id="back">← Übersicht</button><h2>${esc(o.name)}</h2>
      <p class="num" style="margin:0;color:var(--dim)">${o.z} m ü. M. · ${esc(o.src)}${o.dir != null ? ` · Blick nach ${['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'][Math.round(o.dir / 45) % 8]}` : ''}</p>
      <div class="hours"><button class="b" id="hp" aria-label="Stunde zurück">◀</button><b class="num">${dayl(H[K])} ${hm(H[K])} MEZ</b><button class="b" id="hn" aria-label="Stunde vor">▶</button></div>
      <div id="camBig" class="${o.fmt === 'pano' ? 'pano' : ''}"></div>${o.fmt === 'pano' ? '<p style="font-size:12px;color:var(--dim);margin:2px 0">Panorama: seitlich verschieben</p>' : ''}
      <p>Modell für ${hm(H[K])}: <span class="badge b-${m[0]}">${camWord[m[0]]}</span>${m[1] != null ? ` <span class="num">Nebel ${m[1]}–${m[2]} m, Kamera auf ${o.z} m</span>` : ''}</p>
      <p style="font-size:13px;color:#c8d4dc">Vergleiche: Ist das Bild grau (in der Wolke), sieht die Kamera ein Nebelmeer unter sich (darüber) oder eine graue Decke über sich (darunter)?</p>
      <div style="display:flex;gap:3px;flex-wrap:wrap">${H.map((h, k) => `<button class="b num" data-k="${k}" style="min-height:30px;padding:0 6px;font-size:12px;${k === K ? 'background:var(--sun);color:#221' : ''};${o.img.includes(k) ? '' : 'opacity:.45'}" title="${hm(h)}: ${camWord[o.model[k][0]]}"><span class="dot" style="background:${COL[camCat(o, k)]}"></span> ${hm(h).slice(0, 2)}</button>`).join('')}</div>
      <p><a href="${esc(o.link)}" target="_blank" rel="noopener">Live-Bild bei ${esc(o.src)}</a>${CFG.flug ? ` · <button class="b" id="dFlug">3D-Flug von hier</button>` : ''}</p>`;
    const big = $('camBig');
    const kk = o.img.includes(K) ? K : lastImg(o);
    if (kk != null) (REMOTE ? Promise.resolve(1) : camUrl(kk, o)).then(url => {
      if (!url) return;
      if (kk !== K) big.insertAdjacentHTML('beforebegin', `<p class="num" style="margin:4px 0;color:var(--sun)">Noch kein Bild für ${hm(H[K])}; gezeigt: ${hm(H[kk])}</p>`);
      const el = document.createElement('div'); el.style.borderRadius = '6px'; el.style.backgroundRepeat = 'no-repeat'; big.appendChild(el);
      if (o.fmt === 'pano') { const aw = o.aw || SHEET.pw, ah = o.ah || SHEET.ph, w = Math.max(big.clientWidth, Math.round(aw * Math.min(1, 200 / ah))); camInto(el, o, kk, w).then(() => { big.scrollLeft = (w - big.clientWidth) / 2; }); } else { el.style.width = '100%'; camInto(el, o, kk, big.clientWidth || 360); }
    }); else big.innerHTML = `<div style="padding:30px;text-align:center;background:#1a242c;border-radius:6px;color:var(--dim)">Kein Bild für diese Stunde${H[K] > nowH() ? ': liegt in der Zukunft' : ''}</div>`;
    $('hp').onclick = () => setK(K - 1); $('hn').onclick = () => setK(K + 1); if ($('dFlug')) $('dFlug').onclick = () => flug(o.lat, o.lon);
    d.querySelectorAll('button[data-k]').forEach(b => b.onclick = () => setK(+b.dataset.k));
  }
  $('back').onclick = () => select(null);
}
function stats(k) {
  let c = 0, cn = 0, s = 0, sn = 0;
  for (const st of ST) {
    const o = st.obs[k]; if (!o) continue;
    if (o.RH != null) { cn++; if ((o.RH >= 97) === (st.model.state[k] === 'in')) c++; }
    if (sunH[k] > 3 && o.sun != null) { sn++; if ((o.sun >= 10) === (st.model.sun[k] >= 10)) s++; }
  }
  return { c, cn, s, sn };
}
const STATS = H.map((h, k) => stats(k));
function renderOverview() {
  // Konstanz card
  const kc = cell(9.1758, 47.6603), f = FOG[K], dwd = ST.find(s => s.name === 'Konstanz');
  let clear = null; for (let k = K; k < NH; k++) if (!FOG[k].flag[kc]) { clear = k; break; }
  let back = null; if (clear != null) for (let k = clear; k < NH; k++) if (FOG[k].flag[kc]) { back = k; break; }
  const o = dwd && dwd.obs[K];
  $('kn').innerHTML = `<div><b class="num">${f.flag[kc] ? `${Math.round(f.base[kc])}–${Math.round(f.top[kc])} m` : 'kein Nebel'}</b><span>Nebel laut Modell um ${hm(H[K])}</span></div>` +
    `<div><b class="num">${clear == null ? 'nicht bis ' + hm(H[NH - 1]) : clear === K ? 'jetzt frei' : hm(H[clear])}</b><span>Modell: Konstanz nebelfrei ab${back != null ? `, wieder Nebel ab ${hm(H[back])} (${dayl(H[back]).slice(0, 2)})` : ''}</span></div>` +
    `<div><b class="num">${o && o.sun != null ? Math.round(o.sun) + ' min' : '–'}</b><span>Sonne gemessen (DWD Konstanz), Stunde bis ${hm(H[K])}</span></div>` +
    `<div><b class="num">${o ? fmt(o.T, 1) + ' °C' : '–'}</b><span>Temperatur gemessen; Modell ${dwd ? fmt(dwd.model.T[K], 1) : '–'} °C</span></div>`;
  const st = STATS[K];
  $('scoreH').textContent = `Modell gegen Stationen, ${hm(H[K])} MEZ`;
  const row = (lab, a, n) => `<span>${lab}</span><div class="bar"><i style="width:${n ? 100 * a / n : 0}%"></i></div><span class="num">${n ? `${a} von ${n} (${Math.round(100 * a / n)} %)` : 'keine Messung'}</span>`;
  const all = STATS.reduce((p, q) => ({ c: p.c + q.c, cn: p.cn + q.cn, s: p.s + q.s, sn: p.sn + q.sn }), { c: 0, cn: 0, s: 0, sn: 0 });
  $('score').innerHTML = row('Wolke ja/nein', st.c, st.cn) + row('Sonne ja/nein', st.s, st.sn) + row('bisher, Wolke', all.c, all.cn) + row('bisher, Sonne', all.s, all.sn);
  // webcam wall
  const foggy = c => c.model.some(m => m[0] !== 'free'); const cams = [...CAMS].sort((a, b) => (foggy(b) - foggy(a)) || b.z - a.z);
  $('camN').textContent = `${CAMS.length} Kameras ·`;
  $('cams').innerHTML = cams.map((c, i) => { const m = c.model[K]; return `<button class="cam${c.fmt === 'pano' ? ' pano' : ''}" data-i="${CAMS.indexOf(c)}"><div class="im" data-c="${CAMS.indexOf(c)}"></div><div class="t"><b>${esc(c.name.replace(/ - Blick.*| \/ Blick.*|–.*$/, ''))}</b><span class="num">${c.z} m</span> <span class="badge b-${sunH[K] < 0 && m[0] !== 'in' && m[0] !== 'under' ? 'night' : m[0]}">${camWord[m[0]]}</span></div></button>`; }).join('');
  $('cams').querySelectorAll('.cam').forEach(b => b.onclick = () => { const c = CAMS[+b.dataset.i]; view.cx = X(c.lon); view.cy = c.lat; view.s = Math.max(view.s, 900); select(c); });
  camWall();
}
const wallObs = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { const el = e.target, c = CAMS[+el.dataset.c]; wallObs.unobserve(el); const k = c.img.includes(K) ? K : lastImg(c);
  if (k != null && REMOTE) { el.innerHTML = `<div style="display:grid;place-items:center;height:100%;font-size:12px;color:var(--dim);text-align:center;padding:4px">Bild beim Betreiber (${esc(c.src)})<br>Maus darüber</div>`;
    el.parentElement.addEventListener('mouseenter', () => { el.innerHTML = ''; const w = el.clientWidth; camInto(el, c, k, w); if (k !== K) { el.style.position = 'relative'; el.innerHTML = `<span class="num" style="position:absolute;left:4px;top:4px;background:rgba(15,26,34,.85);padding:1px 6px;border-radius:4px;font-size:11px">Bild ${hm(H[k])}, neuestes</span>`; } }, { once: true }); }
  else if (k != null) { camInto(el, c, k, el.clientWidth); if (k !== K) { el.style.position = 'relative'; el.innerHTML = `<span class="num" style="position:absolute;left:4px;top:4px;background:rgba(15,26,34,.85);padding:1px 6px;border-radius:4px;font-size:11px">Bild ${hm(H[k])}, neuestes</span>`; } }
  else el.innerHTML = `<div style="display:grid;place-items:center;height:100%;font-size:12px;color:var(--dim)">kein Bild</div>`; } }, { root: window.innerWidth > 900 ? $('panel') : null });
function camWall() { $('cams').querySelectorAll('.im').forEach(el => { { const c = CAMS[+el.dataset.c]; el.style.aspectRatio = c.fmt === 'pano' ? `${c.aw || SHEET.pw}/${c.ah || SHEET.ph}` : '3/2'; } wallObs.observe(el); }); }
// ---------- time bar ----------
const tb = $('tb'), tbx = tb.getContext('2d'); let tbG = null;
function drawTB() {
  const r = tb.getBoundingClientRect(), d = devicePixelRatio || 1; tb.width = r.width * d; tb.height = r.height * d; tbx.setTransform(d, 0, 0, d, 0, 0);
  const W = r.width, Hh = r.height, x0 = 6, x1 = W - 6, cw = (x1 - x0) / NH; tbG = { x0, cw };
  tbx.clearRect(0, 0, W, Hh); tbx.font = '11px "IBM Plex Sans Condensed",sans-serif'; tbx.textAlign = 'center'; tbx.textBaseline = 'alphabetic';
  for (let k = 0; k < NH; k++) {
    const x = x0 + k * cw, s = STATS[k];
    tbx.fillStyle = sunH[k] > 0 ? 'rgba(255,194,61,.10)' : 'rgba(0,0,0,.35)'; tbx.fillRect(x + .5, 4, cw - 1, 34);
    // Konstanz fog per hour (model): thin bar at the bottom
    const kc = cell(9.1758, 47.6603); if (FOG[k].flag[kc]) { tbx.fillStyle = '#ffffff'; tbx.fillRect(x + .5, 36, cw - 1, 4); }
    if (s.cn) { const a = s.c / s.cn; tbx.fillStyle = '#c9d6de'; tbx.fillRect(x + cw * .2, 36 - 30 * a, cw * .3, 30 * a); }
    if (s.sn) { const a = s.s / s.sn; tbx.fillStyle = '#ffc23d'; tbx.fillRect(x + cw * .52, 36 - 30 * a, cw * .3, 30 * a); }
    const lh = loc(H[k]).getUTCHours(); if (lh % (cw < 18 ? 3 : 2) === 0) { tbx.fillStyle = '#9fb0bc'; tbx.fillText(lh === 0 ? dayl(H[k]).slice(0, 2) : lh, x + cw / 2, 54); }
  }
  tbx.textAlign = 'right'; tbx.fillStyle = '#9fb0bc'; tbx.fillText(W < 600 ? 'Treffer: Wolke grau, Sonne gelb · Linie: Nebel Konstanz (Modell)' : 'Balken: Treffer Wolke (grau) und Sonne (gelb) · weiße Linie: Nebel über Konstanz laut Modell', x1, 72); tbx.textAlign = 'center';
  const tn = nowH(); if (tn > 0 && tn < NH) { const x = x0 + (tn + .5) * cw; tbx.strokeStyle = '#fff'; tbx.setLineDash([3, 3]); tbx.beginPath(); tbx.moveTo(x, 2); tbx.lineTo(x, 42); tbx.stroke(); tbx.setLineDash([]); tbx.fillStyle = '#fff'; tbx.fillText('jetzt', x, 63); }
  tbx.strokeStyle = '#ffc23d'; tbx.lineWidth = 2; tbx.strokeRect(x0 + K * cw + 1, 2, cw - 2, 40);
}
let tbDrag = false;
const tbSet = e => { const r = tb.getBoundingClientRect(); setK(Math.floor((e.clientX - r.left - tbG.x0) / tbG.cw)); };
tb.addEventListener('pointerdown', e => { tbDrag = true; tb.setPointerCapture(e.pointerId); tbSet(e); });
tb.addEventListener('pointermove', e => { if (tbDrag) tbSet(e); else { const r = tb.getBoundingClientRect(), k = Math.floor((e.clientX - r.left - tbG.x0) / tbG.cw); if (k >= 0 && k < NH) { const s = STATS[k]; tb.title = `${dayl(H[k])} ${hm(H[k])}: Wolke ${s.cn ? Math.round(100 * s.c / s.cn) + ' %' : '–'}, Sonne ${s.sn ? Math.round(100 * s.s / s.sn) + ' %' : '–'} Übereinstimmung`; } } });
tb.addEventListener('pointerup', () => tbDrag = false);
function setK(k) { k = clamp(k, 0, NH - 1); if (k === K) return; K = k; fogFor(K); fogFor(Math.min(K + 1, NH - 1)); draw(); drawTB(); if (sel) renderDetail(); else renderOverview(); }
let playT = 0; $('bPlay').onclick = () => { if (playT) { clearInterval(playT); playT = 0; $('bPlay').textContent = '▶'; return; } $('bPlay').textContent = '❚❚'; playT = setInterval(() => { if (K >= NH - 1) { clearInterval(playT); playT = 0; $('bPlay').textContent = '▶'; } else setK(K + 1); }, 900); };
$('bNow').onclick = () => setK(Math.floor(nowH()));
// ---------- texts ----------
const rl = loc(0);
$('run').textContent = `ICON-CH1 (MeteoSchweiz, 1 km), Kontrolllauf ${rl.getUTCDate()}.${rl.getUTCMonth() + 1}.${rl.getUTCFullYear()} ${String(REF.getUTCHours()).padStart(2, '0')} UTC · Messungen bis ${meta.obs_until ? hm((new Date(meta.obs_until) - REF) / 3600e3) : '–'} MEZ`;
const nimg = CAMS.reduce((a, c) => a + c.img.length, 0);
$('srcBody').innerHTML = `<p><b>Vorhersage:</b> ICON-CH1-EPS, Kontrolllauf, MeteoSchweiz Open Data, Lauf ${esc(meta.ref_iso.replace('T', ' ').slice(0, 16))} UTC. Nebel = unterste zusammenhängende Schicht mit Wolkenwasser &gt; 0,01 g/kg unter 3000 m. Die weiße Fläche liegt dort, wo das Gelände unter der Nebelobergrenze liegt; Berge darüber schauen heraus.</p>
<p><b>Stationen:</b> MeteoSchweiz SwissMetNet und DWD, 10-Minuten-Werte, zu Stunden zusammengefasst.${CFG.live ? ' Die Seite holt die neuesten Werte beim Öffnen und alle 10 Minuten selbst: Schweizer Stationen direkt bei MeteoSchweiz (Open Data), deutsche Stationen über <a href="https://brightsky.dev/" target="_blank" rel="noopener">Bright Sky</a> (Quelle: Deutscher Wetterdienst, CC BY 4.0; nur letzter Wert, Sonne nur an wenigen DWD-Stationen). Klappt der Abruf nicht, gilt der Stand der Aufbereitung.' : ''} In der Wolke = Feuchte ≥ 97 %; Sonne = mindestens 10 Minuten Sonnenschein in der Stunde (nur wenn die Sonne über 3° steht). Modell an der Station: Wolkenwasser und Temperatur auf Stationshöhe, Sonnenscheindauer.</p>
<p><b>Webcams:</b> ${REMOTE ? 'Die Bilder liegen nicht auf diesem Server: Sie werden erst beim Darüberfahren oder Anklicken direkt vom Server des Betreibers geladen. ' : ''}${CAMS.length} Kameras (${['roundshot', 'panomax', 'foto-webcam.eu'].map(s => CAMS.filter(c => c.src === s).length + ' ' + s).join(', ')}), ${nimg} Stundenbilder: <a href="https://www.roundshot.com/" target="_blank" rel="noopener">roundshot</a>, <a href="https://www.panomax.com/" target="_blank" rel="noopener">panomax</a>, <a href="https://www.foto-webcam.eu/" target="_blank" rel="noopener">foto-webcam.eu</a>. Bild zur vollen Stunde MEZ oder die nächste Aufnahme bis 25 Minuten daneben. Modell auf Kamerahöhe aus der nächsten Modellsäule.</p>
<p><b>Karte:</b> Relief aus Terrain Tiles (AWS Open Data, Mapzen), Orte und Gipfel © OpenStreetMap-Mitwirkende (ODbL).</p>
<p style="color:var(--dim)">Gebaut ${esc(LV.built)}. Zeiten in MEZ.</p>`;
// ---------- live station values (web server only, CFG.live) ----------
// Swiss stations: MeteoSchweiz 10-minute file (CORS allowed), also refills the hourly values the same way prep_web.py does.
// German stations: Bright Sky current_weather (DWD SYNOP, CORS allowed), latest reading only.
let liveAt = null;
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const it = items[i++]; try { await fn(it); } catch (e) { /* keep build-time value */ } } })); }
const num = v => v === '' || v == null || isNaN(+v) ? null : +v;
async function liveSMN(s) {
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
  const mean = a => a.length ? a.reduce((p, x) => p + x, 0) / a.length : null;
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
  const j = await r.json(), w = j.weather, src = (j.sources || []).find(q => q.id === w.source_id);
  if (!w || !src || src.dwd_station_id !== id) return;   // Bright Sky may fall back to a neighbour station: ignore that
  const t = new Date(w.timestamp).getTime(); if (s.now && t <= new Date(s.now.t).getTime()) return;
  s.now = { t: new Date(t).toISOString(), T: w.temperature, RH: w.relative_humidity, sun10: null, sun60: w.sunshine_60 ?? null, live: 'DWD über Bright Sky' };
}
async function live() {
  await pool(ST, 8, s => s.src === 'DWD' ? liveDWD(s) : liveSMN(s));
  liveAt = new Date();
  H.forEach((h, k) => STATS[k] = stats(k));
  const last = Math.max(...ST.map(s => s.now ? new Date(s.now.t).getTime() : 0));
  const l = new Date(last + 3600e3), two = v => String(v).padStart(2, '0');
  $('run').textContent = $('run').textContent.replace(/Messungen .*$/, `Messungen live, neueste ${two(l.getUTCHours())}:${two(l.getUTCMinutes())} MEZ`);
  draw(); drawTB(); if (sel) renderDetail(); else renderOverview();
}
// ---------- start ----------
addEventListener('resize', resize);
await fogFor(K);
$('load').style.display = 'none';
resize(); home(); draw(); renderOverview();
if (CFG.live) { live(); setInterval(live, 10 * 60e3); }
H.forEach((h, k) => setTimeout(() => fogFor(k), 400 + 120 * k));
window.__dbg = { view, setK, select, CAMS, ST, get K() { return K; }, zoomAt };
})();
