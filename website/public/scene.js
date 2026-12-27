// The drone on the front page is an illusion: only flat lines. Each line is pushed up where the shape is high
// and drawn thicker on the side away from the light. Below that: the round cursor with its tail of pixels.
(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const smooth = (v) => { const t = clamp(v); return t * t * (3 - 2 * t); };
  const mouse = { x: innerWidth / 2, y: innerHeight / 2, in: false };

  // ---- Shapes: N x N heights, 0 = flat, 1 = high. Coordinates run from -1 to 1 ----
  const N = 320;
  function shape(paint, blur) {
    const c = document.createElement('canvas'); c.width = c.height = N;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#000'; g.fillRect(0, 0, N, N); g.translate(N / 2, N / 2); g.scale(N / 2, N / 2);
    g.lineCap = g.lineJoin = 'round';
    paint(g, (h) => { const v = Math.round(h * 255); return `rgb(${v},${v},${v})`; });
    const px = g.getImageData(0, 0, N, N).data;
    let a = Float32Array.from({ length: N * N }, (_, i) => px[i * 4] / 255);
    for (let pass = 0; pass < 2; pass++) for (const step of [1, N]) { // soft edges, so that the lines can climb
      const b = new Float32Array(N * N);
      for (let i = 0; i < a.length; i++) { let s = 0, n = 0; for (let k = -blur; k <= blur; k++) { const j = i + k * step; if (j >= 0 && j < a.length) { s += a[j]; n++; } } b[i] = s / n; }
      a = b;
    }
    return a;
  }
  const disc = (g, x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
  const line = (g, w, ...p) => { g.lineWidth = w; g.beginPath(); g.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.stroke(); };
  const slab = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect(x - w / 2, y - h / 2, w, h, r); g.fill(); };
  function dome(g, tone, x, y, r, low, high) { // a round top
    const d = g.createRadialGradient(x, y, 0, x, y, r);
    for (let i = 0; i <= 8; i++) d.addColorStop(i / 8, tone(low + (high - low) * Math.sqrt(1 - (i / 8) ** 2)));
    g.fillStyle = d; disc(g, x, y, r);
  }
  const ROTORS = [[-0.6, -0.56], [0.6, -0.56], [-0.6, 0.56], [0.6, 0.56]], REACH = 0.36;

  const drone = shape((g, tone) => {
    g.strokeStyle = tone(0.42); for (const [x, y] of ROTORS) line(g, 0.1, 0, y * 0.28, x, y);
    g.fillStyle = tone(0.62); slab(g, 0, 0, 0.46, 0.82, 0.16);
    g.fillStyle = tone(0.88); slab(g, 0, -0.03, 0.3, 0.5, 0.1);
    dome(g, tone, 0, 0.44, 0.12, 0.45, 0.95);
    for (const [x, y] of ROTORS) dome(g, tone, x, y, 0.1, 0.5, 0.95);
  }, 2);
  const cells = shape((g, tone) => { // four 18650 cells side by side
    for (let i = 0; i < 4; i++) {
      const x = -0.63 + i * 0.42, r = 0.185, d = g.createLinearGradient(x - r, 0, x + r, 0);
      for (let k = 0; k <= 12; k++) d.addColorStop(k / 12, tone(0.08 + 0.87 * Math.sqrt(Math.max(0, 1 - (k / 6 - 1) ** 2))));
      g.fillStyle = d; g.fillRect(x - r, -0.68, r * 2, 1.4);
      const cap = g.createLinearGradient(x - 0.075, 0, x + 0.075, 0);
      for (let k = 0; k <= 6; k++) cap.addColorStop(k / 6, tone(0.1 + 0.5 * Math.sqrt(Math.max(0, 1 - (k / 3 - 1) ** 2))));
      g.fillStyle = cap; g.fillRect(x - 0.075, -0.77, 0.15, 0.1);
      g.fillStyle = 'rgba(0,0,0,.28)'; g.fillRect(x - r, -0.55, r * 2, 0.035);
    }
  }, 1);
  const parts = shape((g, tone) => { // propeller, motor, arm, screws
    g.save(); g.translate(-0.08, -0.36); g.rotate(-0.42);
    for (const turn of [0, Math.PI]) { g.save(); g.rotate(turn); const d = g.createLinearGradient(0, -0.11, 0, 0.1); d.addColorStop(0, tone(0.18)); d.addColorStop(0.35, tone(0.7)); d.addColorStop(1, tone(0.25)); g.fillStyle = d;
      g.beginPath(); g.moveTo(0, -0.05); g.bezierCurveTo(0.25, -0.17, 0.55, -0.15, 0.84, -0.03); g.quadraticCurveTo(0.88, 0.02, 0.8, 0.045); g.bezierCurveTo(0.5, 0.09, 0.2, 0.08, 0, 0.05); g.fill(); g.restore(); }
    dome(g, tone, 0, 0, 0.11, 0.6, 0.95); g.fillStyle = tone(0.2); disc(g, 0, 0, 0.035); g.restore();
    g.fillStyle = tone(0.45); disc(g, 0.44, 0.38, 0.33); g.fillStyle = tone(0.8); disc(g, 0.44, 0.38, 0.26); g.fillStyle = tone(0.5); disc(g, 0.44, 0.38, 0.17); dome(g, tone, 0.44, 0.38, 0.09, 0.7, 1);
    g.strokeStyle = tone(0.55); line(g, 0.13, -0.72, 0.72, -0.16, 0.28); g.fillStyle = tone(0.75); disc(g, -0.72, 0.72, 0.12); disc(g, -0.16, 0.28, 0.1); g.fillStyle = tone(0.1); disc(g, -0.72, 0.72, 0.05); disc(g, -0.16, 0.28, 0.04);
    for (const [x, y] of [[-0.72, 0.18], [0.72, -0.12], [0.02, 0.8]]) { dome(g, tone, x, y, 0.075, 0.5, 0.75); g.fillStyle = tone(0.15); slab(g, x, y, 0.09, 0.022, 0.01); }
  }, 1);
  function at(map, u, v) { // height between the stored points
    const x = (u + 1) * 0.5 * (N - 1), y = (v + 1) * 0.5 * (N - 1);
    if (x < 0 || y < 0 || x >= N - 1 || y >= N - 1) return 0;
    const i = x | 0, j = y | 0, a = x - i, b = y - j, k = j * N + i;
    return (map[k] * (1 - a) + map[k + 1] * a) * (1 - b) + (map[k + N] * (1 - a) + map[k + N + 1] * a) * b;
  }
  let spin = 0.5;
  function flying(u, v) { // the drone, with propellers that turn
    let h = at(drone, u, v);
    for (let i = 0; i < 4; i++) {
      const dx = u - ROTORS[i][0], dy = v - ROTORS[i][1], r = Math.hypot(dx, dy);
      if (r > REACH + 0.03) continue;
      const rim = Math.exp(-(((r - REACH + 0.02) / 0.018) ** 2)) * 0.42, across = Math.abs(Math.sin(Math.atan2(dy, dx) - spin * (i === 0 || i === 3 ? 1 : -1))) * r;
      h = Math.max(h, rim, r < REACH - 0.03 ? 0.74 * Math.exp(-((across / 0.04) ** 2)) : 0, 0.16 * smooth((REACH - r) * 12));
    }
    return h;
  }

  // ---- One pose per section. x: place on the screen, size: of the short side, turn: in radians ----
  const POSES = { hero: { x: 0.74, size: 0.31, turn: -0.35, map: 'drone' }, drones: { x: 0.26, size: 0.32, turn: 0.6, map: 'drone' }, batteries: { x: 0.74, size: 0.31, turn: -0.2, map: 'cells' },
    parts: { x: 0.26, size: 0.33, turn: 0.1, map: 'parts' }, contact: { x: 0.74, size: 0.26, turn: 0.35, map: 'drone' }, end: { x: 0.74, size: 0.24, turn: 0.5, map: 'drone' } };
  const MAPS = { drone: flying, cells: (u, v) => at(cells, u, v), parts: (u, v) => at(parts, u, v) };
  const stops = [...document.querySelectorAll('[data-pose]')].map((el) => ({ el, pose: POSES[el.dataset.pose] }));
  const canvas = document.getElementById('scene'), g = canvas.getContext('2d');
  let W, H, narrow, from = 0, to = 0, mix = 0, eased = 0, mx = 0, my = 0, near = 0, rise = still ? 1 : 0;

  function size() {
    W = innerWidth; H = canvas.clientHeight; narrow = W < 800;
    const d = Math.min(devicePixelRatio || 1, 2); canvas.width = W * d; canvas.height = H * d; g.setTransform(d, 0, 0, d, 0, 0);
    aim(); if (still) { eased = from + mix; draw(); }
  }
  function aim() {
    const tops = stops.map(({ el }) => { const r = el.getBoundingClientRect(); return r.top + Math.min(r.height, innerHeight) / 2 - innerHeight / 2; });
    from = Math.max(0, tops.findLastIndex((v) => v <= 0)); to = Math.min(from + 1, stops.length - 1);
    mix = to === from ? 0 : smooth((-tops[from] / (tops[to] - tops[from]) - 0.15) / 0.7);
  }

  function draw() {
    const i = Math.min(Math.floor(eased), stops.length - 1), t = eased - i, a = stops[i].pose, b = stops[Math.min(i + 1, stops.length - 1)].pose;
    const lerp = (k) => a[k] + (b[k] - a[k]) * t, short = Math.min(W * 0.65, H * 1.25);
    const cx = narrow ? W / 2 : lerp('x') * W, cy = narrow ? H * 0.33 : H * 0.53, half = lerp('size') * (narrow ? W * 1.32 : short);
    const turn = lerp('turn') + mx * 0.22, cos = Math.cos(turn) / half, sin = Math.sin(turn) / half, squash = 1.28; // seen a little from the side
    const A = MAPS[a.map], B = MAPS[b.map], same = A === B, lift = half * 0.21 * rise, gap = narrow ? 4 : clamp(H / 150, 4.5, 8), step = 3;
    const count = Math.ceil(W / step) + 2, reach = half * 1.45, px = mouse.x, py = mouse.y, ball = narrow ? 0 : 95;
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.lineJoin = 'round';
    const hs = new Float32Array(count), ys = new Float32Array(count);
    for (let y0 = gap; y0 < H + lift; y0 += gap) {
      let raised = false; const dy = (y0 - cy + my * 14) * squash;
      for (let k = 0; k < count; k++) {
        const x = k * step, dx = x - cx + mx * 14; let h = 0;
        if (Math.abs(dx) < reach && Math.abs(dy) < reach) { const u = dx * cos + dy * sin, v = dy * cos - dx * sin; h = same ? A(u, v) : A(u, v) * (1 - t) + B(u, v) * t; }
        if (near > 0.01) { const q = ((x - px) ** 2 + ((y0 - py) * 1.1) ** 2) / (ball * ball); if (q < 1) h += near * 0.42 * (1 - q) ** 2; }
        if (h > 0.004) raised = true;
        hs[k] = h; ys[k] = y0 - h * lift;
      }
      if (!raised) { g.strokeStyle = '#d3d9d0'; g.lineWidth = 0.8; g.beginPath(); g.moveTo(0, y0); g.lineTo(W, y0); g.stroke(); continue; }
      g.fillStyle = '#fff'; g.beginPath(); g.moveTo(0, y0); for (let k = 0; k < count; k++) g.lineTo(k * step, ys[k]); g.lineTo(W, y0); g.fill(); // hides what lies behind
      const pen = [new Path2D(), new Path2D(), new Path2D(), new Path2D()]; let last = -1;
      for (let k = 1; k < count; k++) {
        const slope = (hs[k - 1] - hs[k]) * lift / step, kind = hs[k] < 0.02 && hs[k - 1] < 0.02 ? 0 : slope > 0.42 ? 3 : slope > 0.1 ? 2 : 1;
        if (kind !== last) { pen[kind].moveTo((k - 1) * step, ys[k - 1]); last = kind; }
        pen[kind].lineTo(k * step, ys[k]);
      }
      [['#d3d9d0', 0.8], ['#435c33', 1], ['#26331f', 1.6], ['#12181b', 2.4]].forEach(([color, width], n) => { g.strokeStyle = color; g.lineWidth = width; g.stroke(pen[n]); });
    }
    // The lines fade to white where the words are
    const fade = (x0, y0, x1, y1, ...s) => { const f = g.createLinearGradient(x0, y0, x1, y1); s.forEach(([p, o]) => f.addColorStop(clamp(p), `rgba(255,255,255,${o})`)); g.fillStyle = f; g.fillRect(0, 0, W, H); };
    if (narrow) fade(0, 0, 0, H, [0, 1], [0.14, 0], [0.5, 0], [0.6, 1]);
    else {
      const c = cx / W, w = (half * 1.2) / W;
      fade(0, 0, W, 0, [0, c - w > 0.06 ? 1 : 0], [c - w - 0.05, c - w > 0.06 ? 1 : 0], [c - w + 0.09, 0], [c + w - 0.09, 0], [c + w + 0.05, c + w < 0.94 ? 1 : 0], [1, c + w < 0.94 ? 1 : 0]);
      fade(0, 0, 0, H, [0, 1], [0.13, 0], [0.88, 0], [1, 0.9]);
    }
  }

  addEventListener('scroll', () => { aim(); if (still) { eased = from + mix; draw(); } }, { passive: true });
  addEventListener('resize', size);
  size(); eased = from + mix;

  // ---- Round cursor with a tail of pixels, baby pink turning light blue. Only with a real mouse ----
  const round = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const tail = document.getElementById('tail'), p = tail.getContext('2d'), ring = document.getElementById('ring'), CELL = 9, LIFE = 1000;
  const PINK = [255, 182, 211], BLUE = [150, 214, 250], pixels = new Map();
  let scale = 1, onLink = false, down = false, dirty = false;
  const drop = (x, y, now) => { // a loose cluster of squares on a grid
    const i = Math.floor(x / CELL), j = Math.floor(y / CELL);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if ((!a && !b) || Math.random() < (a && b ? 0.16 : 0.5)) pixels.set(`${i + a},${j + b}`, { i: i + a, j: j + b, born: now - (a || b ? Math.random() * 260 : 0) });
  };
  if (round) {
    const fit = () => { tail.width = innerWidth; tail.height = innerHeight; }; fit(); addEventListener('resize', fit);
    addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const now = performance.now(), dx = e.clientX - mouse.x, dy = e.clientY - mouse.y, n = mouse.in && !still ? Math.ceil(Math.hypot(dx, dy) / CELL) : 0;
      for (let k = 1; k <= Math.min(n, 160); k++) drop(mouse.x + (dx * k) / n, mouse.y + (dy * k) / n, now);
      mouse.x = e.clientX; mouse.y = e.clientY; mouse.in = true;
      document.documentElement.classList.add('round-cursor'); onLink = !!e.target.closest?.('a, button');
      if (still) ring.style.transform = `translate(${mouse.x}px, ${mouse.y}px)`;
    });
    addEventListener('scroll', () => { if (mouse.in) onLink = !!document.elementFromPoint(mouse.x, mouse.y)?.closest('a, button'); }, { passive: true });
    addEventListener('pointerdown', () => { down = true; }); addEventListener('pointerup', () => { down = false; });
    document.documentElement.addEventListener('pointerleave', () => { mouse.in = false; document.documentElement.classList.remove('round-cursor'); });
  }
  function cursor(now) {
    scale += ((down ? 0.75 : onLink ? 1.6 : 1) - scale) * 0.25;
    ring.style.transform = `translate(${mouse.x}px, ${mouse.y}px) scale(${scale})`;
    if (!pixels.size && !dirty) return;
    p.clearRect(0, 0, tail.width, tail.height); dirty = pixels.size > 0;
    for (const [key, c] of pixels) {
      const age = (now - c.born) / LIFE;
      if (age >= 1) { pixels.delete(key); continue; }
      const m = smooth((age - 0.12) / 0.7), s = Math.ceil(CELL * (age < 0.6 ? 1 : 1 - (age - 0.6) / 0.4) / 3) * 3; // shrinks in steps, like pixels do
      p.fillStyle = `rgb(${PINK.map((v, k) => Math.round(v + (BLUE[k] - v) * m))})`;
      p.fillRect(c.i * CELL + (CELL - s) / 2, c.j * CELL + (CELL - s) / 2, s, s);
    }
  }

  if (still) return;
  let last = performance.now();
  requestAnimationFrame(function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000), ease = 1 - Math.exp(-dt * 6); last = now;
    eased += (from + mix - eased) * ease; rise += (1 - rise) * (1 - Math.exp(-dt * 2.2)); spin += dt * 5;
    mx += ((round ? (mouse.x / W) * 2 - 1 : Math.sin(now / 2600) * 0.6) - mx) * ease * 0.7; my += ((round ? (mouse.y / H) * 2 - 1 : 0) - my) * ease * 0.7;
    near += ((round && mouse.in ? 1 : 0) - near) * ease;
    if (stops.at(-1).el.getBoundingClientRect().top > 0) draw(); // hidden behind the privacy policy otherwise
    cursor(now); requestAnimationFrame(frame);
  });
})();
