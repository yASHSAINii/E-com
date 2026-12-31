// The 3D models on the front page, built from simple solids: x is right, y is up, z comes towards you.
// A model is a list of parts: { p: corners of triangles, n: their normals, color, spin, two, weight }.
window.Models = (() => {
  const TAU = Math.PI * 2;
  const DARK = '#1b2230', CARBON = '#2a3446', GREY = '#66758c', STEEL = '#c9d3de', GREEN = '#3fae2a', LIME = '#5fd13a', COPPER = '#d98a4a', GOLD = '#f0bd3a', RED = '#f5303d', GLASS = '#14386e',
    WHITE = '#eef2f5', SILVER = '#94a3b2', BLUE = '#1467e0';

  // ---- Solids ----
  function grid(us, vs, point) { // a sheet of small triangles; point(u, v) gives [position, normal]
    const at = us.map((u) => vs.map((v) => point(u, v))), p = [], n = [];
    for (let i = 0; i < us.length - 1; i++) for (let j = 0; j < vs.length - 1; j++) {
      const [a, b, c, d] = [at[i][j], at[i + 1][j], at[i + 1][j + 1], at[i][j + 1]];
      for (const [q, m] of [a, b, c, a, c, d]) { p.push(...q); n.push(...m); }
    }
    return { p, n };
  }
  const steps = (from, to, count) => Array.from({ length: count + 1 }, (_, i) => from + ((to - from) * i) / count);
  const join = (...all) => ({ p: all.flatMap((g) => g.p), n: all.flatMap((g) => g.n) });

  function box(w, h, d, r = 0.015) { // with round edges
    const half = [w / 2, h / 2, d / 2]; r = Math.min(r, ...half);
    const stops = half.map((e) => { const s = steps(e - r, e, 2); return [...s.map((v) => -v).reverse(), ...s]; });
    const faces = [];
    for (let axis = 0; axis < 3; axis++) for (const side of [-1, 1]) {
      const a = (axis + 1) % 3, b = (axis + 2) % 3;
      const face = grid(stops[a], stops[b], (u, v) => {
        const q = []; q[axis] = side * half[axis]; q[a] = u; q[b] = v;
        const core = q.map((x, k) => Math.max(r - half[k], Math.min(half[k] - r, x))), out = q.map((x, k) => x - core[k]), len = Math.hypot(...out) || 1;
        return [core.map((c, k) => c + (out[k] / len) * r), out.map((o) => o / len)];
      });
      faces.push(face);
    }
    return join(...faces);
  }
  function lathe(profile, seg = 36) { // turned around the y axis; profile: [radius, height] from the bottom up along the outside
    const rings = [];
    for (let i = 0; i < profile.length - 1; i++) {
      const [r0, y0] = profile[i], [r1, y1] = profile[i + 1], len = Math.hypot(r1 - r0, y1 - y0) || 1, nr = (y1 - y0) / len, ny = (r0 - r1) / len;
      rings.push(grid([0, 1], steps(0, TAU, seg), (t, a) => { const r = r0 + (r1 - r0) * t; return [[Math.cos(a) * r, y0 + (y1 - y0) * t, Math.sin(a) * r], [Math.cos(a) * nr, ny, Math.sin(a) * nr]]; }));
    }
    return join(...rings);
  }
  const rod = (r, h, bevel = Math.min(r, h) * 0.12) => lathe([[0, -h / 2], [r - bevel, -h / 2], [r, -h / 2 + bevel], [r, h / 2 - bevel], [r - bevel, h / 2], [0, h / 2]]);
  const ball = (r) => lathe(steps(-Math.PI / 2, Math.PI / 2, 16).map((a) => [Math.cos(a) * r, Math.sin(a) * r]));
  const ring = (R, r, tall = 1) => lathe(steps(-Math.PI, Math.PI, 16).map((a) => [R + Math.cos(a) * r, Math.sin(a) * r * tall]), 60);
  function tube(path, r) { // a wire through the given points
    const get = (t) => { const i = Math.min(path.length - 2, Math.floor(t)), f = t - i, q = (k) => path[Math.max(0, Math.min(path.length - 1, k))], [a, b, c, d] = [q(i - 1), q(i), q(i + 1), q(i + 2)];
      return b.map((_, k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * f ** 3)); };
    const unit = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    return grid(steps(0, path.length - 1, (path.length - 1) * 8), steps(0, TAU, 10), (t, a) => {
      const c = get(t), dir = unit(get(Math.min(path.length - 1, t + 0.02)).map((v, k) => v - get(Math.max(0, t - 0.02))[k]));
      const side = unit(cross(dir, Math.abs(dir[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])), up = cross(side, dir), n = side.map((s, k) => s * Math.cos(a) + up[k] * Math.sin(a));
      return [c.map((v, k) => v + n[k] * r), n];
    });
  }
  const blade = (reach, chord, dir) => grid(steps(0.08, 1, 14), steps(-0.5, 0.5, 4), (u, v) => { // one twisted propeller blade along x
    const wide = chord * (0.45 + 1.5 * Math.sin(Math.min(1, u * 1.12) * Math.PI) ** 0.8 * (1 - u * 0.45)) * (u > 0.94 ? (1.06 - u) * 8 : 1), pitch = dir * (0.62 - 0.42 * u);
    const s = Math.sin(pitch), c = Math.cos(pitch);
    return [[u * reach, v * wide * s + 0.02 * reach * u, v * wide * c + chord * 0.25 * Math.sin(u * 3)], [0, c, -s]];
  });

  // ---- Putting parts together ----
  function model() {
    const parts = [];
    const place = (q, [a, b, c], [x, y, z]) => {
      let [px, py, pz] = q;
      [py, pz] = [py * Math.cos(a) - pz * Math.sin(a), py * Math.sin(a) + pz * Math.cos(a)];
      [px, pz] = [px * Math.cos(b) + pz * Math.sin(b), -px * Math.sin(b) + pz * Math.cos(b)];
      [px, py] = [px * Math.cos(c) - py * Math.sin(c), px * Math.sin(c) + py * Math.cos(c)];
      return [px + x, py + y, pz + z];
    };
    const add = (shape, color, { at = [0, 0, 0], rot = [0, 0, 0], ...rest } = {}) => {
      const p = [], n = [];
      for (let i = 0; i < shape.p.length; i += 3) { p.push(...place(shape.p.slice(i, i + 3), rot, at)); n.push(...place(shape.n.slice(i, i + 3), rot, [0, 0, 0])); }
      parts.push({ p, n, color, ...rest });
    };
    return { parts, add };
  }
  function motor(m, [x, y, z], s, bell = GREEN) { // a brushless motor, seen from the outside
    const at = (h) => ({ at: [x, y + h * s, z] });
    m.add(rod(s * 0.92, s * 0.22), DARK, { ...at(0.11), metal: 1 });
    m.add(rod(s * 0.62, s * 0.4), COPPER, { ...at(0.4), metal: 1 });
    for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU; m.add(box(s * 0.3, s * 0.32, s * 0.16, s * 0.03), COPPER, { at: [x + Math.cos(a) * s * 0.66, y + s * 0.4, z + Math.sin(a) * s * 0.66], rot: [0, -a, 0], metal: 1 }); }
    m.add(lathe([[s * 0.9, s * 0.56], [s, s * 0.6], [s, s * 1.02], [s * 0.86, s * 1.16], [s * 0.3, s * 1.24], [0, s * 1.24]]), bell, { at: [x, y, z], metal: 1 });
    m.add(ring(s * 0.99, s * 0.035), STEEL, { ...at(0.64), metal: 1 });
    m.add(rod(s * 0.17, s * 0.62), STEEL, { ...at(1.5), metal: 1 });
  }
  function prop(m, [x, y, z], reach, blades, dir, color = CARBON, chord = reach * 0.13, turn = 0.5) {
    const spin = [x, z, dir];
    m.add(rod(reach * 0.09, reach * 0.09), DARK, { at: [x, y, z], spin });
    for (let i = 0; i < blades; i++) m.add(blade(reach, chord, dir), color, { at: [x, y, z], rot: [0, (i / blades) * TAU + turn + x * 2, 0], spin, two: true, weight: 1.5 });
  }

  // ---- The models: white, silver and carbon with one accent colour, like the real things ----
  function cameraDrone() {
    const m = model(), corners = [[-0.7, -0.5], [0.7, -0.5], [-0.7, 0.5], [0.7, 0.5]];
    m.add(box(0.44, 0.17, 0.78, 0.08), '#a3b1bf'); m.add(box(0.34, 0.1, 0.6, 0.05), CARBON, { at: [0, 0.1, -0.04] });
    m.add(box(0.26, 0.035, 0.42, 0.016), GREEN, { at: [0, 0.16, -0.08] }); m.add(box(0.05, 0.012, 0.2, 0.005), WHITE, { at: [0, 0.182, -0.08] });
    for (const x of [-0.226, 0.226]) for (let i = 0; i < 4; i++) m.add(box(0.012, 0.07, 0.025, 0.004), GREY, { at: [x, 0, -0.16 + i * 0.07] });
    for (const x of [-0.12, 0.12]) { m.add(rod(0.035, 0.03), GLASS, { at: [x, 0.02, 0.39], rot: [Math.PI / 2, 0, 0], metal: 1 }); m.add(ring(0.036, 0.007), STEEL, { at: [x, 0.02, 0.404], rot: [Math.PI / 2, 0, 0], metal: 1 }); }
    // The camera on its gimbal
    m.add(box(0.22, 0.03, 0.12, 0.012), GREY, { at: [0, -0.095, 0.3] }); m.add(box(0.03, 0.17, 0.06, 0.012), GREY, { at: [0.125, -0.17, 0.32] }); m.add(box(0.13, 0.03, 0.06, 0.012), GREY, { at: [0.07, -0.1, 0.32] });
    m.add(box(0.19, 0.16, 0.17, 0.035), DARK, { at: [0, -0.2, 0.34], weight: 1.5 });
    m.add(rod(0.066, 0.06), GREY, { at: [0, -0.2, 0.44], rot: [Math.PI / 2, 0, 0], metal: 1, weight: 2 }); m.add(ring(0.055, 0.01), STEEL, { at: [0, -0.2, 0.474], rot: [Math.PI / 2, 0, 0], metal: 1, weight: 3 }); m.add(ball(0.045), GLASS, { at: [0, -0.2, 0.452], metal: 1, weight: 3 });
    corners.forEach(([x, z], i) => {
      const sx = Math.sign(x), sz = Math.sign(z), from = [sx * 0.17, 0.02, sz * 0.24], dx = x - from[0], dz = z - from[2], len = Math.hypot(dx, dz), turn = -Math.atan2(dz, dx);
      m.add(box(len, 0.05, 0.085, 0.022), CARBON, { at: [from[0] + dx / 2, 0.035, from[2] + dz / 2], rot: [0, turn, 0] });
      m.add(box(len * 0.55, 0.012, 0.03, 0.005), GREEN, { at: [from[0] + dx * 0.52, 0.064, from[2] + dz * 0.52], rot: [0, turn, 0] });
      m.add(rod(0.085, 0.07), DARK, { at: [x, 0.03, z] }); motor(m, [x, 0.06, z], 0.072, SILVER); prop(m, [x, 0.185, z], 0.4, 2, i === 0 || i === 3 ? 1 : -1);
      m.add(lathe([[0, -0.3], [0.022, -0.29], [0.028, -0.2], [0.04, 0], [0, 0]]), CARBON, { at: [x, 0.01, z], rot: [sz * -0.12, 0, sx * 0.12] });
      m.add(ball(0.017), sz > 0 ? LIME : RED, { at: [x + sx * 0.08, 0.03, z] });
    });
    return m.parts;
  }
  function fpvDrone({ blades = 3, duct = false, long = 1, color = GREEN, guard = DARK } = {}) {
    const m = model(), a = 0.5 * long, reach = 0.34;
    m.add(box(0.26, 0.022, 0.86, 0.008), CARBON, { at: [0, 0, 0] }); m.add(box(0.2, 0.02, 0.8, 0.008), CARBON, { at: [0, 0.2, 0] });
    for (const x of [-0.08, 0.08]) for (const z of [-0.36, -0.12, 0.12, 0.34]) m.add(rod(0.012, 0.19), GREEN, { at: [x, 0.1, z], metal: 1 });
    for (const [y, c] of [[0.05, '#17804a'], [0.1, '#20262b']]) { m.add(box(0.19, 0.012, 0.19, 0.004), c, { at: [0, y, 0] }); for (let i = 0; i < 6; i++) m.add(box(0.04, 0.02, 0.035, 0.004), DARK, { at: [-0.055 + (i % 3) * 0.055, y + 0.014, i < 3 ? -0.04 : 0.04] }); }
    m.add(box(0.2, 0.15, 0.46, 0.022), '#39413f', { at: [0, 0.29, -0.06] }); m.add(box(0.208, 0.156, 0.34, 0.022), color, { at: [0, 0.29, -0.06] }); // battery
    for (const z of [-0.18, 0.05]) m.add(box(0.216, 0.17, 0.05, 0.014), DARK, { at: [0, 0.285, z] });
    m.add(tube([[0.04, 0.3, -0.29], [0.07, 0.29, -0.4], [0.06, 0.18, -0.46], [0.03, 0.08, -0.4]], 0.014), RED); m.add(tube([[-0.04, 0.3, -0.29], [-0.03, 0.3, -0.42], [-0.02, 0.18, -0.48], [-0.01, 0.08, -0.4]], 0.014), DARK);
    m.add(box(0.13, 0.13, 0.1, 0.02), DARK, { at: [0, 0.11, 0.4], rot: [-0.35, 0, 0] }); m.add(rod(0.045, 0.08), GREY, { at: [0, 0.135, 0.47], rot: [Math.PI / 2 - 0.35, 0, 0], metal: 1 }); m.add(ball(0.036), GLASS, { at: [0, 0.147, 0.5], metal: 1 });
    for (const s of [-1, 1]) m.add(tube([[s * 0.04, 0.12, -0.4], [s * 0.1, 0.24, -0.54], [s * 0.17, 0.42, -0.62]], 0.008), DARK);
    m.add(rod(0.03, 0.07), GREEN, { at: [0, 0.4, -0.44] }); m.add(rod(0.009, 0.24), DARK, { at: [0, 0.27, -0.43] });
    [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz], i) => {
      const x = sx * a * 1.06, z = sz * a, len = Math.hypot(x, z);
      m.add(box(len, 0.034, 0.09, 0.012), CARBON, { at: [x / 2, -0.024, z / 2], rot: [0, -Math.atan2(z, x), 0] });
      m.add(box(0.14, 0.02, 0.05, 0.006), DARK, { at: [x * 0.6, 0.004, z * 0.6], rot: [0, -Math.atan2(z, x), 0] });
      m.add(rod(0.08, 0.034), CARBON, { at: [x, -0.024, z] }); motor(m, [x, -0.005, z], 0.068, SILVER); prop(m, [x, 0.12, z], reach, blades, i === 0 || i === 3 ? 1 : -1, color, reach * 0.15);
      if (duct) { m.add(ring(reach + 0.05, 0.026, 3.2), guard, { at: [x, 0.09, z] }); for (let k = 0; k < 3; k++) { const t = (k / 3) * TAU + 0.4; m.add(box(reach, 0.02, 0.03, 0.006), DARK, { at: [x + Math.cos(t) * reach * 0.52, 0, z + Math.sin(t) * reach * 0.52], rot: [0, -t, 0] }); } }
    });
    return m.parts;
  }
  function cell(m, x, z, r, h, wrap, y = 0) { // one lithium-ion cell, standing
    m.add(lathe([[0, -h / 2], [r * 0.9, -h / 2], [r, -h / 2 + r * 0.1], [r, h / 2 - r * 0.32], [r * 0.95, h / 2 - r * 0.26], [r * 0.95, h / 2 - r * 0.2], [r, h / 2 - r * 0.12], [r * 0.96, h / 2], [r * 0.7, h / 2]]), wrap, { at: [x, y, z] });
    m.add(lathe([[r * 0.72, h / 2 - r * 0.02], [r * 0.44, h / 2 - r * 0.02], [r * 0.42, h / 2 + r * 0.16], [r * 0.36, h / 2 + r * 0.2], [0, h / 2 + r * 0.2]]), STEEL, { at: [x, y, z], metal: 1, weight: 1.4 });
    m.add(lathe([[r * 1.004, -h * 0.2], [r * 1.004, h * 0.12]]), '#e6e9e2', { at: [x, y, z] });
  }
  function lipo(m, [x, y, z], [w, h, d], label = GREEN) { // a pack with its wires, lying on its side
    m.add(box(w, h, d, 0.04), '#30373a', { at: [x, y, z] }); m.add(box(w * 0.62, h * 1.012, d * 1.012, 0.04), label, { at: [x, y, z] }); m.add(box(w * 0.05, h * 1.02, d * 1.02, 0.04), '#e6e9e2', { at: [x + w * 0.2, y, z] });
    const e = x + w / 2, k = Math.min(1, h * 2.6);
    m.add(tube([[e - 0.02, y + h * 0.2, z + 0.05], [e + 0.14, y + h * 0.26, z + 0.07], [e + 0.24, y - h * 0.1, z + 0.12], [e + 0.2, y - h * 0.3, z + d * 0.62]], 0.026 * k), RED); m.add(tube([[e - 0.02, y + h * 0.2, z - 0.05], [e + 0.18, y + h * 0.28, z - 0.03], [e + 0.31, y - h * 0.1, z + 0.08], [e + 0.27, y - h * 0.3, z + d * 0.62]], 0.026 * k), DARK);
    m.add(box(0.15, 0.08, 0.14, 0.02), GOLD, { at: [e + 0.235, y - h * 0.3, z + d * 0.62 + 0.06] });
    for (let i = 0; i < 5; i++) m.add(tube([[e - 0.02, y + h * 0.32, z - d * 0.25 + i * 0.016], [e + 0.12, y + h * 0.42, z - d * 0.3 + i * 0.016], [e + 0.2, y + h * 0.3, z - d * 0.46 + i * 0.016]], 0.007), [RED, STEEL, LIME, GOLD, DARK][i]);
    m.add(box(0.05, 0.045, 0.1, 0.01), '#e6e9e2', { at: [e + 0.22, y + h * 0.27, z - d * 0.46 + 0.032] });
  }
  function batteries() {
    const m = model();
    lipo(m, [-0.12, 0.0, -0.2], [1.12, 0.36, 0.44], SILVER);
    [[-0.62, 0.42, GREEN], [-0.3, 0.46, GREEN], [0.02, 0.42, GREEN], [0.34, 0.46, GREEN]].forEach(([x, z, c]) => cell(m, x, z, 0.125, 0.9, c, 0.0));
    return m.parts.map((part) => ({ ...part, p: part.p.map((v, i) => (i % 3 === 0 ? v + 0.04 : v)) }));
  }
  function parts() {
    const m = model();
    motor(m, [-0.42, -0.42, 0.3], 0.3, SILVER); prop(m, [0.1, 0.42, -0.12], 0.72, 3, 1, GREEN, 0.12);
    m.add(box(0.52, 0.03, 0.52, 0.01), '#17804a', { at: [0.42, -0.28, 0.32], rot: [0.5, 0.3, 0] });
    const board = (x, z, w, d, c, h = 0.05) => { // chips on the tilted board
      const a = 0.5, b = 0.3, y0 = 0.015 + h / 2, y1 = y0 * Math.cos(a) - z * Math.sin(a), z1 = y0 * Math.sin(a) + z * Math.cos(a);
      m.add(box(w, h, d, 0.006), c, { at: [0.42 + x * Math.cos(b) + z1 * Math.sin(b), -0.28 + y1, 0.32 - x * Math.sin(b) + z1 * Math.cos(b)], rot: [a, b, 0], weight: 1.4 }); };
    board(0, 0, 0.16, 0.16, DARK); board(-0.16, 0.1, 0.08, 0.1, DARK); board(0.16, -0.08, 0.09, 0.12, DARK); board(0.15, 0.15, 0.05, 0.05, STEEL); board(-0.16, -0.12, 0.06, 0.06, STEEL);
    for (const x of [-0.12, 0, 0.12]) { board(x, 0.235, 0.09, 0.05, '#e6e9e2', 0.06); board(x, -0.235, 0.09, 0.05, GOLD, 0.03); }
    for (const [x, y, z] of [[-0.75, 0.2, 0.1], [0.82, 0.1, 0.1], [-0.05, -0.55, 0.62]]) { m.add(rod(0.06, 0.06), STEEL, { at: [x, y, z], rot: [0.4, 0, 0.3], metal: 1, weight: 2 }); m.add(rod(0.03, 0.2), GREY, { at: [x + 0.036, y - 0.11, z - 0.045], rot: [0.4, 0, 0.3], metal: 1, weight: 2 }); }
    return m.parts;
  }

  return { cameraDrone, fpvDrone, batteries, parts, kit: { model, box, lathe, rod, ball, ring, tube, blade, motor, prop, cell, lipo, TAU, DARK, CARBON, GREY, STEEL, GREEN, LIME, COPPER, GOLD, RED, GLASS, WHITE, SILVER, BLUE } };
})();
