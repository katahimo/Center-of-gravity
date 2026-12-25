/* 解説画面（ⓘ）と「くわしい／やさしい」の切りかえ。
   解説文は TOPICS に話題ごとに置く。live の表は、いまの形・設定から top-physics.js で計算する。 */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const MODE_KEY = 'komaTextMode';
  const TAU = 2 * Math.PI;
  const MAX_TURNS = 60;          // 立っていられる速さを調べる上限（回/秒）
  const SAMPLE_OFFSET_MM = 3;    // 予想がないときに使う「ずれ」の例
  const AIR_VISCOSITY = 0.15;    // 空気の動粘性係数（cm²/s）

  let getContext = () => null;   // app.js から受けとる：{ shape, guess, unitCm, sizeMm, shaftMm, turns, spinnable } か null

  // やさしい・くわしい両方の文を入れたHTML。どちらを見せるかは CSS（html の data-mode）で決まり、表示中の文もすぐ切りかわる
  const tx = (easy, detail, tag = 'span') => `<${tag} class="easy">${easy}</${tag}><${tag} class="detail">${detail}</${tag}>`;

  /* ---------- 数式・表・図の部品 ---------- */

  const fr = (a, b) => `<span class="fr"><span>${a}</span><span>${b}</span></span>`;
  const eq = s => `<div class="eq">${s}</div>`;
  const sub = s => `<sub>${s}</sub>`;
  const sq = s => `√<span class="root">${s}</span>`;
  const rb = (t, r) => `<ruby>${t}<rt>${r}</rt></ruby>`;
  const table = rows => `<table>${rows.map(([a, b, c]) => `<tr><th>${a}</th><td${c === undefined ? ' colspan="2"' : ''}>${b}</td>${c === undefined ? '' : `<td class="note">${c}</td>`}</tr>`).join('')}</table>`;
  const num = (v, d = 1) => v.toLocaleString('ja-JP', { minimumFractionDigits: d, maximumFractionDigits: d });
  // 時間微分の点（結合文字は字体によって位置がずれるため、CSS でえがく）
  const drawDots = html => html.replace(/ü/g, 'u\u0308').replace(/(.)([\u0307\u0308])/gu, (_, c, d) => `<span class="${d === '\u0307' ? 'dot' : 'dot two'}">${c}</span>`);
  const live = body => `<section class="live"><h4>いまの形で計算</h4>${body}</section>`;
  const needShape = live('<p>形をつくって「重心を計算」をおすと、ここにその形の数値を表示。</p>');
  const notSpinnable = live('<p>重心が材料の外（またはふちの近く）にあり、軸をさせない形。コマの数値は計算対象外。</p>');

  // 図形を枠におさめる。戻り値は輪郭の path と、座標 → 図の座標の変換
  function fit(shape, w, h) {
    const b = shape.bbox, k = Math.min((w - 40) / b.w, (h - 40) / b.h);
    const at = p => ({ x: w / 2 + (p.x - b.minX - b.w / 2) * k, y: h / 2 + (p.y - b.minY - b.h / 2) * k });
    const d = shape.contours.map(c => 'M' + c.pts.map(p => { const q = at(p); return `${q.x.toFixed(1)} ${q.y.toFixed(1)}`; }).join('L') + 'Z').join('');
    return { at, path: `<path d="${d}" class="figShape" fill-rule="evenodd"/>` };
  }

  const figShoelace = `<svg class="fig" viewBox="0 0 320 170" role="img" aria-label="原点と辺がつくる三角形">
    <path d="M110 40L250 30L280 110L150 130Z" class="figShape"/>
    <path d="M30 150L280 110L250 30Z" class="figPlus"/><path d="M30 150L110 40L150 130Z" class="figMinus"/>
    <circle cx="30" cy="150" r="3"/><text x="14" y="166">原点 O</text>
    <text x="284" y="114">P<tspan dy="4" font-size="9">i</tspan></text><text x="254" y="28">P<tspan dy="4" font-size="9">i+1</tspan></text>
    <text x="196" y="88">＋</text><text x="88" y="106">−</text></svg>`;

  const figTop = `<svg class="fig" viewBox="0 0 320 220" role="img" aria-label="かたむいたコマにはたらく力と首ふり">
    <defs><marker id="ah" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L8 4L0 8Z" fill="context-stroke"/></marker></defs>
    <path d="M30 200H290" class="figLine"/><path d="M150 200V20" class="figDash"/>
    <ellipse cx="150" cy="46" rx="62" ry="13" class="figDash"/>
    <path d="M150 200L212 46" stroke="#a8703a" stroke-width="6"/>
    <ellipse cx="184" cy="116" rx="60" ry="13" transform="rotate(22 184 116)" class="figShape"/>
    <path d="M184 116V180" stroke="#c0392b" stroke-width="2.5" marker-end="url(#ah)"/><text x="190" y="184" fill="#c0392b">Mg</text>
    <path d="M184 116L222 22" stroke="#1b3fd6" stroke-width="2.5" marker-end="url(#ah)"/><text x="228" y="24" fill="#1b3fd6">L = Cω</text>
    <path d="M176 58A62 13 0 0 1 112 56" fill="none" stroke="#8e44ad" stroke-width="2.5" marker-start="url(#ah)"/><text x="50" y="26" fill="#8e44ad">${tx('首ふり', '歳差 Ω', 'tspan')}</text>
    <path d="M150 150A50 50 0 0 1 169 153" fill="none" stroke="#233"/><text x="154" y="144">θ</text>
    <circle cx="184" cy="116" r="3.5" fill="#1b3fd6"/><text x="196" y="112">G</text><text x="126" y="214">${tx('じく先', '軸先', 'tspan')}</text></svg>`;

  function figAxes(ctx, t) {
    const { at, path } = fit(ctx.shape, 320, 190), c = at(ctx.shape.centroid), p = t.plate;
    const a = Math.atan2(2 * p.xz, p.xx - p.zz) / 2;
    const line = (ang, len, color) => `<path d="M${c.x - len * Math.cos(ang)} ${c.y - len * Math.sin(ang)}L${c.x + len * Math.cos(ang)} ${c.y + len * Math.sin(ang)}" stroke="${color}" stroke-width="2"/>`;
    return `<svg class="fig" viewBox="0 0 320 190" role="img" aria-label="いまの形の重心と慣性主軸">${path}${line(a, 80, '#1b3fd6')}${line(a + Math.PI / 2, 50, '#8e44ad')}<circle cx="${c.x}" cy="${c.y}" r="4" fill="#c0392b"/></svg>
      <p class="cap">赤：重心。青：いちばん長くのびた向きの主軸。紫：それに直角な主軸。</p>`;
  }

  function figDecay(t, limit) {
    const W = 320, H = 170, L = 34, B = 26, end = t.timeTo(0), top = t.omega / TAU;
    const X = s => L + s / end * (W - L - 12), Y = n => H - B - n / top * (H - B - 14);
    const pts = Array.from({ length: 81 }, (_, i) => `${X(end * i / 80).toFixed(1)} ${Y(t.speedAt(end * i / 80) / TAU).toFixed(1)}`);
    const step = [1, 2, 5, 10, 20, 50, 100].find(s => end / s <= 6) || 200;
    let ticks = '';
    for (let s = 0; s <= end; s += step) ticks += `<text x="${X(s)}" y="${H - 10}" text-anchor="middle">${s}</text>`;
    const cut = limit === null ? '' : `<path d="M${L} ${Y(limit)}H${W - 12}" class="figDash"/><text x="${W - 12}" y="${Y(limit) - 4}" text-anchor="end" fill="#c0392b">これより下は立てない</text>`;
    return `<svg class="fig" viewBox="0 0 ${W} ${H}" role="img" aria-label="回転数が時間とともにへるグラフ">
      <path d="M${L} 10V${H - B}H${W - 8}" class="figLine"/>${cut}<path d="M${pts.join('L')}" fill="none" stroke="#1b3fd6" stroke-width="2.5"/>
      <text x="${L - 4}" y="${Y(top) + 4}" text-anchor="end">${num(top, 0)}</text><text x="${L - 4}" y="${H - B + 2}" text-anchor="end">0</text>
      ${ticks}</svg><p class="cap">横：時間（秒）。たて：1秒あたりの回転数。倒れないと仮定した理論曲線。</p>`;
  }

  /* ---------- いまの形の数値 ---------- */

  const theoryAt = (ctx, pivot) => TopPhysics.theory({
    contours: ctx.shape.contours, pivot, unitCm: ctx.unitCm, sizeMm: ctx.sizeMm, shaftMm: ctx.shaftMm, turns: ctx.turns,
  });

  // 立っていられる回転数の範囲 [[下, 上], …]（回/秒）
  function standingRanges(t) {
    const out = [];
    let from = null;
    for (let i = 1; i <= MAX_TURNS * 20; i++) {
      const n = i / 20, ok = t.stands(n * TAU);
      if (ok && from === null) from = n;
      if (!ok && from !== null) { out.push([from, n]); from = null; }
    }
    if (from !== null) out.push([from, Infinity]);
    return out;
  }
  const rangeText = ranges => ranges.length
    ? ranges.map(([a, b]) => b === Infinity ? `${num(a)} 回/秒以上` : `${num(a)}〜${num(b)} 回/秒`).join('、')
    : `なし（${MAX_TURNS} 回/秒まで調べた範囲）`;
  /* 減速して立てなくなる速さ（回/秒）。はじめから それよりおそければ null。
     範囲の上限は使わない：上限は 軸先が動かない場合だけのもので、すべるコマは上限をこえても立っていることが多い */
  function lowerLimit(t) {
    const [r] = standingRanges(t);
    return r && t.omega / TAU >= r[0] ? r[0] : null;
  }

  // 重心にじくをさしたコマの数値 t を使う表。形がない・じくをさせないときは、その旨を表示
  function liveTop(body, pivotNote = '、軸は重心') {
    const ctx = getContext();
    if (!ctx) return needShape;
    if (!ctx.spinnable) return notSpinnable;
    return live(body(theoryAt(ctx, ctx.shape.centroid), ctx) +
      `<p class="cap">条件：大きさ ${num(ctx.sizeMm, 0)} mm、軸 ${num(ctx.shaftMm)} mm、${ctx.turns} 回/秒${pivotNote}。${ctx.label}</p>`);
  }

  function liveCentroid() {
    const ctx = getContext();
    if (!ctx) return needShape;
    const s = ctx.shape, mm = ctx.unitCm * 10, outer = s.contours[0].pts;
    const mean = outer.reduce((a, p) => ({ x: a.x + p.x / outer.length, y: a.y + p.y / outer.length }), { x: 0, y: 0 });
    return live(table([
      ['頂点の数', num(s.contours.reduce((n, c) => n + c.pts.length, 0), 0), `輪郭 ${s.contours.length} 本（穴 ${s.contours.length - 1}）`],
      ['面積 A', `${num(s.area * mm * mm, 0)} mm²`],
      ['x<sub>G</sub>（形の左はしから）', `${num((s.centroid.x - s.bbox.minX) * mm)} mm`, `はば ${num(s.bbox.w * mm)} mm`],
      ['y<sub>G</sub>（形の上はしから）', `${num((s.centroid.y - s.bbox.minY) * mm)} mm`, `高さ ${num(s.bbox.h * mm)} mm`],
      ['外形の頂点の平均とのずれ', `${num(Math.hypot(mean.x - s.centroid.x, mean.y - s.centroid.y) * mm)} mm`, '頂点の平均は面積重心と別物'],
    ]) + `<p class="cap">軸の穴をあける前の形。${ctx.label}</p>`);
  }

  const liveInertia = () => liveTop((t, ctx) => {
    const p = t.plate, mean = (p.xx + p.zz) / 2, dev = Math.hypot((p.xx - p.zz) / 2, p.xz);
    return figAxes(ctx, t) + table([
      ['板の質量', `${num(p.mass, 2)} g`, '厚さ 3 mm、0.7 g/cm³'],
      ['板の I<sub>z</sub>（重心まわり）', `${num(p.xx + p.zz, 2)} g·cm²`],
      ['面内の主値（大・小）', `${num(mean + dev, 2)}・${num(mean - dev, 2)} g·cm²`, '和が I<sub>z</sub>'],
      ['回転半径 k', `${num(Math.sqrt((p.xx + p.zz) / p.mass) * 10)} mm`],
      [`軸を ${SAMPLE_OFFSET_MM} mm ずらしたときの増加 Md²`, `${num(p.mass * (SAMPLE_OFFSET_MM / 10) ** 2, 2)} g·cm²`],
    ]);
  });

  const liveMotion = () => liveTop(t => table([
    ['質量 M・重心の高さ h', `${num(t.mass, 2)} g・${num(t.height * 10)} mm`, '板＋軸'],
    ['C（軸まわり）', `${num(t.C, 1)} g·cm²`],
    ['I₁（軸先を通る横まわり）', `${num(t.I1, 1)} g·cm²`, 'A と B の平均'],
    ['角速度 ω', `${num(t.omega)} rad/s`],
    ['角運動量 L = Cω', `${num(t.L / 10)} ×10⁻⁶ kg·m²/s`],
    ['重力トルク Mgh（sinθ = 1）', `${num(t.torque / 10, 0)} μN·m`],
    ['首ふり Ω', t.precession === null ? '実数解なし（立てない）' : `${num(t.precession / TAU, 2)} 回/秒`, `近似 Mgh/Cω：${num(t.torque / t.L / TAU, 2)} 回/秒`],
    ['章動（近似）Cω/I₁', `${num(t.nutation / TAU)} 回/秒`],
  ]));

  const liveStability = () => liveTop(t => {
    const ranges = standingRanges(t), low = lowerLimit(t), middle = t.C > t.B && t.C < t.A;
    return table([
      ['A・B・C', `${num(t.A)}・${num(t.B)}・${num(t.C)} g·cm²`, middle ? 'C が中間' : t.C <= t.B ? 'C が最小' : 'C が最大'],
      ['対称コマとみなした ω<sub>c</sub>', `${num(2 * Math.sqrt(t.I1 * t.torque) / t.C / TAU)} 回/秒`],
      ['安定な範囲（軸先固定）', rangeText(ranges), 'A ≠ B も考慮'],
      [`いまの ${num(t.omega / TAU, 0)} 回/秒`, low !== null ? '下限より速い' : '立てない速さ'],
    ]) + (middle ? '<p>C が A と B の中間にある形。上限は軸先が動かない場合の値で、すべる軸先では上限をこえても立つことが多い。</p>' : '');
  });

  const liveOffset = () => liveTop((t0, ctx) => {
    const pivot = ctx.guess || { x: ctx.shape.centroid.x + SAMPLE_OFFSET_MM / 10 / ctx.unitCm, y: ctx.shape.centroid.y };
    const t = theoryAt(ctx, pivot), e = t.offset, d = Math.hypot(pivot.x - ctx.shape.centroid.x, pivot.y - ctx.shape.centroid.y) * ctx.unitCm;
    const slip = e > 1e-4 ? Math.sqrt(t.friction * t.gravity / e) / TAU : null;
    return `<p>${ctx.guess ? '予想の点に軸をさした場合。' : `予想の点がないため、${SAMPLE_OFFSET_MM} mm ずらした例。`}</p>` + table([
      ['板の重心と軸の距離', `${num(d * 10)} mm`],
      ['全体の重心と軸の距離 e', `${num(e * 10)} mm`, '軸の重さをふくむ'],
      ['遠心力 Meω²', `${num(t.mass * e * t.omega ** 2 / 1e5, 3)} N`],
      ['重さ Mg', `${num(t.mass * t.gravity / 1e5, 3)} N`],
      ['比 eω²/g', `${num(e * t.omega ** 2 / t.gravity, 2)} 倍`, `${t.friction} をこえると 軸先がすべる`],
      ['すべりはじめる回転数', slip === null ? '―（ずれなし）' : `${num(slip)} 回/秒`],
    ]);
  }, '');

  const liveFriction = () => liveTop(t => {
    const limit = lowerLimit(t), r = Math.sqrt(t.plate.area / Math.PI);
    return figDecay(t, limit) + table([
      ['空気のトルク（はじめ）', `${num(t.air * t.omega ** 2 / 10, 2)} μN·m`],
      ['軸先のトルク', `${num(t.tip / 10, 2)} μN·m`, '速さによらず一定'],
      ['両者が等しくなる速さ', `${num(Math.sqrt(t.tip / t.air) / TAU)} 回/秒`],
      ['レイノルズ数 R²ω/ν', num(r * r * t.omega / AIR_VISCOSITY, 0), '同じ面積の円板で換算'],
      ['回転のエネルギー ½Cω²', `${num(t.C * t.omega ** 2 / 2 / 1e4, 1)} mJ`],
      ['立てなくなるまでの時間', limit === null ? 'はじめから立てない速さ' : `約 ${num(t.timeTo(limit * TAU), 0)} 秒`, limit === null ? undefined : `${num(limit)} 回/秒まで減速`],
    ]);
  });

  const liveSim = () => liveTop(t => table([
    ['1きざみの回転角', `${num(t.omega / 2000 * 180 / Math.PI, 2)}°`, 'Δt = 1/2000 秒'],
    ['1回転あたりの計算回数', `${num(2000 / (t.omega / TAU), 0)} 回`],
    ['板の高さ・軸の全長', `${num(t.dim.plateY * 10)}・${num(t.dim.length * 10)} mm`],
    ['軸先の丸みの半径', `${num(t.dim.tipR * 10, 2)} mm`],
  ]));

  /* ---------- 解説文 ---------- */

  const G = 'G', i1 = 'i+1';
  const TOPICS = [
    {
      key: 'centroid', title: ['重心の計算理論', '重心って なに？'],
      detail: () => `
        <h4>定義</h4>
        <p>重心は、質量で重みを付けた位置の平均。厚さと密度が一様な板では、面積の平均位置（面積重心）に一致。</p>
        ${eq(`x${sub(G)} = ${fr('1', 'A')} ∬ x dA、　y${sub(G)} = ${fr('1', 'A')} ∬ y dA`)}
        <p>同じ内容の言いかえ：</p>
        <ul>
          <li><b>つりあい</b>：∬ (<b>r</b> − <b>r</b>${sub(G)}) dA = 0。重心を通るどの直線のまわりでも、重力のモーメントの合計が 0。1点で支えて水平につりあう点。</li>
          <li><b>最小</b>：∬ |<b>r</b> − <b>a</b>|² dA を最小にする点 <b>a</b>。重心に軸をさすと、軸まわりの慣性モーメントが最小。</li>
        </ul>
        <h4>多角形の公式（シューレース公式）</h4>
        ${figShoelace}
        <p>原点 O と辺 P${sub('i')}P${sub(i1)} がつくる三角形に分割。外積 w${sub('i')} が符号つき面積の 2 倍。</p>
        ${eq(`w${sub('i')} = x${sub('i')}y${sub(i1)} − x${sub(i1)}y${sub('i')}`)}
        ${eq(`A = ${fr('1', '2')} Σ w${sub('i')}`)}
        <p>三角形の重心は 3 頂点の平均 (O + P${sub('i')} + P${sub(i1)})/3。面積 w${sub('i')}/2 をかけて合計し、A でわる。</p>
        ${eq(`x${sub(G)} = ${fr('1', '6A')} Σ (x${sub('i')} + x${sub(i1)}) w${sub('i')}`)}
        ${eq(`y${sub(G)} = ${fr('1', '6A')} Σ (y${sub('i')} + y${sub(i1)}) w${sub('i')}`)}
        <p>図の青い三角形は ＋、赤い三角形は −。はみ出した分が打ち消しあい、へこんだ形でも正しい値。原点の場所によらない。</p>
        <h4>グリーンの定理による導出</h4>
        <p>面積分を、輪郭 ∂D にそった線積分に変換。</p>
        ${eq(`A = ${fr('1', '2')} ∮ (x dy − y dx)、　∬ x dA = ${fr('1', '2')} ∮ x² dy`)}
        <p>辺を x = x${sub('i')} + s(x${sub(i1)} − x${sub('i')})、0 ≦ s ≦ 1 と表して積分すると、上の和の形。輪郭だけで内部の量が決まる。面積をはかる器具プラニメーターと同じ原理。</p>
        <h4>穴のある形・手がきの曲線</h4>
        <p>穴は負の面積としてたす。</p>
        ${eq(`<b>r</b>${sub(G)} = ${fr(`Σ<sub>k</sub> ±A${sub('k')} <b>r</b>${sub('k')}`, `Σ<sub>k</sub> ±A${sub('k')}`)}`)}
        <p>手がきの線は細かい折れ線で近似。多角形に対する公式は厳密で、誤差は折れ線にするときの近似と、なめらかにする処理だけ。</p>
        <h4>まちがえやすい点</h4>
        <ul>
          <li>重心を通る直線は、面積を半分に分けるとはかぎらない。三角形を底辺に平行な線で切ると 4 : 5。</li>
          <li>頂点の座標の平均とは別物。頂点が密集した側にかたよるため。</li>
          <li>へこんだ形や穴のある形では、材料の外にくることがある（三日月・ドーナツ）。凸図形ではかならず内部。</li>
        </ul>
        <h4>実験での確認</h4>
        <p>板のふちに糸を付けてつるすと、重心は糸の真下。2か所でつるして引いた鉛直線の交点が重心。</p>
        ${liveCentroid()}`,
      easy: () => `
        <p>${rb('重心', 'じゅうしん')}は、形の<b>おもさの まん中</b>。ゆび1本でささえても、かたむかない点。</p>
        <h4>コンピューターの もとめ方</h4>
        ${figShoelace}
        <ol><li>形を たくさんの三角形に 分ける。</li><li>三角形ごとに、大きさと まん中を もとめる。</li><li>大きい三角形ほど 強く数えて、ぜんぶの まん中を 平きんする。</li></ol>
        <p>形から はみ出した三角形は、あとで 引き算するよ。あなも 引き算。</p>
        <h4>やってみよう</h4>
        <p>あつ紙を切って、はしに糸を付けて つるそう。糸の まっすぐ下に 線を引く。べつの場所でも つるして 線を引くと、<b>2本の線が 交わる点</b>が重心！</p>
        <h4>知ってた？</h4>
        <p>ドーナツや 三日月の重心は、<b>何もないところ</b>にあるよ。</p>`,
    },
    {
      key: 'inertia', title: ['慣性モーメントと主軸', 'まわりやすさの ひみつ'],
      detail: () => `
        <h4>定義</h4>
        <p>慣性モーメントは回転の変えにくさ。軸からの距離 r の 2 乗で重みを付けた質量の合計。直線運動の質量にあたる量。</p>
        ${eq('I = ∫ r² dm、　L = Iω、　E = ½ Iω²')}
        <p>同じ質量なら、外側に材料がある形ほど大きい。半径 R の円板は ½MR²、辺 a・b の長方形は M(a² + b²)/12。相似な板を k 倍に拡大すると（厚さ一定）、質量は k² 倍、I は k⁴ 倍。</p>
        <h4>多角形の 2 次モーメント</h4>
        <p>重心と同じ三角形分割（w${sub('i')} は同じ外積）で、輪郭から厳密に計算。</p>
        ${eq(`S${sub('xx')} = ∬ x² dA = ${fr('1', '12')} Σ (x${sub('i')}² + x${sub('i')}x${sub(i1)} + x${sub(i1)}²) w${sub('i')}`)}
        ${eq(`S${sub('xy')} = ∬ xy dA = ${fr('1', '24')} Σ (x${sub('i')}y${sub(i1)} + 2x${sub('i')}y${sub('i')} + 2x${sub(i1)}y${sub(i1)} + x${sub(i1)}y${sub('i')}) w${sub('i')}`)}
        <h4>直交軸の定理</h4>
        <p>薄い板では、面に垂直な軸まわりの値が、面内の直交する 2 軸まわりの値の和（σ は面密度）。</p>
        ${eq(`I${sub('z')} = σ ∬ (x² + y²) dA = σ(S${sub('xx')} + S${sub('yy')}) = I${sub('x')} + I${sub('y')}`)}
        <h4>平行軸の定理</h4>
        <p>重心から d だけはなれた平行な軸まわりの値：</p>
        ${eq(`I = I${sub(G)} + Md²`)}
        <p>r² = |<b>r</b>${sub(G)} + <b>r</b>′|² を展開した交差項 2<b>r</b>${sub(G)}·∫<b>r</b>′dm が、重心の定義により 0 になるため。</p>
        <h4>慣性テンソルと主軸</h4>
        <p>一般には、慣性モーメントは 3×3 の対称行列。<b>L</b> = <b>Iω</b> で、L と ω は同じ向きとはかぎらない。対称行列は直交行列で対角化でき、その 3 方向が主軸。主軸まわりの回転だけは L と ω が平行。面内の主軸の角度：</p>
        ${eq(`tan 2α = ${fr(`2S${sub('xy')}`, `S${sub('xx')} − S${sub('yy')}`)}`)}
        <p>正 n 角形・星形など 3 回以上の回転対称をもつ形では面内の 2 つの主値が等しく、円板と同じ「対称コマ」の式が使える。</p>
        ${liveInertia()}`,
      easy: () => `
        <p>同じ おもさでも、<b>外がわに おもさがあるコマ</b>ほど、まわりはじめたら 止まりにくい。</p>
        <p>フィギュアスケートの せん手が うでを ちぢめると 速くまわるのも、同じ ひみつ。うでを広げると ゆっくり、ちぢめると 速くなる。</p>
        <h4>どれくらい ちがう？</h4>
        <p>まん中からの きょりが <b>2倍</b>になると、まわりにくさへの きき方は <b>4倍</b>（2×2）。3倍なら 9倍（3×3）！</p>
        <h4>やってみよう</h4>
        <p>丸いコマの ふちに、シールを 同じ間かくで はってみよう。まわる時間は どう変わるかな？</p>`,
    },
    {
      key: 'motion', title: ['運動方程式と歳差（首ふり）', 'コマが 首をふる わけ'],
      detail: () => `
        <h4>剛体の運動方程式</h4>
        <p>重心の並進と、回転の 2 本。<b>F</b> は台からの力（垂直抗力と摩擦力）、<b>N</b> は力のモーメント（トルク）。</p>
        ${eq(`M ${fr('d²<b>r</b><sub>G</sub>', 'dt²')} = M<b>g</b> + <b>F</b>、　${fr('d<b>L</b>', 'dt')} = <b>N</b>`)}
        <h4>オイラーの運動方程式</h4>
        <p>コマといっしょにまわる主軸座標で表した式。A・B・C は主慣性モーメント。</p>
        ${eq(`A ω̇₁ − (B − C) ω₂ω₃ = N₁`)}${eq(`B ω̇₂ − (C − A) ω₃ω₁ = N₂`)}${eq(`C ω̇₃ − (A − B) ω₁ω₂ = N₃`)}
        <h4>なぜ倒れずに首をふるか</h4>
        ${figTop}
        <p>かたむき θ のとき、軸先まわりの重力のトルクは大きさ Mgh sinθ、向きは水平で軸に垂直。d<b>L</b> = <b>N</b>dt なので、L は下ではなく<b>横</b>に動く。軸が円をえがくこの運動が歳差運動。水平成分 L sinθ が角速度 Ω でまわることから</p>
        ${eq(`ΩL sinθ = Mgh sinθ　⇒　Ω ≒ ${fr('Mgh', 'Cω')}`)}
        <p>θ によらず、回転がおそくなるほど首ふりは速い。向きはコマの回転と同じ。</p>
        <h4>ラグランジアンによる厳密な扱い</h4>
        <p>A = B = I₁ の対称コマ、軸先固定（ラグランジュのコマ）。φ は首ふり、ψ は自転の角度。</p>
        ${eq('𝓛 = ½ I₁(θ̇² + φ̇² sin²θ) + ½ C(ψ̇ + φ̇ cosθ)² − Mgh cosθ')}
        <p>φ と ψ は 𝓛 に直接現れないため、対応する角運動量が保存。摩擦がなければエネルギーも保存。</p>
        ${eq(`p${sub('ψ')} = C(ψ̇ + φ̇ cosθ) = Cω`)}${eq(`p${sub('φ')} = I₁φ̇ sin²θ + Cω cosθ`)}
        <p>保存量 3 つで、求積法で解ける（解は楕円関数）。θ の運動方程式：</p>
        ${eq('I₁θ̈ = (I₁φ̇² cosθ − Cωφ̇ + Mgh) sinθ')}
        <p>θ 一定（θ̈ = 0、φ̇ = Ω）の条件は 2 次方程式：</p>
        ${eq('I₁ cosθ · Ω² − Cω · Ω + Mgh = 0')}
        ${eq(`Ω = ${fr(`Cω ± ${sq('C²ω² − 4I₁Mgh cosθ')}`, '2I₁ cosθ')}`)}
        <p>ふつう見えるのは −（おそい歳差）。ω が大きいと Mgh/Cω に近づく。</p>
        <h4>章動</h4>
        <p>定常歳差からはずれると、θ が小刻みにゆれる。高速回転での角振動数は Cω/I₁。まわしはじめのガタガタした動きで、摩擦によって減衰。</p>
        ${liveMotion()}`,
      easy: () => `
        ${figTop}
        <p>まわっていない コマは、すぐ パタン。でも まわっている コマは、たおれるかわりに <b>じくが ぐるーっと 円をかく</b>。これが「首ふり」（${rb('歳差運動', 'さいさうんどう')}）。</p>
        <h4>なぜ たおれないの？</h4>
        <p>まわっている物は、じくの向きを <b>変えにくい</b>。下に引っぱられても、下ではなく <b>横</b>に 動くよ。</p>
        <h4>見てみよう</h4>
        <p>コマが <b>おそくなるほど、首ふりは 速くなる</b>。3Dのコマで、たおれる前を よく見よう！</p>
        <p>自転車の車輪や、宇宙で向きをたもつ 人工えい星にも、同じ力の しくみが 使われているよ。地球も、約2万6千年で 1回 首をふる。</p>`,
    },
    {
      key: 'stability', title: ['倒れない条件（ねむりゴマ）', 'たおれない 速さ'],
      detail: () => `
        <h4>対称コマの臨界角速度</h4>
        <p>まっすぐ立ってまわる状態が「ねむりゴマ」。定常歳差の 2 次方程式で θ → 0 とし、Ω が実数になる条件：</p>
        ${eq('(Cω)² > 4 I₁ Mgh')}
        ${eq(`ω > ω${sub('c')} = ${fr(`2${sq('I₁Mgh')}`, 'C')}`)}
        <p>これより速ければ、小さくゆれても戻る。摩擦で ω${sub('c')} まで減速すると直立が不安定になり、首ふりが大きくなって倒れる。</p>
        <h4>設計への応用</h4>
        <ul>
          <li>h を小さく（板を低く）：Mgh と I₁ の両方がへり、ω${sub('c')} が下がる。</li>
          <li>C を大きく：外側に材料を集める。</li>
          <li>全体を k 倍に拡大：ω${sub('c')} は 1/${sq('k')} 倍。大きいコマほどゆっくりでも立つ。</li>
        </ul>
        <h4>細長い形（A ≠ B）</h4>
        <p>A・B は軸先を通る横むきの主慣性モーメント。軸の小さなかたむきを、コマといっしょにまわる座標 (u, v) で線形化：</p>
        ${eq('A ü + (A + B − C)ω v̇ + [(C − B)ω² − Mgh] u = 0')}
        ${eq('B v̈ − (A + B − C)ω u̇ + [(C − A)ω² − Mgh] v = 0')}
        <p>e<sup>λt</sup> を代入した特性方程式：</p>
        ${eq('ABλ⁴ + bλ² + c = 0')}
        ${eq(`b = Ak<sub>A</sub> + Bk<sub>B</sub> + (A + B − C)²ω²、　c = k<sub>A</sub>k<sub>B</sub>`)}
        ${eq('k<sub>A</sub> = (C − A)ω² − Mgh、　k<sub>B</sub> = (C − B)ω² − Mgh')}
        <p>安定なのは λ² がどちらも負の実数のとき。条件は b > 0、c > 0、b² > 4ABc の 3 つ。A = B とすると (Cω)² > 4I₁Mgh に戻る。</p>
        <h4>中間軸の不安定</h4>
        <p>B < C < A では、ω が大きいと k<sub>A</sub> < 0 < k<sub>B</sub> となり c < 0。軸先が動かなければ、<b>速くまわすほど立てない</b>。3 つの主軸のうち中間の軸まわりの回転が不安定という「テニスラケットの定理」（ジャニベコフ効果）と同じ仕組み。</p>
        <h4>軸先がすべる場合</h4>
        <p>上の式の前提は、軸先が台の 1 点から動かないこと。すべる軸先では、コマが自分の重心のまわりにまわれる。重心まわりの慣性モーメントは A − Mh²・B − Mh² と小さく、薄い板では C が最大になりやすいため、中間軸の不安定が起きにくい。</p>
        <p>長方形の板（たて横比 0.4〜0.8、25 回/秒）を 3D 計算で比較すると、摩擦係数 3 では 3 秒以内に転倒、このアプリの 0.3 では 6 秒後も直立。減速して倒れる下限の速さは、すべる場合もほぼ同じ。</p>
        ${liveStability()}`,
      easy: () => `
        <p>コマには「これより おそいと 立っていられない」という <b>さかいめの 速さ</b>がある。だから、だんだん おそくなると、さいごは かならず たおれる。</p>
        <h4>たおれにくい コマを つくるには</h4>
        <ul><li><b>ひくく</b>する：板を 下のほうに 付ける。</li><li><b>広く</b>する：外がわに おもさを おく。</li><li><b>丸に近く</b>する：とても細長い形は、重心にさしても ぐらつきやすい。</li></ul>
        <h4>ためしてみよう</h4>
        <p>星と、細長い ぼうのような形を かいて、同じ速さで くらべよう。長くまわるのは どっち？</p>`,
    },
    {
      key: 'offset', title: ['軸のずれと振動', 'じくが ずれると どうなる？'],
      detail: () => `
        <h4>遠心力</h4>
        <p>軸から e だけずれた重心は、半径 e の円運動。コマといっしょにまわる座標で見ると、外向きの遠心力がはたらく。</p>
        ${eq('F = Meω²')}
        <p>回転数が 2 倍で力は 4 倍。力の向きは 1 回転ごとに 1 周し、これが振動。</p>
        <h4>軸先がすべる条件</h4>
        <p>軸先の摩擦力の上限は μMg。軸を鉛直に保って円運動を続けるのに必要な力がこれをこえると、軸先がすべる。</p>
        ${eq(`Meω² > μMg　⇒　ω > ${sq('μg/e')}`)}
        <p>質量は消え、ずれ e だけで決まる。</p>
        <h4>かたむきへの影響</h4>
        <p>重力はトルク Mge で、遠心力は高さ h に作用してトルク Meω²h で、軸をかたむける。比は hω²/g で、高速回転では遠心力の影響が圧倒的。</p>
        <h4>静つりあいと動つりあい</h4>
        <ul>
          <li><b>静つりあい</b>：重心が軸の上にある（e = 0）。止めた状態で確認可。</li>
          <li><b>動つりあい</b>：軸が慣性主軸と一致（慣性乗積が 0）。軸に垂直な平らな板を重心で通せば、両方を満たす。板が軸に対してななめだと、e = 0 でも L と ω がずれて振動。</li>
        </ul>
        <p>自動車のホイールバランス調整、洗濯機の脱水、タービンの設計も同じ問題。</p>
        ${liveOffset()}`,
      easy: () => `
        <p>じくが 重心から ずれると、おもいほうが <b>外へ ふり回される</b>。だから ガタガタゆれて、早く たおれる。</p>
        <h4>速くまわすと？</h4>
        <p>まわす速さを <b>2倍</b>にすると、ふり回す力は <b>4倍</b>。すこしの ずれでも、大きな ゆれになる。</p>
        <h4>身のまわりの なかま</h4>
        <p>せんたく機の だっ水で、服が かたよると ガタガタするのも 同じ。車のタイヤにも、小さな おもりを付けて ずれを なおしているよ。</p>`,
    },
    {
      key: 'friction', title: ['減速とまわる時間', 'なぜ 止まるの？'],
      detail: () => `
        <h4>回転を止めるトルク</h4>
        <p>空気抵抗は ω² に比例、軸先の摩擦は一定としてモデル化。</p>
        ${eq(`C ${fr('dω', 'dt')} = −(κω² + τ₀)`)}
        <h4>空気抵抗 κω²</h4>
        <p>半径 r の場所の速さは rω。面が空気から受ける摩擦応力は速さの 2 乗に、トルクはさらに r に比例するため、積分は r³ 型。円板の抵抗係数 C${sub('m')} を使い、円板で通常の式に一致するように定数を決定。</p>
        ${eq(`κ = ${fr('5', '4π')} ρC${sub('m')} ∬ r³ dA　（円板：½ρC${sub('m')}R⁵）`)}
        <p>なめらかな円板の層流での理論値は、両面合計で C${sub('m')} = 3.87/${sq('Re')}（フォン・カルマンの回転円板の流れ）。このアプリでは切り口の抵抗を見こみ、0.08 で固定。</p>
        <h4>軸先の摩擦 τ₀</h4>
        <p>半径 a の円で一様な圧力でふれていると仮定。a = 0.3 mm、μ = 0.3。</p>
        ${eq(`τ₀ = ∫₀<sup>a</sup> μ ${fr('Mg', 'πa²')} r · 2πr dr = ${fr('2', '3')} μMga`)}
        <h4>微分方程式の解</h4>
        <p>変数分離形。∫dω/(κω² + τ₀) が逆正接になる。</p>
        ${eq(`ω(t) = ${sq('τ₀/κ')} tan( arctan(ω₀${sq('κ/τ₀')}) − ${fr(sq('κτ₀'), 'C')} t )`)}
        <p>速いうちは空気抵抗が主で、ω は 1/t 型で急にへる。おそくなると摩擦が主で、ほぼ直線的にへる。ω → ω${sub('c')} までの時間：</p>
        ${eq(`T = ${fr('C', sq('κτ₀'))} [ arctan(ω₀${sq('κ/τ₀')}) − arctan(ω${sub('c')}${sq('κ/τ₀')}) ]`)}
        <p>ω₀ → ∞ でも T は有限。まわす速さを上げても、時間の伸びは頭打ち。</p>
        <h4>エネルギー</h4>
        <p>回転のエネルギー ½Cω² は、空気の運動と、軸先の熱に変わる。</p>
        ${liveFriction()}
        <p>時間は直立が不安定になるまでの値。そこから首ふりが育つ時間が加わり、3D のコマが倒れるのは 1〜2 秒ほど後が典型。細長い形ではこの差が大きい。</p>`,
      easy: () => `
        <p>コマを 止めるのは、この2つ。</p>
        <ul><li><b>空気</b>：速くまわるほど、強く じゃまをする。</li><li><b>まさつ</b>：じくの先と つくえが こすれる力。いつも 同じくらい。</li></ul>
        <h4>長くまわすには</h4>
        <ul><li>じくの先を <b>とがらせて つるつる</b>にする。</li><li>かたい つくえの上で まわす。</li><li>ふちの ギザギザを へらす。</li></ul>
        <p>2倍の速さで まわしても、まわる時間は 2倍には ならない。速いときは 空気の じゃまも 強いから！</p>`,
    },
    {
      key: 'sim', title: ['3Dシミュレーションの計算', '3Dのコマの しくみ'],
      detail: () => `
        <h4>時間積分</h4>
        <p>物理エンジン <b>Rapier</b> の剛体計算。運動方程式を Δt = 1/2000 秒ごとに区切って計算。速度を先に更新し、新しい速度で位置を更新する半陰的オイラー法。</p>
        ${eq('<b>v</b><sub>n+1</sub> = <b>v</b><sub>n</sub> + (<b>F</b>/M) Δt、　<b>r</b><sub>n+1</sub> = <b>r</b><sub>n</sub> + <b>v</b><sub>n+1</sub> Δt')}
        <p>向きは 4 つの数の組（単位クォータニオン q）で表現。オイラー角のような特異点がない。</p>
        ${eq('dq/dt = ½ (0, <b>ω</b>) q')}
        <h4>台との接触</h4>
        <p>めりこまない条件と、クーロン摩擦 |F<sub>摩擦</sub>| ≦ μN（μ = 0.3）を満たす力を、きざみごとに反復計算。台が平らなため、へこんだ形でもふれるのは凸包の頂点だけ。衝突の形は凸包、質量と慣性は実際の輪郭から計算。</p>
        <h4>仮定</h4>
        <ul>
          <li>板：厚さ 3 mm、0.7 g/cm³ の木。高さは大きさの 1/4（10 mm 以上）。</li>
          <li>軸：「軸の直径」の木の丸棒、0.7 g/cm³。先は丸い。</li>
          <li>はじめのかたむき 2°。軸先が止まった状態から、軸まわりに回転開始。</li>
          <li>空気抵抗と摩擦の強さは概算値。まわる秒数は目安。</li>
          <li>左右のコマは同じ条件で、ちがいは軸の位置だけ。</li>
          <li>板のふちが台から 0.3 mm 以内に来たら「たおれた」。倒れた後はころがり抵抗を強めて停止させる。</li>
        </ul>
        <h4>理論との比較</h4>
        <p>円板を使った自動テストで、首ふりの速さが理論値と 10% 以内で一致することを確認。</p>
        <h4>見え方</h4>
        <p>1 画面のあいだに何度もまわるため、最大 8 枚の絵を重ねて残像を再現。</p>
        ${liveSim()}`,
      easy: () => `
        <p>コンピューターの中で、<b>1秒を 2000回に 分けて</b>、コマに かかる力を 計算しているよ。</p>
        <p>重力、つくえの まさつ、空気の じゃまを 入れているから、本物と にた 動きをする。</p>
        <h4>きまり</h4>
        <ul><li>板は あつさ 3 mm の 木。</li><li>左と右の ちがいは、じくの 場所だけ。</li><li>まわる時間は だいたいの 数字。本物の コマと くらべてみよう！</li></ul>`,
    },
    {
      key: 'trace', title: ['画像・図面から輪郭をとる方法', '絵や写真から 形をとりだす'],
      detail: () => `
        <h4>線の絵</h4>
        <ol>
          <li><b>適応的二値化</b>（Bradley 法）：まわりの平均より一定の割合以上暗い画素を「線」と判定。平均は積分画像により、範囲の広さによらず 4 回の加減算で計算。</li>
          <li>線を太らせて、かすれととぎれを連結。</li>
          <li>外側からぬりつぶし、とどかない部分を形と判定。</li>
          <li>境界を追跡して点列に変換。</li>
        </ol>
        <h4>物の写真（カラー）</h4>
        <p>わくのふちの色を k-means 法で数色にまとめ、背景色と判定。各画素の背景色からの距離を、大津の方法（クラス間分散が最大になるしきい値）で 2 つに分類。AI モデルは不使用。</p>
        <h4>点列の整理</h4>
        <ul>
          <li><b>Ramer–Douglas–Peucker 法</b>：両端を結ぶ線分から最もはなれた点が許容値をこえれば残し、そこで分割してくり返す。</li>
          <li><b>Chaikin の角切り法</b>：各辺を 1 : 3 と 3 : 1 に内分した点で置きかえ。くり返すと 2 次 B スプライン曲線に収束。</li>
        </ul>
        <h4>読みこめるファイル</h4>
        <ul>
          <li>SVG：path / polygon / polyline / rect / circle / ellipse</li>
          <li>DXF：LWPOLYLINE / POLYLINE / CIRCLE / LINE・ARC の連結</li>
          <li>内側の輪郭は「あな」。はなれた形が複数あれば、それぞれの重心にしるし。</li>
        </ul>
        <h4>撮影のこつ</h4>
        <ul>
          <li>線の絵：白い紙にこい線。紙だけを大きく撮影。線が画面のふちにかかる形は読みこみ不可。確認画面のトリミングで、机・かげ・不要な線を除外。切りぬいた範囲は高解像度で再処理。</li>
          <li>物の写真：無地に近い背景、背景とちがう色の物、真上から。こいかげは物の一部になりやすい。</li>
          <li>画像には寸法情報がないため、「大きさ」で指定。</li>
        </ul>
        <p>データは端末内だけで処理。送信なし。</p>`,
      easy: () => `
        <h4>じょうずに とるコツ</h4>
        <ul><li>絵は、<b>白い紙に こい線</b>で かこう。線は さいごまで つなげてね。</li><li>紙だけが 大きくうつるように、<b>まうえから</b> とろう。</li><li>物をとるときは、<b>もようのない ところ</b>に おこう。かげは うすくしてね。</li></ul>
        <h4>しくみ</h4>
        <p>まわりより 暗いところを「線」と 見つけて、線の内がわを ぬりつぶすと、形が わかるよ。</p>
        <p>写真は この きかいの中だけで 使うよ。どこにも 送らないから 安心してね。</p>`,
    },
    {
      key: 'nest', title: ['A4 に敷きつめる数学', 'すきまなく ならべる ひみつ'],
      detail: () => `
        <h4>充填問題</h4>
        <p>同じ形を重ねずに、できるだけ多くならべる問題。面積のうち形がしめる割合が充填密度。一般の形の最適解を求める効率的な方法は知られておらず、規則的な配置に限定して探索。</p>
        <ul>
          <li><b>格子充填</b>：同じ向きの形を、2 本のベクトル <b>u</b>・<b>v</b> の整数倍だけずらして配置。</li>
          <li><b>二重格子充填</b>：形と、180° 回転した形の組を格子状に配置。凸図形なら密度 √3/2 ≒ 86.6% 以上が保証（Kuperberg & Kuperberg, 1990）。</li>
        </ul>
        ${eq(`密度 = ${fr('単位あたりの形の数 × 形の面積', '|<b>u</b> × <b>v</b>|')}`)}
        <p>円の最密な並べ方は六方格子で、密度 π/(2√3) ≒ 90.7%。</p>
        <h4>このアプリの手順</h4>
        <ol>
          <li>「重なるずらし方」の地図から、|<b>u</b> × <b>v</b>| が小さい格子を探索。</li>
          <li>多角形どうしの正確な距離で、すきまを指定値に調整。</li>
          <li>用紙への角度を 3° きざみで変え、最も多く入る配置を採用。</li>
          <li>あまった所を、個別に回転させた形でうめる。</li>
        </ol>
        <p>形が複数のときは、用紙を形ごとの帯に分け、どの形もほぼ同じこ数になるように帯の幅を決定。結果は最適解とはかぎらない。</p>
        <h4>出力</h4>
        <p>A4 たて、ふちの余白 5 mm。左下の余白にこ数（Copies）を表示。「複製」を入れると SVG も同じならび。</p>`,
      easy: () => `
        <p>1まいの板から、できるだけ <b>たくさんの コマ</b>を とるための ならべ方を、コンピューターが さがすよ。</p>
        <h4>ひみつの わざ</h4>
        <p>となりの形を <b>さかさま</b>（半回転）にすると、でこぼこが かみ合って、すきまが へる！</p>
        <h4>しぜんの なかま</h4>
        <p>ハチの すは 六角形。すきまなく ならぶ、かしこい形だよ。</p>`,
    },
    {
      key: 'make', title: ['レーザー加工と出力ファイル', 'コマを つくるとき'],
      detail: () => `
        <h4>SVG・PDF の仕様</h4>
        <ul>
          <li>単位 mm、線幅 0.1 mm。PDF はベクター形式。</li>
          <li><span style="color:#e00">赤 = 切断</span>（外形・軸の穴）、<span style="color:#00c">青 = けがき</span>（十字のしるし）。加工機のソフト側で色ごとに出力を設定。</li>
        </ul>
        <h4>穴の直径と焼きしろ（カーフ）</h4>
        <p>レーザーは幅 w の材料を焼き切る。線の中心を切るため、穴は w だけ大きく、外形は w だけ小さく仕上がる。</p>
        ${eq('d<sub>仕上がり</sub> = d<sub>図面</sub> + w')}
        <p>きつめにする場合は「数値で指定」で 0.1〜0.2 mm 小さく指定。材料と出力で変わるため、試し切りで確認。</p>
        <h4>重心への影響</h4>
        <p>計算の前提は、厚さと材質が一様な板。合板の密度のむら・節・塗装は重心をずらす。穴を重心にあけても、重心の位置は不変（重心に対して対称な部分を取りのぞくため）。</p>
        <h4>データの扱い</h4>
        <p>端末内だけで処理。送信なし。</p>`,
      easy: () => `
        <ul><li>レーザーの きかいは、<b>おとなの人と いっしょに</b> 使おう。</li><li><span style="color:#e00">赤い線は 切るところ</span>、<span style="color:#00c">青い線は しるし</span>。</li><li>じくが ゆるいときは、あなを すこし 小さくしよう。</li><li>じくは <b>まっすぐ</b> さそう。ななめだと ぐらぐらするよ。</li></ul>
        <h4>くふう しよう</h4>
        <p>板の高さを 変えたり、色を ぬったりして、どれが 長くまわるか ためそう！</p>`,
    },
  ];

  /* ---------- 切りかえ・画面 ---------- */

  // URL の ?mode=detail / ?mode=easy を優先。保存できない設定の端末でも動くようにする
  function savedMode() {
    const q = new URLSearchParams(location.search).get('mode');
    if (q === 'detail' || q === 'easy') return q;
    try { return localStorage.getItem(MODE_KEY) === 'detail' ? 'detail' : 'easy'; } catch { return 'easy'; }
  }
  let mode = savedMode(), current = 0;
  const titleOf = t => t.title[mode === 'detail' ? 0 : 1];

  function showTopic(i) {
    current = (i + TOPICS.length) % TOPICS.length;
    const t = TOPICS[current];
    $('infoTopic').innerHTML = TOPICS.map((o, k) => `<option value="${k}"${k === current ? ' selected' : ''}>${titleOf(o)}</option>`).join('');
    $('infoTitle').textContent = titleOf(t);
    $('infoBody').innerHTML = drawDots(t[mode]());
    $('infoDlg').scrollTop = 0;
  }

  function applyMode() {
    document.documentElement.dataset.mode = mode;
    for (const b of document.querySelectorAll('[data-set-mode]')) b.setAttribute('aria-pressed', b.dataset.setMode === mode);
    // <option> の中には要素を置けないので、文を入れかえる
    for (const o of document.querySelectorAll('option[data-detail]')) {
      o.dataset.easy = o.dataset.easy || o.textContent;
      o.textContent = o.dataset[mode];
    }
    $('topicList').innerHTML = TOPICS.map(t => `<li><button type="button" class="topicBtn" data-info="${t.key}">${titleOf(t)}</button></li>`).join('');
    if ($('infoDlg').open) showTopic(current);
  }

  document.addEventListener('click', e => {
    const m = e.target.closest('[data-set-mode]'), info = e.target.closest('[data-info]');
    if (m) {
      mode = m.dataset.setMode;
      try { localStorage.setItem(MODE_KEY, mode); } catch { /* 保存できなくても、表示は切りかわる */ }
      applyMode();
    } else if (info) {
      if (!$('infoDlg').open) $('infoDlg').showModal();
      showTopic(TOPICS.findIndex(t => t.key === info.dataset.info));
    } else if (e.target === $('infoDlg')) $('infoDlg').close();   // わくの外（背景）
  });
  $('infoTopic').addEventListener('change', () => showTopic(Number($('infoTopic').value)));
  $('infoPrev').addEventListener('click', () => showTopic(current - 1));
  $('infoNext').addEventListener('click', () => showTopic(current + 1));
  $('infoClose').addEventListener('click', () => $('infoDlg').close());
  applyMode();

  globalThis.Explain = { tx, setContext: f => { getContext = f; } };
})();
