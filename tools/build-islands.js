/* islands.js（日本の4島の輪郭）をつくる。
   元データ：Natural Earth 1:10m land（パブリックドメイン）
     curl -LO https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_10m_land.geojson
   使い方：node tools/build-islands.js ne_10m_land.geojson */
'use strict';
const fs = require('fs'), path = require('path');
const Geo = require('../geometry.js');

const EARTH_KM = 6371.0088, RAD = Math.PI / 180;
const DETAIL = 0.0008;    // 島の長いほうの辺に対する、輪郭の簡略化の許容誤差
// 島の中にある地点（東経, 北緯）。この点をふくむ陸地を取り出す
const ISLANDS = {
  hokkaido: [142.8, 43.4],
  honshu: [138.0, 36.2],
  shikoku: [133.5, 33.8],
  kyushu: [131.0, 32.8],
};
// 元データで湾のように開いている湖。湖口の両はしをまっすぐつなぎ、陸地としてあつかう
const LAGOONS = {
  hokkaido: [
    [[143.777, 44.182], [143.999, 44.134]],   // サロマ湖
    [[144.153, 44.117], [144.243, 44.119]],   // 能取湖
    [[145.394, 43.305], [145.497, 43.271]],   // 風蓮湖
  ],
};

// ランベルト正積方位図法（km、北が上）。面積の比が変わらないので、重心の計算に向く
function project([lon, lat], [lon0, lat0]) {
  const f = lat * RAD, f0 = lat0 * RAD, d = (lon - lon0) * RAD;
  const k = EARTH_KM * Math.sqrt(2 / (1 + Math.sin(f0) * Math.sin(f) + Math.cos(f0) * Math.cos(f) * Math.cos(d)));
  return { x: k * Math.cos(f) * Math.sin(d), y: -k * (Math.cos(f0) * Math.sin(f) - Math.sin(f0) * Math.cos(f) * Math.cos(d)) };
}

// 輪郭の a から b まで（輪郭のならび順）の間の点を取りのぞく
function closeMouth(ring, [a, b]) {
  const at = q => {
    const i = ring.findIndex(p => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.001);
    if (i < 0) throw new Error(`湖口の点 ${q} が輪郭にない`);
    return i;
  };
  const i = at(a), j = at(b);
  if (i >= j) throw new Error(`湖口 ${a} → ${b} の順番が逆`);
  return ring.filter((_, n) => n <= i || n >= j);
}

const land = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const rings = land.features.flatMap(({ geometry: g }) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map(p => p[0]));

const lines = Object.entries(ISLANDS).map(([name, [x, y]]) => {
  const found = rings.find(r => Geo.pointInPolygon({ x, y }, r.map(([px, py]) => ({ x: px, y: py }))));
  if (!found) throw new Error(`${name} が見つからない`);
  const ring = (LAGOONS[name] || []).reduce(closeMouth, found);
  const b = Geo.bbox([ring.map(([px, py]) => ({ x: px, y: py }))]);
  const pts = ring.slice(0, -1).map(p => project(p, [b.minX + b.w / 2, b.minY + b.h / 2]));   // 最後の点は最初と同じ
  const box = Geo.bbox([pts]);
  const out = Geo.simplifyClosed(pts, Math.max(box.w, box.h) * DETAIL)
    .map(p => ({ x: +(p.x - box.minX).toFixed(1), y: +(p.y - box.minY).toFixed(1) }));
  if (Geo.selfIntersects(out)) throw new Error(`${name} の輪郭が交わっている`);
  console.log(name, `${out.length} 点`, `${Math.round(Math.abs(Geo.signedArea(out)))} km²`);
  return `    ${name}: [${out.map(p => `${p.x},${p.y}`).join(',')}],`;
});

fs.writeFileSync(path.join(__dirname, '..', 'islands.js'), `/* 日本の4島の輪郭（km、北が上、x,y の順にならべた数列）。tools/build-islands.js でつくったファイルなので、手で直さない。
   元データ：Natural Earth 1:10m land（パブリックドメイン） */
(function (root) {
  'use strict';
  const COAST = {
${lines.join('\n')}
  };
  const Islands = {};
  for (const [name, v] of Object.entries(COAST)) {
    Islands[name] = [];
    for (let i = 0; i < v.length; i += 2) Islands[name].push({ x: v[i], y: v[i + 1] });
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = Islands;
  else root.Islands = Islands;
})(typeof globalThis !== 'undefined' ? globalThis : this);
`);
