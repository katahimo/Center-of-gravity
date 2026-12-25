/* コマの3D物理（Rapier 使用）。ブラウザ/Node 共用。
   単位は cm・g・秒。コマの座標は、じくの先が原点、じくが +y、板の面が xz（絵の x → x、絵の y → z）。 */
(function (root) {
  'use strict';
  const Geo = root.Geo || require('./geometry.js');

  const GRAVITY = 981;
  const STEP = 1 / 2000;          // 高速回転のジャイロ効果を正しく出すための細かいきざみ
  const PLATE_DENSITY = 0.7;      // MDF・合板
  const SHAFT_DENSITY = 0.7;      // 竹・木
  const AIR_DENSITY = 0.0012;
  const AIR_DRAG = 0.08;          // 回転円板の抵抗係数（なめらかな円板の約2倍。切り口のぶん）
  const FRICTION = 0.3;
  const TIP_CONTACT = 0.03;       // じく先と台のふれあう半径（回転を止める摩擦のうで）
  const FALLEN_DAMPING = 1.5;     // たおれた後の ころがり抵抗。時間とともに強め、かならず止める
  const START_TILT = 2 * Math.PI / 180;
  const TOUCH = 0.03;             // 板がこの高さまで下がったら「たおれた」
  const STILL_TIME = 0.4;         // この時間、下の範囲から動かなければ「止まった」
  const STILL_DIST = 0.05, STILL_ANGLE = 2 * Math.PI / 180;

  // 大きさ sizeMm のコマの寸法（cm）
  function dimensions(sizeMm, shaftMm) {
    const size = sizeMm / 10, shaftR = shaftMm / 20;
    const plateY = Math.max(1, size * 0.25), thickness = 0.3;
    return {
      shaftR, plateY, thickness,
      length: plateY + Math.max(2, size * 0.4),
      tipR: Math.min(0.06, shaftR / 2),
      tipLength: Math.min(plateY / 2, shaftR * 3),   // とがらせた部分の長さ
    };
  }

  // 板の質量と、面内の重心・慣性（重心まわり）。じくの穴はのぞく
  function plateMass(contours, dim) {
    let A = 0, sx = 0, sz = 0, xx = 0, zz = 0, xz = 0;
    for (const c of contours) {
      const sign = (Geo.signedArea(c.pts) > 0 ? 1 : -1) * (c.hole ? -1 : 1);
      for (let i = 0, n = c.pts.length; i < n; i++) {
        const p = c.pts[i], q = c.pts[(i + 1) % n];
        const w = (p.x * q.y - q.x * p.y) * sign;
        A += w / 2;
        sx += (p.x + q.x) * w / 6; sz += (p.y + q.y) * w / 6;
        xx += (p.x * p.x + p.x * q.x + q.x * q.x) * w / 12;
        zz += (p.y * p.y + p.y * q.y + q.y * q.y) * w / 12;
        xz += (p.x * q.y + 2 * p.x * p.y + 2 * q.x * q.y + q.x * p.y) * w / 24;
      }
    }
    const r2 = dim.shaftR * dim.shaftR;
    A -= Math.PI * r2; xx -= Math.PI * r2 * r2 / 4; zz -= Math.PI * r2 * r2 / 4;
    const x = sx / A, z = sz / A, rho = PLATE_DENSITY * dim.thickness;
    return {
      area: A, mass: A * rho, x, z,
      xx: (xx - A * x * x) * rho, zz: (zz - A * z * z) * rho, xz: (xz - A * x * z) * rho,
    };
  }

  // 面積分 ∫r³dA。回転する板が空気から受ける抵抗は これに比例する（半径 R の円板なら 2πR⁵/5）
  function dragMoment(contours) {
    let sum = 0;
    for (const c of contours) {
      const sign = (Geo.signedArea(c.pts) > 0 ? 1 : -1) * (c.hole ? -1 : 1);
      for (let i = 0, n = c.pts.length; i < n; i++) {
        const p = c.pts[i], q = c.pts[(i + 1) % n], cross = (p.x * q.y - q.x * p.y) * sign;
        // 原点と辺がつくる三角形ごとに、辺にそって |r|³ を積分（シンプソン則）
        const parts = 8;
        for (let k = 0; k <= parts; k++) {
          const u = k / parts, weight = (k === 0 || k === parts ? 1 : k % 2 ? 4 : 2) / (3 * parts);
          sum += cross / 5 * weight * Math.pow(Math.hypot(p.x + (q.x - p.x) * u, p.y + (q.y - p.y) * u), 3);
        }
      }
    }
    return sum;
  }

  // 凸包。台は平らなので、へこんだ形でも台にふれるのは凸包の頂点だけ
  function convexHull(pts) {
    const s = pts.slice().sort((a, b) => a.x - b.x || a.y - b.y);
    const half = list => {
      const h = [];
      for (const p of list) {
        while (h.length > 1) {
          const a = h[h.length - 2], b = h[h.length - 1];
          if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) > 0) break;
          h.pop();
        }
        h.push(p);
      }
      h.pop();
      return h;
    };
    return half(s).concat(half(s.reverse()));
  }

  function rotate(q, v) {
    const tx = 2 * (q.y * v.z - q.z * v.y), ty = 2 * (q.z * v.x - q.x * v.z), tz = 2 * (q.x * v.y - q.y * v.x);
    return {
      x: v.x + q.w * tx + q.y * tz - q.z * ty,
      y: v.y + q.w * ty + q.z * tx - q.x * tz,
      z: v.z + q.w * tz + q.x * ty - q.y * tx,
    };
  }

  // じくの先を原点にした板の輪郭（cm）
  const placePlate = (contours, pivot, unitCm) => contours.map(c => ({
    hole: c.hole, pts: c.pts.map(p => ({ x: (p.x - pivot.x) * unitCm, y: (p.y - pivot.y) * unitCm })),
  }));

  // 回転を止めるトルク：空気 air × 角速度² ＋ じく先の摩擦 tip（一定）
  const resistance = (plate, mass) => ({
    air: AIR_DENSITY * AIR_DRAG * dragMoment(plate) * 5 / (4 * Math.PI),
    tip: FRICTION * mass * GRAVITY * TIP_CONTACT * 2 / 3,
  });

  /* じく先を固定した「ねむりゴマ」が、角速度 w で立っていられるか（まっすぐ立った状態のまわりの線形安定性）。
     3Dのコマは じく先がすべるため、A ≠ B のときの上限の速さは あてはまらない。
     A ≧ B：じく先を通る横むきの主慣性モーメント、C：じくまわり、K = Mgh。
     A = B なら (Cw)² > 4AK と同じ */
  function standsAt(w, { A, B, C, K }) {
    const kA = (C - A) * w * w - K, kB = (C - B) * w * w - K, G = (A + B - C) * w;
    const b = A * kA + B * kB + G * G, c = kA * kB;
    return b > 0 && c > 0 && b * b > 4 * A * B * c;
  }

  /* コマの理論値（説明画面用。シミュレーションには使わない）。引数は create と同じ。
     首ふりの速さは対称コマの式で、横まわりの慣性に A と B の平均 I1 を使う */
  function theory({ contours, pivot, unitCm, sizeMm, shaftMm, turns }) {
    const dim = dimensions(sizeMm, shaftMm), plate = placePlate(contours, pivot, unitCm);
    const m = plateMass(plate, dim), r = dim.shaftR, len = dim.length - dim.tipLength;
    const rod = Math.PI * r * r * len * SHAFT_DENSITY, rodY = dim.length - len / 2;
    const ball = 4 / 3 * Math.PI * dim.tipR ** 3 * SHAFT_DENSITY;
    const mass = m.mass + rod + ball;
    const height = (m.mass * dim.plateY + rod * rodY + ball * dim.tipR) / mass;
    const offset2 = m.x * m.x + m.z * m.z;
    const I3 = m.xx + m.zz + m.mass * offset2 + rod * r * r / 2 + ball * dim.tipR ** 2 * 2 / 5;
    const sxx = m.xx + m.mass * m.x * m.x, szz = m.zz + m.mass * m.z * m.z, sxz = m.xz + m.mass * m.x * m.z;
    const spread = Math.hypot((sxx - szz) / 2, sxz);
    const I1 = (sxx + szz) / 2 + m.mass * (dim.thickness ** 2 / 12 + dim.plateY ** 2)
      + rod * (r * r / 4 + len * len / 12 + rodY ** 2) + ball * dim.tipR ** 2 * 7 / 5;
    const omega = turns * 2 * Math.PI, torque = mass * GRAVITY * height, L = I3 * omega;
    const { air, tip } = resistance(plate, mass), k = Math.sqrt(air / tip);
    const rest = L * L - 4 * I1 * torque, inertia = { A: I1 + spread, B: I1 - spread, C: I3, K: torque };
    // I3 dω/dt = −(air ω² + tip) を解いた、角速度 w になるまでの時間
    const timeTo = w => Math.max(0, I3 / Math.sqrt(air * tip) * (Math.atan(omega * k) - Math.atan(w * k)));
    return {
      dim, plate: m, mass, height, ...inertia, I1, I3, omega, torque, L, air, tip,
      stands: w => standsAt(w, inertia),
      offset: Math.sqrt(offset2) * m.mass / mass,
      precession: rest > 0 ? 2 * torque / (L + Math.sqrt(rest)) : null,   // 立っていられない速さなら null
      nutation: L / I1,
      timeTo, speedAt: time => Math.tan(Math.max(0, Math.atan(omega * k) - time * Math.sqrt(air * tip) / I3)) / k,
      friction: FRICTION, gravity: GRAVITY,
    };
  }

  /* RAPIER: 初期化ずみのエンジン
     contours: 図形の輪郭 [{ pts, hole }]、pivot: じくをさす点（同じ座標）
     unitCm: 1描画単位の長さ、sizeMm・shaftMm: 大きさ・じくの太さ、turns: はじめの回転数（回/秒） */
  function create(RAPIER, { contours, pivot, unitCm, sizeMm, shaftMm, turns }) {
    const dim = dimensions(sizeMm, shaftMm);
    const plate = placePlate(contours, pivot, unitCm);
    const m = plateMass(plate, dim), t = dim.thickness;
    const hull = convexHull(Geo.simplifyClosed(plate[0].pts, 0.01));
    const rim = hull.flatMap(p => [{ x: p.x, y: dim.plateY - t / 2, z: p.y }, { x: p.x, y: dim.plateY + t / 2, z: p.y }]);

    const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    world.timestep = STEP;
    world.createCollider(RAPIER.ColliderDesc.cuboid(1000, 5, 1000).setTranslation(0, -5, 0).setFriction(FRICTION));

    const tilt = { x: Math.sin(START_TILT / 2), y: 0, z: 0, w: Math.cos(START_TILT / 2) };
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(0, dim.tipR * (1 - Math.cos(START_TILT)), 0).setRotation(tilt).setCanSleep(false));

    // 板：面内の慣性主軸は、じくまわりに a だけまわした向き
    const a = Math.atan2(2 * m.xz, m.xx - m.zz) / 2;
    const mean = (m.xx + m.zz) / 2, dev = Math.hypot((m.xx - m.zz) / 2, m.xz), thick = m.mass * t * t / 12;
    world.createCollider(RAPIER.ColliderDesc.convexHull(new Float32Array(rim.flatMap(p => [p.x, p.y, p.z])))
      .setFriction(FRICTION)
      .setMassProperties(m.mass, { x: m.x, y: dim.plateY, z: m.z },
        { x: mean - dev + thick, y: 2 * mean, z: mean + dev + thick },
        { x: 0, y: -Math.sin(a / 2), z: 0, w: Math.cos(a / 2) }), body);
    // じくの棒と、丸い先
    const rod = (dim.length - dim.tipLength) / 2;
    world.createCollider(RAPIER.ColliderDesc.cylinder(rod, dim.shaftR)
      .setTranslation(0, dim.length - rod, 0).setFriction(FRICTION).setDensity(SHAFT_DENSITY), body);
    world.createCollider(RAPIER.ColliderDesc.ball(dim.tipR)
      .setTranslation(0, dim.tipR, 0).setFriction(FRICTION).setDensity(SHAFT_DENSITY), body);
    body.recomputeMassPropertiesFromColliders();

    // じく先が止まった状態から、じくまわりにまわしはじめる
    const axis0 = rotate(tilt, { x: 0, y: 1, z: 0 }), spin0 = -turns * 2 * Math.PI;
    const w0 = { x: axis0.x * spin0, y: axis0.y * spin0, z: axis0.z * spin0 };
    const c = body.worldCom(), o = body.translation();
    const r = { x: c.x - o.x, y: c.y - o.y, z: c.z - o.z };
    body.setAngvel(w0, true);
    body.setLinvel({ x: w0.y * r.z - w0.z * r.y, y: w0.z * r.x - w0.x * r.z, z: w0.x * r.y - w0.y * r.x }, true);

    const radius = Math.max(...hull.map(p => Math.hypot(p.x, p.y)));
    const { air: airTorque, tip: tipTorque } = resistance(plate, body.mass());

    const sim = {
      dim, plate, radius,
      time: 0, phase: 'spinning',   // spinning → fallen → stopped
      fallTime: null,
      position: null, rotation: null, tilt: START_TILT, turns,
      advance, dispose: () => world.free(),
    };
    let stepsDue = 0, rest = null;   // rest: 止まったか見はじめたときの { time, position, rotation }
    read();

    function read() {
      const w = body.angvel();
      sim.position = body.translation(); sim.rotation = body.rotation();
      const axis = rotate(sim.rotation, { x: 0, y: 1, z: 0 });
      sim.tilt = Math.acos(Math.max(-1, Math.min(1, axis.y)));
      const s = w.x * axis.x + w.y * axis.y + w.z * axis.z;
      sim.turns = Math.abs(s) / (2 * Math.PI);
      return { axis, s };
    }

    function movedFrom({ position: p, rotation: q }) {
      const o = sim.position, r = sim.rotation;
      const dot = Math.abs(q.x * r.x + q.y * r.y + q.z * r.z + q.w * r.w);
      return Math.hypot(o.x - p.x, o.y - p.y, o.z - p.z) > STILL_DIST || 2 * Math.acos(Math.min(1, dot)) > STILL_ANGLE;
    }

    function step() {
      const { axis, s } = read();
      if (sim.phase === 'spinning') {
        // 1きざみで回転が逆向きにならない範囲で、空気と じく先の摩擦をかける
        const drag = Math.min(airTorque * s * s + tipTorque, Math.abs(s) * m.mass * radius * radius / 100 / STEP);
        const j = -Math.sign(s) * drag * STEP;
        body.applyTorqueImpulse({ x: axis.x * j, y: axis.y * j, z: axis.z * j }, true);
        if (rim.some(p => sim.position.y + rotate(sim.rotation, p).y < TOUCH)) {
          sim.phase = 'fallen'; sim.fallTime = sim.time;
        }
      } else {
        const damping = FALLEN_DAMPING * (1 + sim.time - sim.fallTime);
        body.setAngularDamping(damping); body.setLinearDamping(damping / 2);
        if (!rest || movedFrom(rest)) rest = { time: sim.time, position: sim.position, rotation: sim.rotation };
        else if (sim.time - rest.time > STILL_TIME) sim.phase = 'stopped';
      }
      world.step();
      sim.time += STEP;
    }

    // dt 秒ぶん進める
    function advance(dt) {
      stepsDue += dt / STEP;
      for (; stepsDue >= 1 && sim.phase !== 'stopped'; stepsDue--) step();
      read();
    }
    return sim;
  }

  const TopPhysics = { create, theory, plateMass, dragMoment, rotate };
  if (typeof module !== 'undefined' && module.exports) module.exports = TopPhysics;
  else root.TopPhysics = TopPhysics;
})(typeof globalThis !== 'undefined' ? globalThis : this);
