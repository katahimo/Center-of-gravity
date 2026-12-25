/* 3Dでコマをまわす画面。物理は top-physics.js、描画は three.js。
   大きいライブラリは、はじめて使うときに読みこむ。 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const { tx } = Explain;      // tx(やさしい, くわしい)
  const MAX_BLUR = 8;          // 1コマの絵に重ねる枚数（高速回転の残像）
  const BLUR_ANGLE = 0.12;     // 重ねる絵どうしの回転角のめやす（rad）
  const MAX_FRAME = 1 / 20;    // 処理がおくれたら、時間のほうをゆっくりにする
  const PHASE_TEXT = { spinning: tx('まわっている', '回転中'), fallen: tx('たおれた！', '転倒'), stopped: tx('とまった', '停止') };

  let engines = null;          // ライブラリ読みこみの Promise
  let stage = null;            // { renderer, scene, camera, ... }
  let run = null;              // { tops: [{ sim, pane, model, eye }], raf }
  let shapes = [], options = null;

  const loadScript = src => new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src; el.onload = resolve;
    el.onerror = () => { el.remove(); reject(new Error(src)); };
    document.head.appendChild(el);
  });

  function loadEngines() {
    engines = engines || Promise.all([loadScript('vendor/three.min.js'), loadScript('vendor/rapier.min.js')])
      .then(() => RapierBundle.default.init())
      .catch(e => { engines = null; throw e; });
    return engines;
  }

  /* ---------- 台・光・カメラ ---------- */

  function woodTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d');
    g.fillStyle = '#b98550'; g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 260; i++) {
      const y = Math.random() * 512, bend = Math.random() * 8;
      g.strokeStyle = `rgba(${Math.random() < 0.5 ? '90,50,20' : '235,190,130'},${0.05 + Math.random() * 0.12})`;
      g.lineWidth = 0.5 + Math.random() * 2;
      g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(170, y + bend, 340, y - bend, 512, y); g.stroke();
    }
    g.fillStyle = 'rgba(60,30,10,.55)';
    for (let y = 0; y < 512; y += 128) g.fillRect(0, y, 512, 2);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(40, 40);
    t.anisotropy = 8;
    return t;
  }

  function createStage() {
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#dcebf7');
    scene.add(new THREE.HemisphereLight('#ffffff', '#c09a70', 1.6));
    const sun = new THREE.DirectionalLight('#fff4e0', 2.6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    scene.add(sun, sun.target);
    const table = new THREE.Mesh(new THREE.CircleGeometry(400, 64),
      new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.65 }));
    table.rotation.x = -Math.PI / 2;
    table.receiveShadow = true;
    scene.add(table);
    return { renderer, scene, sun, camera: new THREE.PerspectiveCamera(32) };
  }

  /* ---------- コマの立体 ---------- */

  function buildModel(sim, centroid) {
    const { dim, plate } = sim, group = new THREE.Group();
    const add = (geometry, color, y) => {
      const m = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.55 }));
      m.position.y = y; m.castShadow = m.receiveShadow = true;
      group.add(m);
      return m;
    };
    // 押し出しは xy 面 → z 方向。x 軸まわりに 90° たおすと、絵の y が z、厚みが下向きになる
    const [outer, ...holes] = plate.map((c, i) => new (i ? THREE.Path : THREE.Shape)(c.pts));
    outer.holes = holes;
    const board = new THREE.ExtrudeGeometry(outer, { depth: dim.thickness, bevelEnabled: false });
    add(board, '#ffc93c', dim.plateY + dim.thickness / 2).rotation.x = Math.PI / 2;
    const rod = dim.length - dim.tipLength;
    add(new THREE.CylinderGeometry(dim.shaftR, dim.shaftR, rod, 24), '#a8703a', dim.tipLength + rod / 2);
    add(new THREE.CylinderGeometry(dim.shaftR, dim.tipR, dim.tipLength - dim.tipR, 24), '#a8703a', (dim.tipLength + dim.tipR) / 2);
    add(new THREE.SphereGeometry(dim.tipR, 16, 12), '#a8703a', dim.tipR);
    // 重心のしるし（青い丸）
    const markR = Math.max(sim.radius * 0.07, dim.shaftR * 2);
    const mark = add(new THREE.CylinderGeometry(markR, markR, 0.02, 24), '#1b3fd6', dim.plateY + dim.thickness / 2 + 0.01);
    mark.position.x = centroid.x; mark.position.z = centroid.y;
    return group;
  }

  function disposeModel(model) {
    stage.scene.remove(model);
    model.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
  }

  /* ---------- 描画 ---------- */

  function pose(top) {
    const { position: p, rotation: q } = top.sim;
    top.model.position.set(p.x, p.y, p.z);
    top.model.quaternion.set(q.x, q.y, q.z, q.w);
  }

  // ほかのコマをかくし、このコマだけを写す。share は、これまでの絵に混ぜる割合
  function shoot(top, share) {
    const { renderer, scene, camera, sun } = stage, { sim, eye, pane } = top;
    const w = pane.canvas.width, h = pane.canvas.height, reach = Math.max(sim.radius, sim.dim.length);
    for (const t of run.tops) t.model.visible = t === top;
    const dist = reach * 5 / Math.min(1, w / h);
    camera.aspect = w / h; camera.near = dist / 20; camera.far = dist * 20;
    camera.position.set(eye.x, dist * 0.5, eye.z + dist * 0.86);
    camera.lookAt(eye.x, sim.dim.plateY * 0.6, eye.z);
    camera.updateProjectionMatrix();
    sun.position.set(eye.x - reach * 3, reach * 7, eye.z + reach * 2);
    sun.target.position.set(eye.x, 0, eye.z);
    const s = sun.shadow.camera;
    s.left = s.bottom = -reach * 2.5; s.right = s.top = reach * 2.5; s.near = 0.1; s.far = reach * 14;
    s.updateProjectionMatrix();
    if (renderer.domElement.width !== w || renderer.domElement.height !== h) renderer.setSize(w, h, false);
    renderer.render(scene, camera);
    pane.ctx.globalAlpha = share;
    pane.ctx.drawImage(renderer.domElement, 0, 0);
  }

  function fitPane(pane) {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.round(pane.canvas.clientWidth * dpr), h = Math.round(pane.canvas.clientHeight * dpr);
    if (pane.canvas.width !== w || pane.canvas.height !== h) { pane.canvas.width = w; pane.canvas.height = h; }
    return w > 0 && h > 0;
  }

  function drawTop(top, dt, maxBlur) {
    const { sim, eye, pane } = top;
    if (!fitPane(pane)) return;
    const n = Math.max(1, Math.min(maxBlur, Math.ceil(sim.turns * 2 * Math.PI * dt / BLUR_ANGLE)));
    for (let i = 0; i < n; i++) {
      sim.advance(dt / n);
      pose(top);
      if (i === 0) {   // カメラは、ゆっくりコマを追う
        const follow = 1 - Math.exp(-dt * 5);
        eye.x += (sim.position.x - eye.x) * follow; eye.z += (sim.position.z - eye.z) * follow;
      }
      shoot(top, 1 / (i + 1));
    }
    const seconds = sim.fallTime === null ? sim.time : sim.fallTime;
    pane.state.innerHTML = `${PHASE_TEXT[sim.phase]}　⏱ ${seconds.toFixed(1)} ${tx('びょう', '秒')}`;
    pane.speed.innerHTML = tx(`1秒に ${sim.turns.toFixed(1)} 回転`, `${sim.turns.toFixed(1)} 回/秒・傾き ${(sim.tilt * 180 / Math.PI).toFixed(0)}°`);
    pane.root.dataset.phase = sim.phase;
  }

  function summary(tops) {
    const [a, b] = tops.map(t => t.sim.fallTime);
    if (b === undefined) return tx(`${a.toFixed(1)} びょう まわった！`, `転倒まで ${a.toFixed(1)} 秒。`);
    const times = tx(`重心：${a.toFixed(1)} びょう ／ よそう：${b.toFixed(1)} びょう。`, `転倒までの時間　重心：${a.toFixed(1)} 秒、予想点：${b.toFixed(1)} 秒。`);
    if (a > b * 1.2) return times + tx('重心でまわしたほうが、長くまわった！', `重心のほうが ${(a - b).toFixed(1)} 秒長い。`);
    if (b > a * 1.2) return times + tx('よそうのほうが長くまわった！ 速さをかえて ためしてみよう。', `予想点のほうが ${(b - a).toFixed(1)} 秒長い。初期回転数を変えて再実行を推奨。`);
    return times + tx('ほとんど同じ！', '差は 2 割以内。');
  }

  /* ---------- 開始・終了 ---------- */

  const panes = ['C', 'G'].map(k => {
    const canvas = $('topCanvas' + k);
    return { root: $('topPane' + k), canvas, ctx: canvas.getContext('2d'), state: $('topState' + k), speed: $('topSpeed' + k) };
  });

  function stop() {
    if (!run) return;
    cancelAnimationFrame(run.raf);
    for (const t of run.tops) { t.sim.dispose(); disposeModel(t.model); }
    run = null;
  }

  function start() {
    stop();
    const { shape, guess, badGuess } = shapes[$('topShape').value || 0], c = shape.centroid, { unitCm, sizeMm, shaftMm } = options;
    const pivots = guess ? [c, guess] : [c];
    panes[1].root.hidden = !guess;
    run = { raf: 0, tops: [] };
    pivots.forEach((pivot, i) => {
      const sim = TopPhysics.create(RapierBundle.default, {
        contours: shape.contours, pivot, unitCm, sizeMm, shaftMm, turns: Number($('topTurns').value),
      });
      const model = buildModel(sim, { x: (c.x - pivot.x) * unitCm, y: (c.y - pivot.y) * unitCm });
      stage.scene.add(model);
      run.tops.push({ sim, model, pane: panes[i], eye: { x: 0, z: 0 } });
    });
    $('topMsg').innerHTML = guess ? tx('同じ速さで 同時にスタート！ 青い丸が重心だよ。', '同じ初期回転数で同時に開始。青い丸が重心。')
      : badGuess ? tx('よそうの点には じくをさせないので、重心のコマだけ まわすよ。（材料がないか、ふちに近すぎる）', '予想点は材料の外かふちに近く、軸を通せない。重心のコマだけを計算。')
        : tx('青い丸が重心。重心をよそうしておくと、ならべて くらべられるよ。', '青い丸が重心。予想点を設定すると、2 つのコマを比較できる。');
    let last = performance.now(), maxBlur = MAX_BLUR;
    const tick = now => {
      const real = (now - last) / 1000, dt = Math.min(MAX_FRAME, Math.max(0, real));
      last = now;
      // 絵がおくれる端末では 残像の枚数をへらす
      if (real > 1 / 25 && maxBlur > 1) maxBlur--;
      for (const t of run.tops) drawTop(t, dt, maxBlur);
      if (run.tops.every(t => t.sim.phase === 'stopped')) { $('topMsg').innerHTML = summary(run.tops); return; }
      run.raf = requestAnimationFrame(tick);
    };
    run.raf = requestAnimationFrame(tick);
  }

  /* items: [{ shape, guess, badGuess, label }]。guess はよそうの点（なければ null）、badGuess は じくをさせない点をよそうした印 */
  async function open(items, opt) {
    shapes = items; options = opt;
    $('topShape').innerHTML = items.map((it, i) => `<option value="${i}">${it.label}</option>`).join('');
    $('topShapeField').hidden = items.length < 2;
    panes[1].root.hidden = !items[0].guess;
    $('topMsg').innerHTML = tx('じゅんび中…', '読みこみ中…');
    $('topAgain').disabled = true;
    $('topDlg').showModal();
    try {
      await loadEngines();
      stage = stage || createStage();
    } catch (e) {
      console.error(e);
      $('topMsg').innerHTML = tx('この端末では 3D を表示できないみたい。', '3D を表示できない。WebGL とライブラリの読みこみに失敗。');
      return;
    }
    if (!$('topDlg').open) return;   // 読みこみ中に とじられた
    $('topAgain').disabled = false;
    start();
  }

  $('topAgain').addEventListener('click', start);
  $('topShape').addEventListener('change', () => { if (run) start(); });
  $('topTurns').addEventListener('input', () => { $('topTurnsNum').textContent = $('topTurns').value; });
  $('topTurns').addEventListener('change', () => { if (run) start(); });
  $('topClose').addEventListener('click', () => $('topDlg').close());
  $('topDlg').addEventListener('close', stop);

  globalThis.TopView = { open };
})();
