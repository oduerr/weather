// Hochnebelflug Konstanz: ICON-CH1 fog over Lake Constance and the Alps, flown through with a helicopter.
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';
const $ = id => document.getElementById(id);
const D = 'data/';
const RAD = Math.PI / 180;
const LON0 = 9.1758, LAT0 = 47.6603, MX = 111320 * Math.cos(LAT0 * RAD), MY = 111180;
const toXZ = (lon, lat) => [(lon - LON0) * MX, -(lat - LAT0) * MY];
const toLL = (x, z) => [x / MX + LON0, LAT0 - z / MY];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v, d = 0) => v == null || isNaN(v) ? '–' : v.toFixed(d);

// ---------------- loading ----------------
let done = 0, total = 1;
const prog = () => { const p = Math.round(100 * done / total); $('bar').firstChild.style.width = p + '%'; $('lmsg').textContent = p + ' %'; };
async function get(url, kind = 'blob') { const r = await fetch(D + url); if (!r.ok) throw new Error(url + ' ' + r.status); const v = await r[kind](); done++; prog(); return v; }
async function pix(blob) {
  const bm = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(bm.width, bm.height) : Object.assign(document.createElement('canvas'), { width: bm.width, height: bm.height });
  const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(bm, 0, 0);
  return { w: bm.width, h: bm.height, d: cx.getImageData(0, 0, bm.width, bm.height).data };
}
const meta = await get('meta.json', 'json');
const H = meta.hours, NH = H.length, NX = meta.nx, NY = meta.ny, NZ = meta.nz, ZK = meta.zk, ZT = meta.zt;
const [BS, BN, BW, BE] = meta.box;
const REF = new Date(meta.ref_iso);
total = 9 + NH * 2 + 5;
const [Kj, STj, terrB, texB, DTj, dterrB, dtexB, ...fogB] = await Promise.all([get('konstanz.json', 'json'), get('stations.json', 'json'), get(meta.terrain.file), get(meta.terrain.tex), get('terrain_d.json', 'json'), get('terrain_d.png'), get('terrain_d_tex.jpg'),
  ...H.map(h => get(`fog_${String(h).padStart(2, '0')}.png`)), ...H.map(h => get(`surf_${String(h).padStart(2, '0')}.png`))]);
const surfB = fogB.splice(NH);
const ST = STj;

// fog layer (top/base per grid cell) for every hour
const FOG = [], SURF = [];
for (let k = 0; k < NH; k++) {
  const p = await pix(fogB[k]), n = NX * NY, top = new Float32Array(n), base = new Float32Array(n), flag = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const a = i * 4, b = (i + n) * 4; flag[i] = p.d[a + 2] > 127; top[i] = p.d[a] * 256 + p.d[a + 1]; base[i] = p.d[b] * 256 + p.d[b + 1]; }
  FOG.push({ top, base, flag });
  const s = await pix(surfB[k]), t2 = new Float32Array(n), vis = new Float32Array(n), sun = new Float32Array(n), clcl = new Uint8Array(n), clcm = new Uint8Array(n), clct = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const a = i * 4, b = (i + n) * 4; t2[i] = s.d[a] / 4 - 30; vis[i] = 10 ** (s.d[a + 1] * 5 / 255); sun[i] = s.d[a + 2] / 4; clcl[i] = s.d[b] / 2.55; clcm[i] = s.d[b + 1] / 2.55; clct[i] = s.d[b + 2] / 2.55; }
  SURF.push({ t2, vis, sun, clcl, clcm, clct });
}
// QC volumes and T profiles: fetched in the background, decoded on demand
const qcBlob = new Array(NH), tpBlob = new Array(NH), QC = new Map(), TP = new Map();
const hh = k => String(H[k]).padStart(2, '0');
async function qcVol(k) {
  if (QC.has(k)) return QC.get(k);
  if (!qcBlob[k]) qcBlob[k] = await (await fetch(D + `qc_${hh(k)}.png`)).blob();
  const p = await pix(qcBlob[k]), a = new Uint8Array(NX * NY * NZ);
  for (let i = 0; i < a.length; i++) a[i] = p.d[i * 4];
  QC.set(k, a); if (QC.size > 8) QC.delete(QC.keys().next().value);
  return a;
}
async function tProf(k) {
  if (TP.has(k)) return TP.get(k);
  if (!tpBlob[k]) tpBlob[k] = await (await fetch(D + `tp_${hh(k)}.png`)).blob();
  const p = await pix(tpBlob[k]), a = new Float32Array(p.w * p.h);
  for (let i = 0; i < a.length; i++) a[i] = p.d[i * 4] ? p.d[i * 4] / 4 - 30 : NaN;
  const r = { w: p.w, ny: p.h / ZT.length, a }; TP.set(k, r); return r;
}

// terrain heights
const tp_ = await pix(terrB), TW = tp_.w, TH = tp_.h, HT = new Float32Array(TW * TH);
for (let i = 0; i < HT.length; i++) HT[i] = (tp_.d[i * 4] * 256 + tp_.d[i * 4 + 1]) * meta.terrain.scale;
done++; prog();
const dp_ = await pix(dterrB), [DS, DN, DWL, DEL] = DTj.box, DW = dp_.w, DH = dp_.h, HD = new Float32Array(DW * DH);
for (let i = 0; i < HD.length; i++) HD[i] = (dp_.d[i * 4] * 256 + dp_.d[i * 4 + 1]) / 2;
done++; prog();
function terrD(lon, lat) {
  const fx = (lon - DWL) / (DEL - DWL) * (DW - 1), fy = (DN - lat) / (DN - DS) * (DH - 1);
  if (fx < 0 || fy < 0 || fx > DW - 1.001 || fy > DH - 1.001) return null;
  const i = fx | 0, j = fy | 0, u = fx - i, v = fy - j, o = j * DW + i;
  return (HD[o] * (1 - u) + HD[o + 1] * u) * (1 - v) + (HD[o + DW] * (1 - u) + HD[o + DW + 1] * u) * v;
}
function terr(x, z) {
  const [lon, lat] = toLL(x, z); const hd = terrD(lon, lat); if (hd != null) return hd;
  const fx = clamp((lon - BW) / (BE - BW) * (TW - 1), 0, TW - 1.001), fy = clamp((BN - lat) / (BN - BS) * (TH - 1), 0, TH - 1.001);
  const i = fx | 0, j = fy | 0, u = fx - i, v = fy - j, o = j * TW + i;
  return (HT[o] * (1 - u) + HT[o + 1] * u) * (1 - v) + (HT[o + TW] * (1 - u) + HT[o + TW + 1] * u) * v;
}
function cell(x, z) { // nearest web-grid cell
  const [lon, lat] = toLL(x, z);
  const i = Math.round((lon - BW) / (BE - BW) * (NX - 1)), j = Math.round((BN - lat) / (BN - BS) * (NY - 1));
  return i < 0 || j < 0 || i >= NX || j >= NY ? -1 : j * NX + i;
}

// ---------------- renderer, scene ----------------
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
const DPR = Math.min(devicePixelRatio || 1, 1.5);
renderer.setPixelRatio(DPR);
renderer.autoClear = false;
const scene = new THREE.Scene(), overlay = new THREE.Scene();
const cam = new THREE.PerspectiveCamera(60, 1, 3, 400000);
const haze = new THREE.FogExp2(0x9fb8cc, 1 / 140000); scene.fog = haze;

// terrain mesh
const S = innerWidth < 820 ? 4 : 2, GW = Math.floor((TW - 1) / S) + 1, GH = Math.floor((TH - 1) / S) + 1;
const pos = new Float32Array(GW * GH * 3), uv = new Float32Array(GW * GH * 2);
for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
  const ti = i * S, tj = j * S, lon = BW + (BE - BW) * ti / (TW - 1), lat = BN - (BN - BS) * tj / (TH - 1), [x, z] = toXZ(lon, lat), o = j * GW + i;
  const inD = Math.min(lon - DWL, DEL - lon) * MX, inN = Math.min(lat - DS, DN - lat) * MY, wD = clamp(Math.min(inD, inN) / 800, 0, 1);
  pos[o * 3] = x; pos[o * 3 + 1] = HT[tj * TW + ti] - 80 * wD; pos[o * 3 + 2] = z; uv[o * 2] = ti / (TW - 1); uv[o * 2 + 1] = 1 - tj / (TH - 1);
}
const idx = new Uint32Array((GW - 1) * (GH - 1) * 6); let q = 0;
for (let j = 0; j < GH - 1; j++) for (let i = 0; i < GW - 1; i++) { const a = j * GW + i, b = a + 1, c = a + GW, d = c + 1; idx.set([a, c, b, b, c, d], q); q += 6; }
const tg = new THREE.BufferGeometry(); tg.setAttribute('position', new THREE.BufferAttribute(pos, 3)); tg.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); tg.setIndex(new THREE.BufferAttribute(idx, 1)); tg.computeVertexNormals();
const tex = new THREE.Texture(await createImageBitmap(texB, { imageOrientation: 'flipY' })); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.needsUpdate = true;
function terrMaterial(map) {
const terrMat = new THREE.MeshLambertMaterial({ map });
terrMat.onBeforeCompile = sh => {
  for (const k of ['ta', 'tb', 'fmix', 'geo', 'g0', 'grid']) sh.uniforms[k] = fogU[k];
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <fog_vertex>', '#include <fog_vertex>\nvW=(modelMatrix*vec4(transformed,1.)).xyz;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
    varying vec3 vW; uniform sampler2D ta,tb; uniform float fmix; uniform vec4 geo,g0; uniform vec3 grid;`)
    .replace('#include <aomap_fragment>', `#include <aomap_fragment>
    { float lon=vW.x/g0.x+g0.z, lat=g0.w-vW.z/g0.y; vec2 f=vec2((lon-geo.x)/geo.y,(geo.z-lat)/geo.w), h=(f*(grid.xy-1.)+.5)/grid.xy;
      float top=mix(texture2D(ta,h).r,texture2D(tb,h).r,fmix); float sh=smoothstep(top-30.,top+30.,vW.y);
      sh=max(sh,1.-smoothstep(150.,400.,top));      // no fog here (top ~ 0)
      reflectedLight.directDiffuse*=sh; reflectedLight.indirectDiffuse*=mix(.55,1.,sh); }`);
};
return terrMat; }
const terrain = new THREE.Mesh(tg, terrMaterial(tex));
{ // detail mesh
  const S2 = innerWidth < 820 ? 4 : 2, gw = Math.floor((DW - 1) / S2) + 1, gh = Math.floor((DH - 1) / S2) + 1, p2 = new Float32Array(gw * gh * 3), u2 = new Float32Array(gw * gh * 2);
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const ti = i * S2, tj = j * S2, lon = DWL + (DEL - DWL) * ti / (DW - 1), lat = DN - (DN - DS) * tj / (DH - 1), [x, z] = toXZ(lon, lat), o = j * gw + i;
    p2[o * 3] = x; p2[o * 3 + 1] = HD[tj * DW + ti]; p2[o * 3 + 2] = z; u2[o * 2] = ti / (DW - 1); u2[o * 2 + 1] = 1 - tj / (DH - 1);
  }
  const i2 = new Uint32Array((gw - 1) * (gh - 1) * 6); let q2 = 0;
  for (let j = 0; j < gh - 1; j++) for (let i = 0; i < gw - 1; i++) { const a = j * gw + i, b = a + 1, c = a + gw, d = c + 1; i2.set([a, c, b, b, c, d], q2); q2 += 6; }
  const g2 = new THREE.BufferGeometry(); g2.setAttribute('position', new THREE.BufferAttribute(p2, 3)); g2.setAttribute('uv', new THREE.BufferAttribute(u2, 2)); g2.setIndex(new THREE.BufferAttribute(i2, 1)); g2.computeVertexNormals();
  const t2 = new THREE.Texture(await createImageBitmap(dtexB, { imageOrientation: 'flipY' })); t2.colorSpace = THREE.SRGBColorSpace; t2.anisotropy = 8; t2.needsUpdate = true;
  scene.add(new THREE.Mesh(g2, terrMaterial(t2)));
}
scene.add(terrain);
const sunL = new THREE.DirectionalLight(0xffffff, 2.4), hemi = new THREE.HemisphereLight(0xbcd3e6, 0x50463c, 0.8);
scene.add(sunL, sunL.target, hemi);

// sky
const skyU = { sunDir: { value: new THREE.Vector3(0, 1, 0) }, zen: { value: new THREE.Color() }, hor: { value: new THREE.Color() }, sunK: { value: 1 } };
const sky = new THREE.Mesh(new THREE.SphereGeometry(300000, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false, uniforms: skyU,
  vertexShader: `varying vec3 vd; void main(){ vd=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform vec3 sunDir,zen,hor; uniform float sunK; varying vec3 vd;
    void main(){ vec3 d=normalize(vd); float h=max(d.y,0.); vec3 c=mix(hor,zen,pow(h,.45)); if(d.y<0.) c=hor*.8;
      float s=max(dot(d,sunDir),0.); c+=sunK*(vec3(1.,.9,.7)*pow(s,900.)*4.+vec3(1.,.75,.45)*pow(s,10.)*.25); gl_FragColor=vec4(c,1.); }`
}));
sky.renderOrder = -1; scene.add(sky);

// render targets
const sceneRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType) });
const fogRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
let FOGSCALE = 0.6;
// fog volume textures
function vol() { const t = new THREE.Data3DTexture(new Uint8Array(NX * NY * NZ), NX, NY, NZ); t.format = THREE.RedFormat; t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true; return t; }
function top2d() { const t = new THREE.DataTexture(new Uint16Array(NX * NY), NX, NY, THREE.RedFormat, THREE.HalfFloatType); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; }
const topHalf = FOG.map(f => { const a = new Uint16Array(f.top.length); for (let i = 0; i < a.length; i++) a[i] = THREE.DataUtils.toHalfFloat(f.flag[i] ? f.top[i] : 0); return a; });
const fogU = {
  qa: { value: vol() }, qb: { value: vol() }, ta: { value: top2d() }, tb: { value: top2d() }, fmix: { value: 0 }, depth: { value: sceneRT.depthTexture },
  invPV: { value: new THREE.Matrix4() }, camP: { value: new THREE.Vector3() }, camF: { value: new THREE.Vector3() }, near: { value: cam.near }, far: { value: cam.far },
  bmin: { value: new THREE.Vector3(toXZ(BW, 0)[0], ZK[0], toXZ(0, BN)[1]) }, bmax: { value: new THREE.Vector3(toXZ(BE, 0)[0], ZK[NZ - 1], toXZ(0, BS)[1]) },
  geo: { value: new THREE.Vector4(BW, BE - BW, BN, BN - BS) }, g0: { value: new THREE.Vector4(MX, MY, LON0, LAT0) }, grid: { value: new THREE.Vector3(NX, NY, NZ) },
  zr: { value: new THREE.Vector2(ZK[0], ZK[1] - ZK[0]) }, qscale: { value: meta.qscale }, sunC: { value: new THREE.Color() }, ambC: { value: new THREE.Color() }, frame: { value: 0 }, time: { value: 0 }, sunD: { value: new THREE.Vector3(0, 1, 0) }
};
const quad = new THREE.BufferGeometry(); quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const fogMat = new THREE.ShaderMaterial({
  uniforms: fogU, depthTest: false, depthWrite: false,
  vertexShader: `varying vec2 vUv; void main(){ vUv=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }`,
  fragmentShader: `#include <packing>
    uniform highp sampler3D qa,qb; uniform sampler2D ta,tb,depth; uniform float fmix,near,far,qscale,frame,time; uniform vec3 sunD;
    uniform mat4 invPV; uniform vec3 camP,camF,bmin,bmax,grid; uniform vec4 geo,g0; uniform vec2 zr; uniform vec3 sunC,ambC; varying vec2 vUv;
    vec2 hz(vec3 p){ float lon=p.x/g0.x+g0.z, lat=g0.w-p.z/g0.y; vec2 f=vec2((lon-geo.x)/geo.y,(geo.z-lat)/geo.w); return (f*(grid.xy-1.)+.5)/grid.xy; }
    float hash(vec2 p){ return fract(sin(dot(p+frame*vec2(.37,.71),vec2(12.9898,78.233)))*43758.5453); }
    float h3(vec3 p){ p=fract(p*.3183099+.1); p*=17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
    float vn(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.-2.*f);
      return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
                 mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
    float fbm(vec3 p){ return .55*vn(p)+.3*vn(p*2.31)+.15*vn(p*5.13); }
    float topAt(vec2 h){ return mix(texture2D(ta,h).r,texture2D(tb,h).r,fmix); }
    void main(){
      vec4 w=invPV*vec4(vUv*2.-1.,1.,1.); w/=w.w; vec3 dir=normalize(w.xyz-camP);
      float d=texture2D(depth,vUv).r; float tmax=1e9;
      if(d<1.){ float vz=perspectiveDepthToViewZ(d,near,far); tmax=-vz/max(dot(dir,camF),1e-4); }
      vec3 inv=1./dir, a=(bmin-camP)*inv, b=(bmax-camP)*inv, lo=min(a,b), hi=max(a,b);
      float tn=max(max(lo.x,lo.y),max(lo.z,0.)), tf=min(min(min(hi.x,hi.y),hi.z),min(tmax,120000.));
      if(tf<=tn){ gl_FragColor=vec4(0.); return; }
      const int N=96; float k=3.4, E=exp(k)-1., span=tf-tn, jit=hash(gl_FragCoord.xy), T=1., tp=tn; vec3 col=vec3(0.);
      vec2 cs=vec2(geo.y*g0.x/(grid.x-1.), geo.w*g0.y/(grid.y-1.)); vec2 tx=1./grid.xy;
      for(int i=1;i<=N;i++){
        float t=tn+span*(exp(k*(float(i)-jit)/float(N))-1.)/E; if(i==N) t=tf;
        float ds=t-tp; vec3 p=camP+dir*(.5*(t+tp)); tp=t;
        vec2 h=hz(p); float wz=((p.y-zr.x)/zr.y+.5)/grid.z;
        float v=mix(texture(qa,vec3(h,wz)).r,texture(qb,vec3(h,wz)).r,fmix);
        if(v>.002){
          vec3 np=vec3(p.x/900.,p.y/220.,p.z/900.)+vec3(time*.012,0.,time*.008);
          float n=fbm(np), n2=vn(np*1.7+3.1);
          vec2 hw=h+(vec2(n,n2)-.5)*1.1*tx;                       // warp: breaks up the 0.8 km grid
          v=mix(texture(qa,vec3(hw,wz)).r,texture(qb,vec3(hw,wz)).r,fmix);
          float top=topAt(hw), dz=top-p.y;
          float edge=top>0. ? smoothstep(-10.,140.,dz+(n-.5)*220.) : 1.;   // billowy upper surface
          float qc=v*v*qscale*edge*(.55+.9*n), lwc=qc*1250., beta=.1447*pow(max(lwc,0.),.88), tr=exp(-beta*ds);
          float gx=(topAt(hw+vec2(tx.x,0.))-topAt(hw-vec2(tx.x,0.)))/(2.*cs.x), gz=(topAt(hw+vec2(0.,tx.y))-topAt(hw-vec2(0.,tx.y)))/(2.*cs.y);
          vec3 nr=normalize(vec3(-gx*4.-(n-.5)*.9,1.,-gz*4.-(n2-.5)*.9));
          float lam=clamp((dot(nr,sunD)+.45)/1.45,0.,1.);
          float lit=top>0. ? exp(-max(dz,0.)/90.) : .5;            // light reaching into the layer from above
          vec3 c=ambC*(.5+.5*lit)*(.9+.2*n)+sunC*lit*lam*1.6;
          col+=T*(1.-tr)*c; T*=tr; if(T<.01) break;
        }
      }
      gl_FragColor=vec4(col,1.-T);
    }`
});
const fogScene = new THREE.Scene(); fogScene.add(new THREE.Mesh(quad, fogMat));
const compMat = new THREE.ShaderMaterial({ uniforms: { t: { value: fogRT.texture } }, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  vertexShader: `varying vec2 vUv; void main(){ vUv=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }`,
  fragmentShader: `uniform sampler2D t; varying vec2 vUv; void main(){ gl_FragColor=texture2D(t,vUv); }` });
const compScene = new THREE.Scene(); compScene.add(new THREE.Mesh(quad, compMat));
const copyMat = new THREE.ShaderMaterial({ uniforms: { t: { value: sceneRT.texture } }, depthTest: false, depthWrite: false,
  vertexShader: `varying vec2 vUv; void main(){ vUv=position.xy*.5+.5; gl_Position=vec4(position.xy,0.,1.); }`,
  fragmentShader: `uniform sampler2D t; varying vec2 vUv; void main(){ gl_FragColor=texture2D(t,vUv);
#include <colorspace_fragment>
}` });
const copyScene = new THREE.Scene(); copyScene.add(new THREE.Mesh(quad, copyMat));

// ---------------- helicopter ----------------
const heli = new THREE.Group();
{
  const red = new THREE.MeshLambertMaterial({ color: 0xd8342c }), dark = new THREE.MeshLambertMaterial({ color: 0x222831 }), glass = new THREE.MeshLambertMaterial({ color: 0x9ad0e8 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(2.2, 20, 14), red); body.scale.set(1, .9, 1.9); heli.add(body);
  const win = new THREE.Mesh(new THREE.SphereGeometry(1.7, 16, 10), glass); win.position.set(0, .5, -2.3); win.scale.set(1, .8, 1); heli.add(win);
  const boom = new THREE.Mesh(new THREE.CylinderGeometry(.45, .25, 7, 8), red); boom.rotation.x = Math.PI / 2; boom.position.set(0, .4, 6.5); heli.add(boom);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(.2, 2.2, 1.2), red); fin.position.set(0, 1.4, 9.8); heli.add(fin);
  for (const s of [-1, 1]) { const sk = new THREE.Mesh(new THREE.BoxGeometry(.2, .2, 5), dark); sk.position.set(1.6 * s, -2.3, 0); heli.add(sk); }
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(.15, .15, .9, 6), dark); mast.position.y = 2.3; heli.add(mast);
  const rotor = new THREE.Group(); rotor.position.y = 2.75; heli.add(rotor); heli.userData.rotor = rotor;
  for (let i = 0; i < 2; i++) { const bl = new THREE.Mesh(new THREE.BoxGeometry(14, .08, .5), dark); bl.rotation.y = i * Math.PI / 2; rotor.add(bl); }
}
overlay.add(heli);
const ovLight = new THREE.HemisphereLight(0xffffff, 0x666666, 2.2); overlay.add(ovLight);

// ---------------- labels & station pins ----------------
function textSprite(txt, size = 26, color = '#fff') {
  const cv = document.createElement('canvas'), cx = cv.getContext('2d'); cx.font = `600 ${size}px "IBM Plex Sans Condensed", sans-serif`;
  const w = Math.ceil(cx.measureText(txt).width) + 16; cv.width = w; cv.height = size + 14;
  cx.font = `600 ${size}px "IBM Plex Sans Condensed", sans-serif`; cx.textBaseline = 'middle'; cx.lineWidth = 5; cx.strokeStyle = 'rgba(0,0,0,.75)'; cx.strokeText(txt, 8, cv.height / 2); cx.fillStyle = color; cx.fillText(txt, 8, cv.height / 2);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, sizeAttenuation: false, fog: false })); s.userData.asp = w / cv.height; s.center.set(0, 0); s.renderOrder = 10; return s;
}
const PLACES = [['Konstanz', 9.1758, 47.6603, 1], ['Säntis', 9.3434, 47.2494, 1], ['Chäserrugg', 9.3125, 47.1547, 1], ['Hörnli', 8.9415, 47.3709, 0], ['St. Gallen', 9.3767, 47.4245, 0],
  ['Friedrichshafen', 9.4797, 47.6500, 0], ['Bregenz', 9.7471, 47.5031, 0], ['Pfänder', 9.7845, 47.5086, 0], ['Hoher Kasten', 9.4847, 47.2833, 0], ['Zürich', 8.5417, 47.3769, 0],
  ['Uetliberg', 8.4917, 47.3497, 0], ['Rigi', 8.4850, 47.0567, 0], ['Glärnisch', 8.9983, 46.9983, 0], ['Tödi', 8.9150, 46.8111, 1], ['Hohentwiel', 8.8183, 47.7647, 0], ['Weinfelden', 9.1072, 47.5672, 0],
  ['Schaffhausen', 8.6350, 47.6970, 0], ['Winterthur', 8.7241, 47.4995, 0], ['Speer', 9.1250, 47.1950, 0], ['Piz Buin', 10.1194, 46.8436, 0], ['Ravensburg', 9.6110, 47.7815, 0], ['Eggberge', 8.6575, 46.8860, 1], ['Altdorf UR', 8.6440, 46.8805, 0]];
const labels = PLACES.map(([n, lon, lat, big]) => { const s = textSprite(n, big ? 30 : 24); const [x, z] = toXZ(lon, lat); s.position.set(x, terr(x, z) + 40, z); s.userData.big = big; overlay.add(s); return s; });
const PINC = { in: '#dfe6ea', under: '#56636c', free: '#ffb547', night: '#2b4a63', none: '#000' };
const pinTex = {};
function pinTexture(o, m) {
  const key = o + m; if (pinTex[key]) return pinTex[key];
  const cv = document.createElement('canvas'); cv.width = cv.height = 48; const cx = cv.getContext('2d');
  if (m === 'in') { cx.beginPath(); cx.arc(24, 24, 21, 0, 7); cx.lineWidth = 5; cx.strokeStyle = '#5fd0e6'; cx.stroke(); }
  cx.beginPath(); cx.arc(24, 24, 13, 0, 7); cx.fillStyle = o === 'none' ? 'rgba(0,0,0,.35)' : PINC[o]; cx.fill(); cx.lineWidth = 2; cx.strokeStyle = 'rgba(0,0,0,.8)'; cx.stroke();
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return pinTex[key] = t;
}
const pins = ST.map(s => {
  const [x, z] = toXZ(s.lon, s.lat); const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: pinTexture('none', ''), depthTest: true, sizeAttenuation: false, fog: false }));
  sp.position.set(x, Math.max(s.z, terr(x, z)) + 8, z); sp.scale.set(.022, .022, 1); sp.userData.s = s; sp.renderOrder = 5; overlay.add(sp); return sp;
});

// ---------------- time, sun ----------------
function sunPos(date, lat, lon) {
  const d = date / 864e5 - 10957.5, g = (357.529 + .98560028 * d) * RAD, L = (280.459 + .98564736 * d + 1.915 * Math.sin(g) + .02 * Math.sin(2 * g)) * RAD, e = (23.439 - 3.6e-7 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L)), lst = ((18.697374558 + 24.06570982441908 * d) * 15 + lon) * RAD, ha = lst - ra;
  const alt = Math.asin(Math.sin(lat * RAD) * Math.sin(dec) + Math.cos(lat * RAD) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(lat * RAD) - Math.sin(lat * RAD) * Math.cos(ha));
  return { alt, az };
}
const tDate = t => new Date(REF.getTime() + t * 3600e3);
const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const mez = (t, long = true) => { const d = new Date(tDate(t).getTime() + 3600e3); const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; return long ? `${WD[d.getUTCDay()]} ${d.getUTCDate()}.${d.getUTCMonth() + 1}. ${hm}` : hm; };
const sunAltH = H.map(h => sunPos(tDate(h), 47.5, 9.2).alt / RAD);
const nowH = () => (Date.now() - REF.getTime()) / 3600e3;
const QP = new URLSearchParams(location.search);   // ?lat=&lon=&t= (t = forecast hour), set by the 2D page
let T = clamp(QP.has('t') ? +QP.get('t') : nowH(), 0, H[NH - 1]);
let curA = -1, curB = -1, loadingTex = false;
async function syncTex() {
  if (loadingTex) return; const A = Math.floor(T), B = Math.min(A + 1, NH - 1);
  if (A === curA && B === curB) return; loadingTex = true;
  try {
    const [va, vb] = await Promise.all([qcVol(A), qcVol(B)]);
    fogU.qa.value.image.data = va; fogU.qa.value.needsUpdate = true; fogU.qb.value.image.data = vb; fogU.qb.value.needsUpdate = true;
    fogU.ta.value.image.data = topHalf[A]; fogU.ta.value.needsUpdate = true; fogU.tb.value.image.data = topHalf[B]; fogU.tb.value.needsUpdate = true;
    curA = A; curB = B; qcVol(Math.min(B + 1, NH - 1)); tProf(A);
  } finally { loadingTex = false; }
}
function setT(t) { T = clamp(t, 0, H[NH - 1]); $('time').value = T; syncTex(); dirty.tl = dirty.st = true; }
function updateSun() {
  const sp = sunPos(tDate(T), 47.5, 9.2), dir = new THREE.Vector3(Math.sin(sp.az) * Math.cos(sp.alt), Math.sin(sp.alt), -Math.cos(sp.az) * Math.cos(sp.alt));
  const el = sp.alt / RAD, day = clamp((el + 6) / 14, 0, 1), low = clamp(1 - el / 12, 0, 1) * day;
  sunL.position.copy(dir).multiplyScalar(100000).add(cam.position); sunL.target.position.copy(cam.position);
  sunL.intensity = 2.6 * clamp(el / 8, 0, 1); sunL.color.setRGB(1, 1 - .35 * low, 1 - .6 * low);
  hemi.intensity = .25 + .65 * day; hemi.color.setRGB(.45 + .3 * day, .55 + .28 * day, .75 + .15 * day);
  skyU.sunDir.value.copy(dir); fogU.sunD.value.copy(dir); skyU.sunK.value = el > -2 ? 1 : 0;
  skyU.zen.value.setRGB(.02 + .2 * day, .04 + .36 * day, .1 + .62 * day); skyU.hor.value.setRGB(.08 + .62 * day + .3 * low, .1 + .66 * day + .1 * low, .16 + .7 * day - .1 * low);
  haze.color.copy(skyU.hor.value);
  fogU.sunC.value.setRGB(.55 * clamp(el / 6, 0, 1), .53 * clamp(el / 6, 0, 1) * (1 - .3 * low), .5 * clamp(el / 6, 0, 1) * (1 - .55 * low));
  fogU.ambC.value.setRGB(.1 + .5 * day, .12 + .52 * day, .16 + .54 * day);
  return el;
}

// ---------------- flight ----------------
const P = { x: 0, z: 0, alt: 0, yaw: 135 * RAD, vf: 0, vs: 0, vy: 0, wy: 0 };
let mode = 'chase', look = { yaw: 0, pitch: -8 * RAD }, chaseD = 70, fov = 60, topH = 25000, speedLvl = 1, auto = null;
const SPEEDS = [[12, 4], [45, 10], [140, 35], [700, 180], [3000, 500]];
const TEMPO = ['langsam', 'normal', 'schnell', 'Turbo', 'Düse'];
function setSpeed(i) { speedLvl = clamp(i, 0, SPEEDS.length - 1); $('bSpd').textContent = 'Tempo: ' + TEMPO[speedLvl]; toast(`Tempo ${TEMPO[speedLvl]} (${Math.round(SPEEDS[speedLvl][0] * 3.6)} km/h)`); }
let jet = null;   // fast flight to a target: {x0,z0,a0,x1,z1,a1,C,t,dur,msg}
function flyTo(x1, z1, a1, msg) {
  const x0 = P.x, z0 = P.z, a0 = P.alt, d = Math.hypot(x1 - x0, z1 - z0); let C = Math.max(a0, a1);
  for (let i = 1; i < 40; i++) { const u = i / 40, x = x0 + (x1 - x0) * u, z = z0 + (z1 - z0) * u, f = fogHere(x, z); C = Math.max(C, terr(x, z) + 250, f ? f.top + 200 : 0); }
  jet = { x0, z0, a0, x1, z1, a1, C, t: 0, dur: clamp(1.6 + d / 25000, 1.8, 5), msg }; auto = null;
  if (d > 50) P.yaw = Math.atan2(-(x1 - x0), -(z1 - z0));
}
function aboveFog(x, z) { const f = fogHere(x, z), g = terr(x, z); return Math.max(g + 80, f ? f.top + 150 : 0); }
function home() { P.x = 0; P.z = 0; P.alt = terr(0, 0) + 2.5; P.yaw = 135 * RAD; P.vf = P.vs = P.vy = 0; look = { yaw: 0, pitch: -6 * RAD }; chaseD = 60; auto = null; jet = null; }
home();
if (QP.has('lat') && QP.has('lon')) { const [x, z] = toXZ(+QP.get('lon'), +QP.get('lat')), b = fogU.bmin.value, B = fogU.bmax.value; P.x = clamp(x, b.x + 500, B.x - 500); P.z = clamp(z, b.z + 500, B.z - 500); P.alt = terr(P.x, P.z) + 2.5;  if (QP.has('alt')) P.alt = Math.max(P.alt, +QP.get('alt')); if (QP.has('dir')) P.yaw = +QP.get('dir') * RAD; }
// keep the address bar on the current place, height, heading and hour, so the link can be passed on
setInterval(() => { const [lon, lat] = toLL(P.x, P.z), q = `?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&alt=${Math.round(P.alt)}&dir=${Math.round(((P.yaw / RAD) % 360 + 360) % 360)}&t=${Math.round(T)}`; if (location.search !== q) history.replaceState(null, '', q); }, 1500);
const keys = new Set();
addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') { if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) || e.target.type !== 'range') { } }
  const k = e.key.toLowerCase(); if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  if (e.target.tagName === 'INPUT') e.target.blur();
  keys.add(k === 'shift' ? 'shift' : k);
  if (k === 'v') cycleView(); if (k === 'k') home(); if (k === 'u') climbOut(); if (k === 'h') toggle('help');
  if ('12345'.includes(k) && k.length === 1) setSpeed(+k - 1); if (k === '+') setSpeed(speedLvl + 1); if (k === '-') setSpeed(speedLvl - 1);
  if (k === ',') setT(Math.round(T) - 1); if (k === '.') setT(Math.round(T) + 1); if (k === 'p') play();
  if (k === 'escape') { $('help').style.display = $('src').style.display = 'none'; }
});
addEventListener('keyup', e => { keys.delete(e.key.toLowerCase()); if (e.key === 'Shift') keys.delete('shift'); });
addEventListener('blur', () => keys.clear());
// pointer: drag to look, pinch to zoom
const ptrs = new Map(); let pinch0 = 0, hoverXY = null;
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]); if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch0 = Math.hypot(a[0] - b[0], a[1] - b[1]); } canvas.focus(); });
canvas.addEventListener('pointermove', e => {
  hoverXY = [e.clientX, e.clientY];
  if (!ptrs.has(e.pointerId)) return; const [px, py] = ptrs.get(e.pointerId); ptrs.set(e.pointerId, [e.clientX, e.clientY]);
  if (ptrs.size === 2) { const [a, b] = [...ptrs.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch0) zoom(pinch0 / d); pinch0 = d; return; }
  const s = (mode === 'cockpit' ? fov / 60 : 1) * .005; look.yaw -= (e.clientX - px) * s; look.pitch = clamp(look.pitch - (e.clientY - py) * s, -85 * RAD, 60 * RAD);
});
const up = e => { ptrs.delete(e.pointerId); pinch0 = 0; };
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('pointerleave', () => hoverXY = null);
canvas.addEventListener('dblclick', e => {
  mv.set(e.clientX / innerWidth * 2 - 1, -e.clientY / innerHeight * 2 + 1); ray.setFromCamera(mv, cam);
  const o = ray.ray.origin, d = ray.ray.direction; let hit = null;
  for (let t = 20, st = 20; t < 250000; t += st, st = Math.min(st * 1.04, 400)) { const x = o.x + d.x * t, y = o.y + d.y * t, z = o.z + d.z * t; if (y < terr(x, z)) { hit = [x, z]; break; } }
  if (!hit) { toast('Kein Gelände getroffen: tiefer ins Bild doppelklicken.'); return; }
  const b = fogU.bmin.value, B = fogU.bmax.value, x = clamp(hit[0], b.x + 500, B.x - 500), z = clamp(hit[1], b.z + 500, B.z - 500), f = fogHere(x, z);
  flyTo(x, z, aboveFog(x, z), f ? `Ziel über dem Nebel (Obergrenze laut Modell ${Math.round(f.top)} m)` : 'Ziel: hier laut Modell kein Nebel');
});
canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * .0012)); }, { passive: false });
function zoom(f) { if (mode === 'chase') chaseD = clamp(chaseD * f, 18, 20000); else if (mode === 'cockpit') fov = clamp(fov * f, 8, 90); else topH = clamp(topH * f, 1500, 220000); }
function cycleView() { mode = { chase: 'cockpit', cockpit: 'top', top: 'chase' }[mode]; $('bView').textContent = 'Ansicht: ' + { chase: 'Verfolger', cockpit: 'Cockpit', top: 'von oben' }[mode]; if (mode === 'cockpit') look.pitch = 0; if (mode === 'chase') look.pitch = -10 * RAD; }
// touch stick and buttons
const stick = { x: 0, y: 0 }; let stickId = null;
const sEl = $('stick'), knob = sEl.firstElementChild;
sEl.addEventListener('pointerdown', e => { stickId = e.pointerId; sEl.setPointerCapture(e.pointerId); moveStick(e); });
sEl.addEventListener('pointermove', e => { if (e.pointerId === stickId) moveStick(e); });
const endStick = () => { stickId = null; stick.x = stick.y = 0; knob.style.transform = ''; };
sEl.addEventListener('pointerup', endStick); sEl.addEventListener('pointercancel', endStick);
function moveStick(e) { const r = sEl.getBoundingClientRect(); let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = (e.clientY - r.top - r.height / 2) / (r.height / 2); const l = Math.hypot(x, y); if (l > 1) { x /= l; y /= l; } stick.x = x; stick.y = y; knob.style.transform = `translate(${x * 40}px,${y * 40}px)`; }
const hold = (id, k) => { const b = $(id); b.addEventListener('pointerdown', e => { e.preventDefault(); keys.add(k); }); for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => keys.delete(k)); };
hold('pUp', ' '); hold('pDn', 'shift');

function fogHere(x, z, t = T) {
  const c = cell(x, z); if (c < 0) return null;
  const A = Math.floor(t), B = Math.min(A + 1, NH - 1), f = t - A, a = FOG[A], b = FOG[B];
  if (a.flag[c] && b.flag[c]) return { top: a.top[c] * (1 - f) + b.top[c] * f, base: a.base[c] * (1 - f) + b.base[c] * f };
  const o = f < .5 ? a : b; return o.flag[c] ? { top: o.top[c], base: o.base[c] } : null;
}
function climbOut() {
  const f = fogHere(P.x, P.z), g = terr(P.x, P.z);
  if (!f) { auto = { alt: Math.max(P.alt, g) + 400 }; toast('Hier liegt laut Modell gerade kein Nebel. Ich steige 400 m.'); }
  else auto = { alt: Math.max(f.top + 120, g + 60) };
  if (mode === 'cockpit') look.pitch = -10 * RAD;
}
function step(dt) {
  const [vMax, vzMax] = SPEEDS[speedLvl];
  let fwd = 0, turn = 0, vert = 0, lx = 0, ly = 0;
  if (keys.has('w') || keys.has('arrowup')) fwd += 1; if (keys.has('s') || keys.has('arrowdown')) fwd -= 1;
  if (keys.has('a') || keys.has('arrowleft')) turn += 1; if (keys.has('d') || keys.has('arrowright')) turn -= 1;
  if (keys.has(' ') || keys.has('r') || keys.has('e')) vert += 1; if (keys.has('shift') || keys.has('f') || keys.has('q')) vert -= 1;
  fwd -= stick.y; turn -= stick.x;
  for (const gp of navigator.getGamepads ? navigator.getGamepads() : []) {
    if (!gp) continue; const dz = v => Math.abs(v) < .15 ? 0 : v;
    fwd -= dz(gp.axes[1]); turn -= dz(gp.axes[0]); lx += dz(gp.axes[2] || 0); ly += dz(gp.axes[3] || 0);
    if (gp.buttons[5]?.pressed || gp.buttons[7]?.value > .2) vert += 1; if (gp.buttons[4]?.pressed || gp.buttons[6]?.value > .2) vert -= 1;
  }
  look.yaw -= lx * dt * 1.6; look.pitch = clamp(look.pitch - ly * dt * 1.2, -85 * RAD, 60 * RAD);
  if (fwd || turn || vert) { auto = null; jet = null; }
  if (jet) {
    jet.t += dt; const u = Math.min(1, jet.t / jet.dur), sm = e => e * e * (3 - 2 * e), s = sm(u);
    P.x = jet.x0 + (jet.x1 - jet.x0) * s; P.z = jet.z0 + (jet.z1 - jet.z0) * s;
    const up = jet.a0 + (jet.C - jet.a0) * sm(Math.min(1, u / .3)); P.alt = up + (jet.a1 - up) * sm(Math.max(0, (u - .7) / .3));
    P.vf = P.vy = P.wy = 0; const g = terr(P.x, P.z); if (P.alt < g + 2.5) P.alt = g + 2.5;
    if (u >= 1) { if (jet.msg) toast(jet.msg); jet = null; }
    return;
  }
  if (auto) { const d = auto.alt - P.alt; P.vy = clamp(d * 2.2, -900, 900); if (Math.abs(P.vy) < 25) P.vy = Math.sign(d) * 25; P.alt += P.vy * dt; P.vf *= .9; if (Math.abs(d) < 3 || Math.sign(auto.alt - P.alt) !== Math.sign(d)) { P.alt = auto.alt; P.vy = 0; auto = null; toast('Über dem Nebel. Sieh dich um: Maus ziehen. Doppelklick ins Gelände: dorthin fliegen.'); } return; }
  const ease = 1 - Math.exp(-dt * 2.5);
  P.vf += (clamp(fwd, -1, 1) * vMax - P.vf) * ease; P.wy += (clamp(turn, -1, 1) * .8 - P.wy) * (1 - Math.exp(-dt * 4));
  const vzM = auto ? Math.max(vzMax, 14) : vzMax; P.vy += (clamp(vert, -1, 1) * vzM - P.vy) * ease;
  P.yaw += P.wy * dt; P.x += -Math.sin(P.yaw) * P.vf * dt; P.z += -Math.cos(P.yaw) * P.vf * dt; P.alt += P.vy * dt;
  const b = fogU.bmin.value, B = fogU.bmax.value; P.x = clamp(P.x, b.x + 500, B.x - 500); P.z = clamp(P.z, b.z + 500, B.z - 500);
  const g = terr(P.x, P.z); if (P.alt < g + 2.5) { P.alt = g + 2.5; P.vy = Math.max(P.vy, 0); } P.alt = Math.min(P.alt, 6000);
}
const fwdV = new THREE.Vector3();
function placeCamera() {
  heli.position.set(P.x, P.alt, P.z); heli.rotation.set(-P.vf / 400, P.yaw, P.wy * .25, 'YXZ');
  if (mode === 'chase') {
    const yaw = P.yaw + look.yaw, pit = -look.pitch;
    cam.position.set(P.x + Math.sin(yaw) * Math.cos(pit) * chaseD, P.alt + Math.sin(pit) * chaseD + 4, P.z + Math.cos(yaw) * Math.cos(pit) * chaseD);
    const g = terr(cam.position.x, cam.position.z) + 3; if (cam.position.y < g) cam.position.y = g;
    cam.fov = 60; cam.lookAt(P.x, P.alt + 2, P.z); heli.visible = true;
  } else if (mode === 'cockpit') {
    cam.position.set(P.x, P.alt + 1, P.z); const yaw = P.yaw + look.yaw;
    cam.fov = fov; cam.lookAt(P.x - Math.sin(yaw) * Math.cos(look.pitch) * 100, P.alt + 1 + Math.sin(look.pitch) * 100, P.z - Math.cos(yaw) * Math.cos(look.pitch) * 100); heli.visible = false;
  } else {
    cam.fov = 50; cam.position.set(P.x, P.alt + topH, P.z + topH * .35); cam.lookAt(P.x, P.alt, P.z); heli.visible = true; heli.scale.setScalar(Math.max(1, topH / 1500));
  }
  if (mode !== 'top') heli.scale.setScalar(1);
  cam.updateProjectionMatrix(); cam.updateMatrixWorld(); sky.position.copy(cam.position);
  const ls = cam.fov / 60; for (const l of labels) { const h = (l.userData.big ? .032 : .026) * ls; l.scale.set(h * l.userData.asp, h, 1); }
  for (const p of pins) { p.scale.set(.024 * ls, .024 * ls, 1); p.visible = mode === 'top' || p.position.distanceTo(cam.position) < 45000; }
  for (const l of labels) l.visible = l.userData.big || mode === 'top' || l.position.distanceTo(cam.position) < 60000;
}

// ---------------- station states ----------------
function obsState(o, el) {
  if (!o) return 'none';
  if (o.RH != null && o.RH >= 97) return 'in';
  if (el > 2 && o.sun != null) return o.sun >= 10 ? 'free' : 'under';
  return 'night';
}
const hourIdx = () => clamp(Math.round(T), 0, NH - 1);
function updatePins() {
  const k = hourIdx(), el = sunAltH[k];
  for (const p of pins) { const s = p.userData.s; p.material.map = pinTexture(obsState(s.obs[k], el), s.model.state[k]); p.material.needsUpdate = true; }
}
function near(x, z, R = 35000) { return ST.filter(s => { const [sx, sz] = toXZ(s.lon, s.lat); return Math.hypot(sx - x, sz - z) < R; }); }
function stationBand(x, z, k) { // fog-layer limits as seen by stations nearby at hour k
  const el = sunAltH[k], ss = near(x, z).map(s => ({ z: s.z, st: obsState(s.obs[k], el) })).filter(s => s.st !== 'none');
  const inC = ss.filter(s => s.st === 'in').map(s => s.z);
  if (!inC.length) return null;
  const hi = Math.max(...inC), lo = Math.min(...inC);
  const above = ss.filter(s => s.st === 'free' && s.z > hi).map(s => s.z), below = ss.filter(s => s.st === 'under' && s.z < lo).map(s => s.z);
  return { topLo: hi, topHi: above.length ? Math.min(...above) : null, baseHi: lo, baseLo: below.length ? Math.max(...below) : null };
}

// ---------------- panels ----------------
const dirty = { tl: true, st: true };
function fitCanvas(cv) { const r = cv.getBoundingClientRect(), d = devicePixelRatio || 1; if (cv.width !== Math.round(r.width * d) || cv.height !== Math.round(r.height * d)) { cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d); } const cx = cv.getContext('2d'); cx.setTransform(d, 0, 0, d, 0, 0); return [cx, r.width, r.height]; }
function drawAlt() {
  const [cx, W, Hh] = fitCanvas($('ac')); cx.clearRect(0, 0, W, Hh);
  const g = terr(P.x, P.z), f = fogHere(P.x, P.z), sb = stationBand(P.x, P.z, hourIdx());
  const lo = Math.floor((Math.min(g, P.alt) - 150) / 100) * 100, hi = Math.max(lo + 1400, Math.ceil((Math.max(P.alt, f ? f.top : 0) + 300) / 100) * 100);
  const y = v => Hh - 4 - (v - lo) / (hi - lo) * (Hh - 8), X0 = 44;
  cx.font = '12px "IBM Plex Sans Condensed",sans-serif'; cx.fillStyle = '#9fb2bf'; cx.textAlign = 'right'; cx.textBaseline = 'middle';
  const stp = hi - lo > 3000 ? 500 : hi - lo > 1500 ? 250 : 100;
  for (let v = Math.ceil(lo / stp) * stp; v <= hi; v += stp) { cx.fillText(v, X0 - 6, y(v)); cx.fillRect(X0 - 3, y(v), 3, 1); }
  if (f) { cx.fillStyle = 'rgba(223,230,234,.85)'; cx.fillRect(X0, y(f.top), 40, y(f.base) - y(f.top)); }
  cx.fillStyle = '#6b5a45'; cx.fillRect(X0, y(g), W - X0, Hh - y(g));
  if (sb) {
    cx.strokeStyle = '#ffb547'; cx.lineWidth = 2; const xs = X0 + 50;
    const seg = (a, b) => { cx.beginPath(); cx.moveTo(xs, y(a)); cx.lineTo(xs, y(b)); cx.stroke(); cx.beginPath(); cx.moveTo(xs - 4, y(a)); cx.lineTo(xs + 4, y(a)); cx.moveTo(xs - 4, y(b)); cx.lineTo(xs + 4, y(b)); cx.stroke(); };
    seg(sb.topLo, sb.topHi ?? sb.topLo + 30); if (sb.baseLo != null) seg(sb.baseLo, sb.baseHi);
    cx.fillStyle = '#ffb547'; cx.textAlign = 'left'; cx.font = '11px "IBM Plex Sans Condensed",sans-serif';
    cx.fillText(`${sb.topLo}–${sb.topHi ?? '?'}`, xs + 8, y(sb.topHi ?? sb.topLo)); if (sb.baseLo != null) cx.fillText(`${sb.baseLo}–${sb.baseHi}`, xs + 8, y(sb.baseHi));
  }
  cx.fillStyle = '#5fd0e6'; const ya = y(P.alt); cx.beginPath(); cx.moveTo(X0 - 2, ya); cx.lineTo(X0 + 12, ya - 7); cx.lineTo(X0 + 12, ya + 7); cx.fill(); cx.fillRect(X0, ya - 1, W - X0, 2);
  cx.textAlign = 'left'; cx.fillStyle = '#cfe0ea'; cx.font = '11px "IBM Plex Sans Condensed",sans-serif';
  cx.fillText('Modell', X0 + 2, 10); cx.fillStyle = '#ffb547'; cx.fillText('Stationen', X0 + 54, 10);
  // readout
  const inF = f && P.alt >= f.base && P.alt <= f.top;
  $('hAlt').textContent = `${Math.round(P.alt)} m ü. M.`; $('hAgl').textContent = `${Math.round(P.alt - g)} m über Grund`;
  const st = $('hState'); st.className = 'state ' + (inF ? 's-in' : f && P.alt < f.base ? 's-under' : 's-free');
  st.textContent = inF ? 'in der Wolke' : f && P.alt < f.base ? `unter der Wolke · Basis ${Math.round(f.base)} m` : f ? `über dem Nebel · Ober­grenze ${Math.round(f.top)} m` : 'kein Nebel hier';
  const v = visHere(); $('hVis').textContent = v != null ? `Sicht im Modell ≈ ${v < 1000 ? Math.round(v / 10) * 10 + ' m' : (v / 1000).toFixed(1) + ' km'}` : '';
}
function qcColumn(x, z) { // qc [kg/kg] at ZK levels, time-interpolated
  const c = cell(x, z), A = Math.floor(T), B = Math.min(A + 1, NH - 1), f = T - A, va = QC.get(A), vb = QC.get(B);
  if (c < 0 || !va || !vb) return null; const r = new Float32Array(NZ);
  for (let l = 0; l < NZ; l++) { const v = (va[l * NX * NY + c] * (1 - f) + vb[l * NX * NY + c] * f) / 255; r[l] = v * v * meta.qscale; }
  return r;
}
function visHere() { const col = qcColumn(P.x, P.z); if (!col) return null; const l = Math.round((P.alt - ZK[0]) / (ZK[1] - ZK[0])); if (l < 0 || l >= NZ) return null; const lwc = col[l] * 1250; return lwc > 1e-4 ? 3.912 / (.1447 * lwc ** .88) : null; }
function drawProf() {
  if (getComputedStyle($('prof')).display === 'none') return;
  const [cx, W, Hh] = fitCanvas($('pc')); cx.clearRect(0, 0, W, Hh);
  const g = terr(P.x, P.z), lo = Math.max(ZK[0], Math.floor((g - 50) / 100) * 100), hi = Math.max(lo + 1600, Math.ceil((P.alt + 200) / 100) * 100);
  const y = v => Hh - 18 - (v - lo) / (hi - lo) * (Hh - 26), X0 = 36, W1 = W - X0 - 6;
  cx.font = '11px "IBM Plex Sans Condensed",sans-serif'; cx.fillStyle = '#9fb2bf'; cx.textAlign = 'right'; cx.textBaseline = 'middle';
  for (let v = Math.ceil(lo / 250) * 250; v <= hi; v += 250) { cx.fillText(v, X0 - 4, y(v)); cx.fillStyle = 'rgba(255,255,255,.07)'; cx.fillRect(X0, y(v), W1, 1); cx.fillStyle = '#9fb2bf'; }
  const col = qcColumn(P.x, P.z);
  if (col) { cx.fillStyle = 'rgba(223,230,234,.85)'; cx.beginPath(); cx.moveTo(X0, y(ZK[0])); for (let l = 0; l < NZ; l++) cx.lineTo(X0 + clamp(col[l] * 1000 / .4, 0, 1) * W1 * .5, y(ZK[l])); cx.lineTo(X0, y(ZK[NZ - 1])); cx.fill(); }
  const tp = TP.get(Math.floor(T));
  if (tp) {
    const [lon, lat] = toLL(P.x, P.z), i = clamp(Math.round((lon - BW) / (BE - BW) * (NX - 1) / meta.sub), 0, tp.w - 1), j = clamp(Math.round((BN - lat) / (BN - BS) * (NY - 1) / meta.sub), 0, tp.ny - 1);
    const vals = ZT.map((z, l) => tp.a[(l * tp.ny + j) * tp.w + i]), ok = vals.filter(v => !isNaN(v)), tmin = Math.floor(Math.min(...ok) - 1), tmax = Math.ceil(Math.max(...ok) + 1);
    const xt = v => X0 + (v - tmin) / (tmax - tmin) * W1;
    cx.strokeStyle = '#ff8a5c'; cx.lineWidth = 2; cx.beginPath(); let first = true;
    ZT.forEach((z, l) => { if (isNaN(vals[l]) || z > hi) return; first ? cx.moveTo(xt(vals[l]), y(z)) : cx.lineTo(xt(vals[l]), y(z)); first = false; }); cx.stroke();
    cx.textAlign = 'right'; cx.fillStyle = '#ff8a5c'; cx.fillText(`Temperatur ${tmin}…${tmax} °C`, X0 + W1, 6);
  }
  cx.fillStyle = '#dfe6ea'; cx.textAlign = 'left'; cx.fillText('Wolkenwasser 0…0,4 g/kg', X0, Hh - 8);
  cx.fillStyle = '#6b5a45'; cx.fillRect(X0, y(g), W1, Hh - 18 - y(g));
  cx.strokeStyle = '#5fd0e6'; cx.setLineDash([4, 3]); cx.beginPath(); cx.moveTo(X0, y(P.alt)); cx.lineTo(X0 + W1, y(P.alt)); cx.stroke(); cx.setLineDash([]);
  const [lon, lat] = toLL(P.x, P.z); $('profPos').textContent = `${lat.toFixed(3)}° N ${lon.toFixed(3)}° O`;
}
let tlGeom = null, tlWhere = 'kn';
function drawTL() {
  const [cx, W, Hh] = fitCanvas($('tl')); cx.clearRect(0, 0, W, Hh);
  const X0 = 46, X1 = W - 10, Y0 = 18, Y1 = Hh - 16, tMax = H[NH - 1];
  const [LX, LZ] = tlWhere === 'here' ? [P.x, P.z] : [0, 0];
  const g = terr(LX, LZ), ss = near(LX, LZ);
  let zLo = Math.floor((Math.min(g, ...ss.map(s => s.z).filter(z => z < 1600)) - 50) / 100) * 100, zHi = zLo + 700;
  for (const fo of FOG) { const c = cell(LX, LZ); if (c >= 0 && fo.flag[c]) zHi = Math.max(zHi, Math.ceil((fo.top[c] + 200) / 100) * 100); }
  zHi = Math.min(Math.max(zHi, zLo + 700), zLo + 2500); const zStep = zHi - zLo > 1400 ? 500 : zHi - zLo > 700 ? 250 : 100;
  const x = t => X0 + t / tMax * (X1 - X0), y = v => Y1 - (v - zLo) / (zHi - zLo) * (Y1 - Y0);
  tlGeom = { X0, X1, tMax };
  cx.font = '11px "IBM Plex Sans Condensed",sans-serif';
  for (let k = 0; k < NH; k++) if (sunAltH[k] < 0) { cx.fillStyle = 'rgba(0,0,0,.35)'; cx.fillRect(x(k - .5), Y0, x(1) - x(0), Y1 - Y0); }
  cx.fillStyle = '#9fb2bf'; cx.textAlign = 'right'; cx.textBaseline = 'middle';
  for (let v = Math.ceil(zLo / zStep) * zStep; v <= zHi; v += zStep) { cx.fillText(v + ' m', X0 - 6, y(v)); cx.fillStyle = 'rgba(255,255,255,.06)'; cx.fillRect(X0, y(v), X1 - X0, 1); cx.fillStyle = '#9fb2bf'; }
  cx.textAlign = 'center';
  const every = W < 500 ? 6 : 3;
  for (let k = 0; k <= tMax; k++) { const d = new Date(tDate(k).getTime() + 3600e3), h = d.getUTCHours(); if (h % every) continue; cx.fillStyle = '#9fb2bf'; cx.fillText(h === 0 ? `${WD[d.getUTCDay()]} ${d.getUTCDate()}.` : h + ' h', x(k), Y1 + 9); }
  // model band at this spot
  const c = cell(LX, LZ);
  if (c >= 0) {
    cx.fillStyle = 'rgba(223,230,234,.8)';
    for (let k = 0; k < NH; k++) if (FOG[k].flag[c]) { const f = FOG[k]; cx.fillRect(x(k - .5), y(f.top[c]), x(1) - x(0) + .5, y(f.base[c]) - y(f.top[c])); }
  }
  if (g < zHi) { cx.fillStyle = '#6b5a45'; cx.fillRect(X0, y(g), X1 - X0, Y1 - y(Math.max(g, zLo))); }
  // stations
  let hit = 0, n = 0;
  for (const s of ss) {
    if (s.z > zHi || s.z < zLo) continue;
    for (let k = 0; k < NH; k++) {
      const o = obsState(s.obs[k], sunAltH[k]); if (o === 'none') continue;
      const m = s.model.state[k], px = x(k), py = y(s.z);
      if (m === 'in') { cx.strokeStyle = '#5fd0e6'; cx.lineWidth = 1.6; cx.beginPath(); cx.arc(px, py, 5.2, 0, 7); cx.stroke(); }
      cx.fillStyle = PINC[o]; cx.beginPath(); cx.arc(px, py, 3, 0, 7); cx.fill(); cx.lineWidth = 1; cx.strokeStyle = 'rgba(0,0,0,.6)'; cx.stroke();
      n++; if ((o === 'in') === (m === 'in')) hit++;
    }
  }
  const tn = nowH(); if (tn > 0 && tn < tMax) { cx.strokeStyle = 'rgba(255,255,255,.5)'; cx.setLineDash([3, 3]); cx.beginPath(); cx.moveTo(x(tn), Y0); cx.lineTo(x(tn), Y1); cx.stroke(); cx.setLineDash([]); cx.fillStyle = '#fff'; cx.fillText('jetzt', x(tn), Y1 + 9); }
  cx.strokeStyle = '#ffb547'; cx.lineWidth = 2; cx.beginPath(); cx.moveTo(x(T), Y0); cx.lineTo(x(T), Y1); cx.stroke();
  cx.textAlign = 'left'; cx.fillStyle = '#cfe0ea';
  const where = tlWhere === 'here' ? 'Unter dir' : 'Konstanz', sc = n ? `Wolke ja/nein stimmt in ${Math.round(100 * hit / n)} % von ${n} Stundenwerten` : 'noch keine Messwerte';
  cx.fillText(W < 600 ? `${where}: Modell (weiß), Stationen (Punkte) · ${n ? Math.round(100 * hit / n) + ' % Treffer' : ''}` : `${where}: Nebelschicht laut Modell (weiß) · Stationen im Umkreis von 35 km auf ihrer Höhe · ${sc}`, X0, Y0 - 7);
}
const tlEl = $('tl'); let tlDrag = false;
$('tlWhere').onchange = e => { tlWhere = e.target.value; dirty.tl = true; };
const tlSet = e => { if (!tlGeom) return; const r = tlEl.getBoundingClientRect(); setT((e.clientX - r.left - tlGeom.X0) / (tlGeom.X1 - tlGeom.X0) * tlGeom.tMax); };
tlEl.addEventListener('pointerdown', e => { tlDrag = true; tlEl.setPointerCapture(e.pointerId); tlSet(e); });
tlEl.addEventListener('pointermove', e => tlDrag && tlSet(e)); tlEl.addEventListener('pointerup', () => tlDrag = false);

// tooltip on pins
const ray = new THREE.Raycaster(), mv = new THREE.Vector2();
function nowLine(s) {   // latest 10-minute reading at build time
  const n = s.now; if (!n) return '';
  const d = new Date(n.t), l = new Date(d.getTime() + 3600e3), age = Math.round((Date.now() - d) / 60000);
  const hhmm = `${String(l.getUTCHours()).padStart(2, '0')}:${String(l.getUTCMinutes()).padStart(2, '0')}`;
  const ago = age < 90 ? `vor ${age} min` : age < 48 * 60 ? `vor ${Math.round(age / 60)} h` : 'veraltet';
  const st = n.RH != null && n.RH >= 97 ? ' · in der Wolke' : n.sun10 != null && n.sun10 >= 5 ? ' · Sonne' : '';
  return `<span style="color:var(--sun)">Letzte Messung ${hhmm} MEZ</span> <span class="num" style="color:var(--dim)">(${ago}${n.live ? ', live: ' + esc(n.live) : ', Stand der Aufbereitung'})</span><br><span class="num" style="white-space:normal">T ${fmt(n.T, 1)} °C · Feuchte ${fmt(n.RH)} %${n.sun10 != null ? ` · Sonne ${fmt(n.sun10)} von 10 min` : ''}${n.sun60 != null ? `, ${fmt(n.sun60)} min in der letzten Stunde` : ''}${st}</span>`;
}
function hover() {
  const tip = $('tip'); if (!hoverXY || ptrs.size) { tip.style.display = 'none'; return; }
  mv.set(hoverXY[0] / innerWidth * 2 - 1, -hoverXY[1] / innerHeight * 2 + 1); ray.setFromCamera(mv, cam);
  const h = ray.intersectObjects(pins)[0]; if (!h) { tip.style.display = 'none'; canvas.style.cursor = ''; return; }
  const s = h.object.userData.s, k = hourIdx(), o = s.obs[k], m = s.model, el = sunAltH[k], os = obsState(o, el);
  const word = { in: 'in der Wolke', under: 'unter der Wolke', free: 'frei / Sonne', night: 'nachts, nicht in der Wolke', none: 'kein Messwert' };
  tip.innerHTML = `<b>${esc(s.name)}</b> <span class="num" style="color:var(--dim)">${Math.round(s.z)} m · ${esc(s.src)}</span><br>` +
    `<span class="num">${mez(H[k])} MEZ</span><br>Gemessen: ${word[os]}${o ? `<br><span class="num">T ${fmt(o.T, 1)} °C · Feuchte ${fmt(o.RH)} % · Sonne ${o.sun == null ? '–' : Math.round(o.sun) + ' min'}</span>` : ''}` +
    `<br>Modell: ${word[m.state[k]]}<br><span class="num">T ${fmt(m.T[k], 1)} °C · Sonne ${Math.round(m.sun[k])} min${m.top[k] ? ` · Schicht ${Math.round(m.base[k])}–${Math.round(m.top[k])} m` : ''}</span>` + (s.now ? '<br>' + nowLine(s) : '');
  tip.style.display = 'block'; canvas.style.cursor = 'help';
  const r = tip.getBoundingClientRect(); tip.style.left = Math.min(hoverXY[0] + 14, innerWidth - r.width - 8) + 'px'; tip.style.top = Math.min(hoverXY[1] + 14, innerHeight - r.height - 8) + 'px';
}

// ---------------- UI wiring ----------------
const tEl = $('time'); tEl.max = H[NH - 1]; tEl.value = T;
tEl.addEventListener('input', () => setT(+tEl.value));
let playing = false; function play() { playing = !playing; $('bPlay').textContent = playing ? '❚❚ Pause' : '▶ Abspielen'; if (playing && T >= H[NH - 1] - .01) setT(0); }
$('bPlay').onclick = play; $('bNow').onclick = () => setT(nowH());
$('bHome').onclick = () => { home(); canvas.focus(); }; $('bUp').onclick = () => { climbOut(); canvas.focus(); }; $('bView').onclick = () => { cycleView(); canvas.focus(); }; $('bSpd').onclick = () => { setSpeed((speedLvl + 1) % SPEEDS.length); canvas.focus(); };
const sel = $('goto'); PLACES.forEach(([n], i) => sel.add(new Option(n, i)));
sel.onchange = () => {
  const p = PLACES[+sel.value]; if (!p) return; const [x, z] = toXZ(p[1], p[2]);
  let mx = 0; for (let a = 0; a < 6.3; a += .5) for (const r of [0, 150, 300]) mx = Math.max(mx, terr(x + Math.cos(a) * r, z + Math.sin(a) * r));
  flyTo(x, z, mx + 120, `${p[0]}, 120 m über Grund`); look = { yaw: 0, pitch: -12 * RAD }; chaseD = Math.max(chaseD, 90);
  sel.value = ''; canvas.focus();
};
function toggle(id) { const e = $(id); e.style.display = e.style.display === 'block' ? 'none' : 'block'; }
$('bHelp').onclick = () => toggle('help'); $('cHelp').onclick = () => toggle('help'); $('bSrc').onclick = () => toggle('src'); $('cSrc').onclick = () => toggle('src');
let toastT = 0; function toast(m) { const t = $('toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => t.style.display = 'none', 3200); }
const refL = new Date(REF.getTime() + 3600e3);
$('run').textContent = `ICON-CH1 Kontrolllauf vom ${refL.getUTCDate()}.${refL.getUTCMonth() + 1}.${refL.getUTCFullYear()}, ${String(REF.getUTCHours()).padStart(2, '0')} UTC (${String(refL.getUTCHours()).padStart(2, '0')} Uhr MEZ)`;
const nObs = ST.filter(s => s.obs.some(o => o)).length;
$('srcBody').innerHTML = `
<p><b>Vorhersage:</b> ICON-CH1-EPS von MeteoSchweiz, Kontrolllauf (ungestörtes Mitglied), 1 km, Lauf ${esc(meta.ref_iso.replace('T', ' ').replace(':00Z', ' UTC'))}, Vorhersagestunden ${H[0]}–${H[NH - 1]}.
Quelle: <a href="https://opendatadocs.meteoswiss.ch/e-forecast-data/e2-e3-numerical-weather-forecasting-model" target="_blank" rel="noopener">MeteoSchweiz Open Data</a> (STAC-Sammlung ch.meteoschweiz.ogd-forecasting-icon-ch1). MeteoSchweiz löscht die Dateien nach 24 Stunden.</p>
<p><b>Nebel:</b> Wolkenwasser QC aus 80 Modellschichten. Unterste zusammenhängende Schicht mit QC &gt; 0,01 g/kg unter 3000 m. Ober- und Untergrenze sind dort, wo QC die Schwelle kreuzt. Die Dichte im Bild und die Sicht kommen aus QC (Sichtweite nach Kunkel 1984). Höhere Wolken (Schleierwolken) sind nicht gezeichnet.</p>
<p><b>Messungen:</b> ${nObs} Stationen mit Werten. <a href="https://opendatadocs.meteoswiss.ch/a-data-groundbased/a1-automatic-weather-stations" target="_blank" rel="noopener">MeteoSchweiz SwissMetNet</a> (10-Minuten-Werte) und <a href="https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/10_minutes/" target="_blank" rel="noopener">DWD Open Data</a> (10-Minuten-Werte, u. a. Konstanz, Friedrichshafen, Singen). Stand: ${meta.obs_until ? esc(meta.obs_until.slice(0, 16).replace('T', ' ')) + ' UTC' : '–'}.
Einteilung: Feuchte ≥ 97 % = in der Wolke; tags Sonne ≥ 10 min in der Stunde = frei, weniger = unter der Wolke. Nebelobergrenze der Stationen: zwischen der höchsten Station in der Wolke und der tiefsten sonnigen darüber.</p>
<p><b>Gelände:</b> Terrain Tiles (AWS Open Data, Mapzen; aus SRTM, EU-DEM u. a.): Alpenraum mit etwa 115 m Raster, Alpstein und Churfirsten mit etwa 25 m. Spitze Gipfel kommen etwas zu tief heraus (Säntis 2430 statt 2502 m). Seen sind aus flachen Flächen erkannt. Das Modell selbst rechnet mit einem eigenen, auf 1 km geglätteten Gelände.</p>
<p style="color:var(--dim)">Seite gebaut ${esc(meta.built)}. Zeiten auf der Seite in MEZ (UTC + 1).</p>`;

// ---------------- main loop ----------------
function resize() {
  const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); cam.aspect = w / h;
  const pw = Math.round(w * DPR), ph = Math.round(h * DPR); sceneRT.setSize(pw, ph); fogRT.setSize(Math.round(pw * FOGSCALE), Math.round(ph * FOGSCALE));
  dirty.tl = true;
}
addEventListener('resize', resize); resize();
await syncTex(); await tProf(Math.floor(T));
$('load').style.display = 'none';
H.forEach((h, k) => { if (!qcBlob[k]) fetch(D + `qc_${hh(k)}.png`).then(r => r.blob()).then(b => qcBlob[k] = b).catch(() => { }); });
// live station values (web server only, config live:true; code in live.js)
const CFG = await fetch(D + 'config.json').then(r => r.ok ? r.json() : {}).catch(() => ({}));
if (CFG.live) {
  const liveRun = async () => { try { const m = await import('./live.js'); if (await m.liveUpdate(ST, REF, H)) { dirty.st = dirty.tl = true; if (!$('srcBody').dataset.live) { $('srcBody').dataset.live = 1; $('srcBody').insertAdjacentHTML('beforeend', `<p><b>Live:</b> Die Seite holt die neuesten Stationswerte beim Öffnen und alle 10 Minuten selbst: ${m.liveNote}. Klappt der Abruf nicht, gilt der Stand der Aufbereitung.</p>`); } } } catch (e) { } };
  liveRun(); setInterval(liveRun, 10 * 60e3);
}
let last = performance.now(), acc = 0, lastHour = -1, lastPos = '', qT = 0, qN = 0, qSum = 0;
function frame(now) {
  const dt = Math.min(.1, (now - last) / 1000); last = now;
  qSum += dt; qN++; qT += dt;
  if (qT > 2.5) { const avg = qSum / qN; qT = qSum = qN = 0;
    if (avg > .045 && FOGSCALE > .3) { FOGSCALE = Math.max(.3, FOGSCALE * .8); resize(); }
    else if (avg < .02 && FOGSCALE < .75) { FOGSCALE = Math.min(.75, FOGSCALE * 1.15); resize(); } }
  if (playing) { const nt = T + dt / 1.6; setT(nt >= H[NH - 1] ? H[NH - 1] : nt); if (T >= H[NH - 1]) play(); }
  step(dt); placeCamera(); updateSun();
  heli.userData.rotor.rotation.y += dt * 30;
  fogU.fmix.value = curA >= 0 ? clamp(T - curA, 0, 1) : 0; if (Math.floor(T) !== curA) syncTex();
  if (hourIdx() !== lastHour) { lastHour = hourIdx(); updatePins(); }
  fogU.invPV.value.multiplyMatrices(cam.matrixWorld, cam.projectionMatrixInverse); fogU.camP.value.copy(cam.position); cam.getWorldDirection(fogU.camF.value); fogU.frame.value = (fogU.frame.value + 1) % 64; fogU.time.value = now / 1000;
  renderer.setRenderTarget(sceneRT); renderer.clear(); renderer.render(scene, cam);
  renderer.setRenderTarget(fogRT); renderer.clear(); renderer.render(fogScene, ortho);
  renderer.setRenderTarget(sceneRT); renderer.render(compScene, ortho); renderer.render(overlay, cam);
  renderer.setRenderTarget(null); renderer.clear(); renderer.render(copyScene, ortho);
  $('clock').innerHTML = `${mez(T)} <small>MEZ · +${T.toFixed(1).replace('.', ',')} h</small>`;
  acc += dt; const pk = `${Math.round(P.x / 200)},${Math.round(P.z / 200)}`;
  if (acc > .12) { acc = 0; drawAlt(); drawProf(); hover(); if (pk !== lastPos) { lastPos = pk; if (tlWhere === 'here') dirty.tl = true; } }
  if (dirty.tl) { dirty.tl = false; drawTL(); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.__dbg = { P, pins, setT, get T() { return T; }, cam, climbOut, cycleView, home, renderer, get mode() { return mode; }, set chaseD(v) { chaseD = v; }, look };
