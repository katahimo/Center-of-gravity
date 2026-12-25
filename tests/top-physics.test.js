const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Geo = require('../geometry.js');
const Top = require('../top-physics.js');

// ブラウザと同じファイルを、同じくふつうのスクリプトとして読みこむ
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../vendor/rapier.min.js'), 'utf8'));
const RAPIER = globalThis.RapierBundle.default;
test.before(() => RAPIER.init());

const near = (a, b, rel) => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel, `${a} ≠ ${b}（±${rel * 100}%）`);
const polar = (n, r) => Array.from({ length: n }, (_, i) => {
  const a = i / n * 2 * Math.PI;
  return { x: 100 + r(i) * Math.cos(a), y: 100 + r(i) * Math.sin(a) };
});
const DISC = polar(180, () => 80), STAR = polar(10, i => i % 2 ? 32 : 78);
const LSHAPE = [[20, 20], [180, 20], [180, 80], [80, 80], [80, 180], [20, 180]].map(([x, y]) => ({ x, y }));

// 直径・長辺 60 mm、じく 3 mm。offMm だけ重心からずらしてじくをさす
function spin(pts, turns, offMm = 0) {
  const s = Geo.analyze([pts]).shapes[0], unitCm = 6 / Math.max(s.bbox.w, s.bbox.h);
  return Top.create(RAPIER, {
    contours: s.contours, pivot: { x: s.centroid.x + offMm / 10 / unitCm, y: s.centroid.y },
    unitCm, sizeMm: 60, shaftMm: 3, turns,
  });
}
function run(sim, limit = 120) {
  while (sim.phase !== 'stopped' && sim.time < limit) sim.advance(1 / 60);
  sim.dispose();
  return sim;
}

test('板の質量・重心・慣性：長方形の公式と一致', () => {
  const pts = [[-1, -2], [5, -2], [5, 2], [-1, 2]].map(([x, y]) => ({ x, y }));
  const m = Top.plateMass([{ pts, hole: false }], { thickness: 0.3, shaftR: 0 });
  near(m.mass, 24 * 0.3 * 0.7, 1e-9); near(m.x, 2, 1e-9);
  near(m.xx, m.mass * 36 / 12, 1e-9); near(m.zz, m.mass * 16 / 12, 1e-9);
  assert.ok(Math.abs(m.z) < 1e-9 && Math.abs(m.xz) < 1e-9);
});

test('空気抵抗の積分：円板は 2πR⁵/5', () => {
  near(Top.dragMoment([{ pts: polar(720, () => 3).map(p => ({ x: p.x - 100, y: p.y - 100 })), hole: false }]), 2 * Math.PI * 243 / 5, 1e-3);
});

test('首ふり（歳差）の速さが、コマの理論式と合う', () => {
  const sim = spin(DISC, 20);
  // 理論値：半径 3 cm・厚さ 0.3 cm の円板（高さ 1.5 cm）＋ 直径 0.3 cm・長さ 3.9 cm の棒
  const plate = Math.PI * 9 * 0.3 * 0.7, rod = Math.PI * 0.15 ** 2 * 3.45 * 0.7, rodY = 3.9 - 3.45 / 2;
  const I3 = plate * 9 / 2, I1 = plate * (9 / 4 + 1.5 ** 2) + rod * (3.45 ** 2 / 12 + rodY ** 2);
  const torque = 981 * (plate * 1.5 + rod * rodY);
  sim.advance(1);
  let angle = 0, prev = null, spinSum = 0, n = 0;
  for (; n < 2000; n++) {
    sim.advance(1 / 1000);
    const a = Top.rotate(sim.rotation, { x: 0, y: 1, z: 0 }), now = Math.atan2(a.z, a.x);
    if (prev !== null) angle += Math.atan2(Math.sin(now - prev), Math.cos(now - prev));
    prev = now; spinSum += sim.turns * 2 * Math.PI;
  }
  sim.dispose();
  const L = I3 * spinSum / n;
  near(Math.abs(angle) / 2, (L - Math.sqrt(L * L - 4 * I1 * torque)) / (2 * I1), 0.1);
});

test('重心でまわすと 長くまわり、減速してから たおれて止まる', () => {
  const sim = spin(STAR, 15);
  sim.advance(2);
  assert.equal(sim.phase, 'spinning');
  assert.ok(sim.turns < 15 && sim.tilt < 0.2, `${sim.turns} 回/秒・${sim.tilt} rad`);
  run(sim);
  assert.equal(sim.phase, 'stopped');
  assert.ok(sim.tilt > 0.2);
});

test('重心から ずれるほど 早くたおれる', () => {
  const t = [0, 4, 15].map(off => run(spin(STAR, 15, off)).fallTime);
  assert.ok(t[0] > 2 * t[1] && t[1] > t[2], t.join(' > '));
});

test('回転がおそいと すぐたおれる（ねむりゴマの条件）', () => {
  assert.ok(run(spin(DISC, 3)).fallTime < 1);
});

test('どの形・ずれ・速さでも、かならず止まる', () => {
  for (const pts of [DISC, LSHAPE]) for (const turns of [5, 15, 30]) for (const off of [0, 4, 15]) {
    const sim = run(spin(pts, turns, off));
    assert.equal(sim.phase, 'stopped', `${turns} 回/秒・ずれ ${off} mm`);
    assert.ok(sim.time - sim.fallTime < 8, `たおれてから ${sim.time - sim.fallTime} 秒`);
    assert.ok(sim.position.y > -0.1 && Number.isFinite(sim.tilt));
  }
});

// 理論値（解説画面）とシミュレーションの突き合わせ。重心にじくをさす。大きさ 60 mm・じく 3 mm
const ellipse = q => Array.from({ length: 90 }, (_, i) => ({ x: 100 * Math.cos(i / 45 * Math.PI), y: 100 * q * Math.sin(i / 45 * Math.PI) }));
function theoryOf(pts, turns) {
  const s = Geo.analyze([pts]).shapes[0];
  return Top.theory({ contours: s.contours, pivot: s.centroid, unitCm: 6 / Math.max(s.bbox.w, s.bbox.h), sizeMm: 60, shaftMm: 3, turns });
}

test('理論：対称コマの安定条件は (Cω)² > 4 I1 Mgh', () => {
  const t = theoryOf(DISC, 15), critical = 2 * Math.sqrt(t.I1 * t.torque) / t.C;
  near(t.A, t.B, 1e-3);
  assert.ok(!t.stands(critical * 0.98) && t.stands(critical * 1.02));
});

test('理論：減速の式がシミュレーションと合い、timeTo と speedAt は逆関数', () => {
  const t = theoryOf(DISC, 15), sim = spin(DISC, 15);
  sim.advance(5);
  near(t.speedAt(5) / (2 * Math.PI), sim.turns, 0.01);
  near(t.timeTo(t.speedAt(5)), 5, 1e-6);
  sim.dispose();
});

test('理論：楕円のコマは、安定の下限の速さまで減速したころに たおれる', () => {
  const t = theoryOf(ellipse(0.7), 12);
  let limit = 12;
  while (t.stands(limit * 2 * Math.PI)) limit -= 0.05;
  const sim = run(spin(ellipse(0.7), 12)), expected = t.timeTo(limit * 2 * Math.PI);
  assert.ok(sim.fallTime > expected && sim.fallTime < expected + 4, `${sim.fallTime} 秒・理論 ${expected} 秒`);
});

test('理論：C が中間の主慣性モーメントの板は、じく先固定だと 速くまわすと不安定', () => {
  const RECT = [[0, 0], [200, 0], [200, 60], [0, 60]].map(([x, y]) => ({ x, y })), t = theoryOf(RECT, 15);
  assert.ok(t.B < t.C && t.C < t.A);
  assert.ok(t.stands(9 * 2 * Math.PI) && !t.stands(t.omega));
});
