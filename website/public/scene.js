// The particles on the front page. Every model from models.js becomes a cloud of points on its surface: lit, turning in 3D,
// and blown apart into the next model while the page scrolls. A section says where its model goes with <div class="stage" data-model="...">.
(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches, small = innerWidth < 800;
  const COUNT = small ? 70000 : 170000, DUST = small ? 45 : 120, WASH = small ? 500 : 1400;
  const canvas = document.getElementById('scene'), gl = canvas.getContext('webgl2', { alpha: true, antialias: false, powerPreference: 'high-performance' });
  if (!gl) { document.documentElement.classList.add('flat'); return; } // the style sheet shows pictures instead
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), smooth = (v) => { const t = clamp(v); return t * t * (3 - 2 * t); };

  // grain: bigger points for a model with a lot of surface, turn: around the upright axis, tilt: seen from above, sway: how far it turns back and forth, y: moves it up
  const MODELS = {
    camera: { make: Models.cameraDrone, turn: -0.55, tilt: 0.42, sway: 0.3, fly: 1, y: 0.05, rotors: [[-0.7, -0.5], [0.7, -0.5], [-0.7, 0.5], [0.7, 0.5]] },
    fpv: { make: Models.fpvDrone, turn: 0.6, tilt: 0.5, sway: 0.35, fly: 1, y: -0.05, rotors: [[-0.53, -0.5], [0.53, -0.5], [-0.53, 0.5], [0.53, 0.5]] },
    batteries: { make: Models.batteries, turn: -0.5, tilt: 0.38, sway: 0.4, fly: 0, y: 0, grain: 1.4 },
    parts: { make: Models.parts, turn: 0.25, tilt: 0.42, sway: 0.4, fly: 0, y: 0 },
  };

  // ---- Points spread evenly over the surface of a model: position, normal, colour, spin (centre x and z, direction) ----
  const FLOATS = 12;
  function scatter(parts) {
    let total = 0; const sums = [], where = [];
    parts.forEach((part, k) => { for (let i = 0; i < part.p.length; i += 9) {
      const p = part.p, ax = p[i + 3] - p[i], ay = p[i + 4] - p[i + 1], az = p[i + 5] - p[i + 2], bx = p[i + 6] - p[i], by = p[i + 7] - p[i + 1], bz = p[i + 8] - p[i + 2];
      total += Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) * (part.weight ?? 1); sums.push(total); where.push(k, i);
    } });
    const colors = parts.map((part) => [1, 3, 5].map((i) => (parseInt(part.color.slice(i, i + 2), 16) / 255) ** 2.2)), out = new Float32Array(COUNT * FLOATS);
    for (let n = 0; n < COUNT; n++) {
      const target = Math.random() * total; let lo = 0, hi = sums.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (sums[mid] < target) lo = mid + 1; else hi = mid; }
      const k = where[lo * 2], i = where[lo * 2 + 1], part = parts[k], o = n * FLOATS;
      let u = Math.random(), v = Math.random(); if (u + v > 1) { u = 1 - u; v = 1 - v; }
      for (let c = 0; c < 3; c++) {
        out[o + c] = part.p[i + c] * (1 - u - v) + part.p[i + 3 + c] * u + part.p[i + 6 + c] * v;
        out[o + 3 + c] = part.n[i + c] * (1 - u - v) + part.n[i + 3 + c] * u + part.n[i + 6 + c] * v;
        out[o + 6 + c] = colors[k][c] + (part.metal ? 2 : 0); // above 2: metal, which shines
        out[o + 9 + c] = part.spin ? part.spin[c] : 0;
      }
    }
    return out;
  }

  // ---- Shaders ----
  const COMMON = `#version 300 es
    precision highp float;
    uniform vec2 uView; uniform vec3 uPlace; uniform mat3 uRot; uniform float uTime, uDpr;
    const float FAR = 4.6;
    vec4 project(vec3 p, out float near) { // perspective around the place of the model on the screen
      near = FAR / (FAR - p.z); vec2 px = uPlace.xy + vec2(p.x, -p.y) * uPlace.z * near;
      return vec4(px.x / uView.x * 2. - 1., 1. - px.y / uView.y * 2., clamp(-p.z / 4., -.99, .99), 1.);
    }`;
  const SOLID = [`${COMMON}
    layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNor; layout(location=2) in vec3 aCol; layout(location=3) in vec3 aSpin;
    layout(location=4) in vec3 bPos; layout(location=5) in vec3 bNor; layout(location=6) in vec3 bCol; layout(location=7) in vec3 bSpin;
    layout(location=8) in vec4 aRnd;
    uniform float uMix, uIntro, uSize; uniform vec3 uMouse;
    out vec3 vColor;
    void turn(inout vec3 p, inout vec3 n, vec3 s) { // propellers: each point trails a little behind, which blurs the blade
      if (s.z == 0.) return;
      float a = s.z * (uTime * 17. - aRnd.y * .34), c = cos(a), d = sin(a); mat2 r = mat2(c, d, -d, c);
      p.xz = r * (p.xz - s.xy) + s.xy; n.xz = r * n.xz;
    }
    vec3 flow(vec3 p) { // swirling air
      vec3 q = p * 2.1 + vec3(0., uTime * .25, 0.);
      return vec3(sin(q.y * 1.7 + q.z) + cos(q.z * 2.3), sin(q.z * 1.9 + q.x) + cos(q.x * 2.1), sin(q.x * 1.8 + q.y) + cos(q.y * 2.2)) * .5;
    }
    void main() {
      vec3 p = aPos, n = aNor, p2 = bPos, n2 = bNor; turn(p, n, aSpin); turn(p2, n2, bSpin);
      float m = smoothstep(aRnd.x * .45, aRnd.x * .45 + .55, uMix), loose = sin(m * 3.14159);
      float bladed = m < .5 ? aSpin.z : bSpin.z;
      p = mix(p, p2, m); n = normalize(mix(n, n2, m) + 1e-4);
      vec3 col = mix(aCol, bCol, step(.5, m)); float metal = step(1.9, col.r); col -= 2. * metal;
      float start = 1. - smoothstep(aRnd.x * .5, aRnd.x * .5 + .5, uIntro); loose = max(loose, start);
      vec3 away = vec3(aRnd.y - .5, aRnd.z - .5, aRnd.w - .5) * 2.;
      p += (flow(p + away * .3) * .42 + away * .5) * loose * (.5 + aRnd.w);
      float shed = step(.985, aRnd.w), life = fract(uTime * (.09 + aRnd.y * .1) + aRnd.z); // a few always come off
      p += shed * (n * .5 + flow(p) * .28) * life * life;
      p = uRot * p; n = uRot * n;
      vec3 eye = normalize(vec3(0., 0., FAR) - p);
      float front = dot(n, eye); if (bladed != 0.) { n *= sign(front); front = abs(front); }
      float near; gl_Position = project(p, near);
      vec2 px = uPlace.xy + vec2(p.x, -p.y) * uPlace.z * near, d = px - uMouse.xy; // the pointer pushes the air aside
      float reach = uPlace.z * .3, push = uMouse.z * exp(-dot(d, d) / (reach * reach)) * step(.55, aRnd.z) * aRnd.y;
      px += normalize(d + .01) * push * reach * .55; gl_Position.xy = vec2(px.x / uView.x * 2. - 1., 1. - px.y / uView.y * 2.);
      if (front < 0. && loose < .05 && push < .02 && shed < .5) gl_Position = vec4(2., 2., 2., 1.); // the far side is hidden
      // Light: a warm lamp up on the left, the sky, light from the floor and a bright rim
      vec3 lamp = normalize(vec3(-.55, .8, .62)), half_ = normalize(lamp + eye);
      float key = max(dot(n, lamp), 0.), sky = n.y * .5 + .5, rim = pow(1. - clamp(front, 0., 1.), 3.);
      float shine = pow(max(dot(n, half_), 0.), mix(26., 60., metal)) * mix(.35, 1.1, metal);
      vec3 lit = col * (key * vec3(2.2, 2.12, 2.) + sky * vec3(.62, .7, .8) + .16) + shine * vec3(1., .97, .92) + rim * mix(.1, .3, metal) * vec3(.8, .95, 1.);
      lit = mix(lit, col * 1.5 + .06, loose * .6); lit = lit / (1. + lit * .3);
      vColor = pow(lit, vec3(1. / 2.2)) * (.94 + aRnd.y * .12);
      gl_PointSize = uSize * near * near * (.75 + aRnd.w * .5) * (1. - shed * life * .8) * (1. - loose * .25) * uDpr;
    }`, `#version 300 es
    precision mediump float; in vec3 vColor; out vec4 color;
    void main() { vec2 q = gl_PointCoord - .5; if (dot(q, q) > .25) discard; color = vec4(vColor, 1.); }`];
  // Dust in the air, out of focus when far from the middle, and the wind below the propellers
  const AIR = [`${COMMON}
    layout(location=0) in vec4 aRnd; layout(location=1) in vec3 aWash;
    uniform float uFly, uScroll; out vec4 vColor; out float vSoft;
    void main() {
      if (aWash.z > 0.) {
        float life = fract(uTime * (.35 + aRnd.x * .4) + aRnd.y), a = aRnd.z * 6.283 + life * 2.5, r = sqrt(aRnd.w) * .36 * (1. + life * .7);
        vec3 p = uRot * vec3(aWash.x + cos(a) * r, .1 - life * 1.15, aWash.y + sin(a) * r); float near;
        gl_Position = project(p, near); gl_PointSize = (1.3 + aRnd.x * 1.4) * near * uDpr; vSoft = .1;
        vColor = vec4(.2, .5, .95, uFly * .5 * smoothstep(0., .15, life) * (1. - life)); return;
      }
      float z = aRnd.z * 2. - 1.; vec2 q = fract(aRnd.xy + vec2(sin(uTime * .11 + aRnd.w * 9.) * .02, -uTime * .006 * (1. + aRnd.w) - uScroll * (.12 + .3 * aRnd.z)));
      gl_Position = vec4(q.x * 2. - 1., 1. - q.y * 2., .98, 1.); float blur = abs(z);
      gl_PointSize = (2. + blur * blur * 15.) * uDpr; vSoft = blur; vec3 tint = aRnd.w < .4 ? vec3(.25, .7, .16) : aRnd.w < .7 ? vec3(1., .45, .1) : vec3(.1, .45, 1.); vColor = vec4(tint, mix(.5, .1, blur));
    }`, `#version 300 es
    precision mediump float; in vec4 vColor; in float vSoft; out vec4 color;
    void main() { float d = length(gl_PointCoord - .5) * 2., a = vColor.a * (1. - smoothstep(.75 - vSoft * .5, 1., d)); color = vec4(vColor.rgb * a, a); }`];
  function program([vertex, fragment]) {
    const p = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(p, s); }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'shader');
    const names = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const { name } = gl.getActiveUniform(p, i); names[name] = gl.getUniformLocation(p, name); }
    return { p, u: names };
  }

  let solid, air, buffers, pairs, rnd, airVao;
  const points = {}; // the points of each model, made when it is first needed
  const buffer = (data) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; };
  const attribute = (slot, size, stride = 0, offset = 0) => { gl.enableVertexAttribArray(slot); gl.vertexAttribPointer(slot, size, gl.FLOAT, false, stride * 4, offset * 4); };
  function setup() {
    solid = program(SOLID); air = program(AIR); buffers = {}; pairs = {};
    rnd = buffer(Float32Array.from({ length: COUNT * 4 }, Math.random));
    airVao = gl.createVertexArray(); gl.bindVertexArray(airVao); buffer(Float32Array.from({ length: (DUST + WASH) * 4 }, Math.random)); attribute(0, 4);
    gl.bindVertexArray(null);
  }
  const washBuffers = {};
  function wash(name) { // which propeller each bit of wind belongs to
    if (washBuffers[name]) return washBuffers[name];
    const data = new Float32Array((DUST + WASH) * 3), r = MODELS[name].rotors;
    for (let i = DUST; i < DUST + WASH; i++) data.set([...r[i % r.length], 1], i * 3);
    return (washBuffers[name] = buffer(data));
  }
  function load(name) { return (buffers[name] ??= buffer((points[name] ??= scatter(MODELS[name].make())))); }
  function pair(a, b) { // both models side by side, so that the graphics card can blend them
    const key = `${a} ${b}`; if (pairs[key]) return pairs[key];
    const bufs = [load(a), load(b)], vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    bufs.forEach((buf, k) => { gl.bindBuffer(gl.ARRAY_BUFFER, buf); for (let i = 0; i < 4; i++) attribute(k * 4 + i, 3, FLOATS, i * 3); });
    gl.bindBuffer(gl.ARRAY_BUFFER, rnd); attribute(8, 4); gl.bindVertexArray(null);
    return (pairs[key] = vao);
  }
  try { setup(); } catch (e) { console.error(e); document.documentElement.classList.add('flat'); return; }

  // ---- Where the page is ----
  const stages = [...document.querySelectorAll('.stage')].map((el) => ({ el, name: el.dataset.model })), last = stages.length - 1, end = document.getElementById('privacy');
  const mouse = { x: 0, y: 0, on: 0, px: 0, py: 0, force: 0 };
  let W, H, dpr, intro = still ? 1 : 0, time = 0, from = 0, mix = 0, lookX = 0, lookY = 0;
  function size() {
    W = canvas.clientWidth; H = canvas.clientHeight; dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }
  function draw(dt) {
    const rects = stages.map(({ el }) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, half: Math.min(r.width, r.height * 1.25) / 2 }; });
    const middle = innerHeight / 2; from = Math.max(0, rects.findLastIndex((r) => r.y <= middle)); const to = Math.min(last, from + 1);
    const way = to === from ? 0 : clamp((middle - rects[from].y) / (rects[to].y - rects[from].y)); // 0 at this stage, 1 at the next
    const goal = smooth((way - 0.28) / 0.44), A = rects[from], B = rects[to], a = MODELS[stages[from].name], b = MODELS[stages[to].name];
    mix = goal; const lerp = (x, y) => x + (y - x) * mix;
    const ease = 1 - Math.exp(-dt * 4); lookX += (mouse.on * (mouse.x / W - 0.5) - lookX) * ease; lookY += (mouse.on * (mouse.y / H - 0.5) - lookY) * ease;
    mouse.px += (mouse.x - mouse.px) * (1 - Math.exp(-dt * 9)); mouse.py += (mouse.y - mouse.py) * (1 - Math.exp(-dt * 9)); mouse.force += (mouse.on - mouse.force) * ease;
    const fly = lerp(a.fly, b.fly), half = lerp(A.half, B.half) * 0.86;
    const yaw = lerp(a.turn, b.turn) + Math.sin(time * 0.35) * lerp(a.sway, b.sway) + lookX * 0.9, pitch = lerp(a.tilt, b.tilt) + lookY * 0.5 + Math.sin(time * 0.9) * 0.03 * fly, roll = Math.sin(time * 0.7) * 0.045 * fly;
    const place = [lerp(A.x, B.x), lerp(A.y, B.y) - (lerp(a.y, b.y) + Math.sin(time * 1.1) * 0.03 * fly) * half, half];
    const [sy, cy, sx, cx, sz, cz] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch), Math.sin(roll), Math.cos(roll)];
    const rot = [cz * cy, sz * cy * cx + sy * sx, sz * cy * sx - sy * cx, -sz, cz * cx, cz * sx, cz * sy, sz * sy * cx - cy * sx, sz * sy * sx + cy * cx]; // roll, then yaw, then pitch; column by column

    gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const common = ({ p, u }) => { gl.useProgram(p); gl.uniform2f(u.uView, W, H); gl.uniform3f(u.uPlace, ...place); gl.uniformMatrix3fv(u.uRot, false, rot); gl.uniform1f(u.uTime, time); gl.uniform1f(u.uDpr, dpr); };
    if (place[1] > -half * 1.6 && place[1] < H + half * 1.6) {
      gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); common(solid);
      gl.uniform1f(solid.u.uMix, stages[from].name === stages[to].name ? 0 : mix); gl.uniform1f(solid.u.uIntro, intro);
      gl.uniform1f(solid.u.uSize, clamp((half / 300) * Math.sqrt(170000 / COUNT) * 2.15, 1.2, 4) * lerp(a.grain ?? 1, b.grain ?? 1)); gl.uniform3f(solid.u.uMouse, mouse.px, mouse.py, mouse.force);
      gl.bindVertexArray(pair(stages[from].name, stages[to].name)); gl.drawArrays(gl.POINTS, 0, COUNT);
    }
    gl.enable(gl.DEPTH_TEST); gl.depthMask(false); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); common(air);
    const flyer = a.rotors && (mix < 0.5 || !b.rotors) ? stages[from].name : b.rotors ? stages[to].name : null;
    gl.uniform1f(air.u.uFly, flyer ? Math.max(0, fly * 2 - 1) * intro : 0); gl.uniform1f(air.u.uScroll, scrollY / H); gl.bindVertexArray(airVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, wash(flyer ?? 'camera')); attribute(1, 3);
    gl.drawArrays(gl.POINTS, 0, DUST + (flyer ? WASH : 0)); gl.bindVertexArray(null); gl.depthMask(true);
  }

  // ---- Running ----
  let lost = false, before = 0, queued = false;
  const redraw = () => { if (!still || queued || lost) return; queued = true; requestAnimationFrame(() => { queued = false; draw(1); }); };
  size(); addEventListener('resize', () => { size(); redraw(); });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; });
  canvas.addEventListener('webglcontextrestored', () => { for (const k in washBuffers) delete washBuffers[k]; setup(); lost = false; redraw(); });
  if (still) { time = 1; draw(1); addEventListener('scroll', redraw, { passive: true }); return; }
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    addEventListener('pointermove', (e) => { if (!mouse.on) { mouse.px = e.clientX; mouse.py = e.clientY; } mouse.x = e.clientX; mouse.y = e.clientY; mouse.on = 1; }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => { mouse.on = 0; });
  }
  requestAnimationFrame(function frame(now) {
    const dt = Math.min(0.05, (now - (before || now)) / 1000); before = now;
    if (!lost && end.getBoundingClientRect().top > 0) { time += dt; intro = Math.min(1, intro + dt / 1.9); draw(dt); } // hidden behind the privacy policy otherwise
    requestAnimationFrame(frame);
  });
  // The other models are worked out while nothing else is going on
  const idle = window.requestIdleCallback ?? ((f) => setTimeout(f, 300)), rest = stages.map((s) => s.name);
  idle(function next() { const name = rest.shift(); if (!name) return; if (!lost) load(name); idle(next); });
})();
