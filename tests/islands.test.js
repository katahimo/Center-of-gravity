const test = require('node:test');
const assert = require('node:assert');
const Geo = require('../geometry.js');
const Islands = require('../islands.js');

// 国土地理院の島面積（km²、本島のみ）
const AREA = { hokkaido: 77984, honshu: 227939, shikoku: 18297, kyushu: 36782 };

for (const [name, area] of Object.entries(AREA)) {
  test(`${name}：交わらない1つの輪郭で、面積が実際と 2% 以内、重心は島の中`, () => {
    const pts = Islands[name], res = Geo.analyze([pts]);
    assert.ok(!Geo.selfIntersects(pts));
    assert.strictEqual(res.shapes.length, 1);
    assert.ok(res.shapes[0].inside);
    const a = Math.abs(Geo.signedArea(pts));
    assert.ok(Math.abs(a / area - 1) < 0.02, `面積 ${a} km²`);
  });
}
