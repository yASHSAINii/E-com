import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const canvas = document.getElementById('scene');
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const smooth = (v) => { const t = clamp(v); return t * t * (3 - 2 * t); };

// ---- Round cursor: only with a real mouse ----
if (matchMedia('(hover: hover) and (pointer: fine)').matches && !still) {
  const ring = document.getElementById('ring'), dot = document.getElementById('dot');
  let x = 0, y = 0, rx = 0, ry = 0, scale = 1, seen = false;
  addEventListener('pointermove', (e) => {
    x = e.clientX; y = e.clientY;
    if (!seen) { seen = true; rx = x; ry = y; document.documentElement.classList.add('round-cursor'); }
    ring.classList.toggle('on-link', !!e.target.closest?.('a, button'));
  });
  const over = () => { if (seen) ring.classList.toggle('on-link', !!document.elementFromPoint(x, y)?.closest('a, button')); };
  addEventListener('scroll', over, { passive: true });
  addEventListener('pointerdown', () => ring.classList.add('down'));
  addEventListener('pointerup', () => ring.classList.remove('down'));
  document.documentElement.addEventListener('pointerleave', () => { seen = false; document.documentElement.classList.remove('round-cursor'); });
  (function follow() {
    rx += (x - rx) * 0.2; ry += (y - ry) * 0.2;
    const want = ring.classList.contains('down') ? 0.8 : ring.classList.contains('on-link') ? 1.7 : 1;
    scale += (want - scale) * 0.2;
    ring.style.transform = `translate(${rx}px, ${ry}px) scale(${scale})`;
    dot.style.transform = `translate(${x}px, ${y}px)`;
    requestAnimationFrame(follow);
  })();
}

let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' }); } catch { document.body.classList.add('no-3d'); }
if (renderer) start();

function start() {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1, 0.1, 80);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.55;
  const key = new THREE.DirectionalLight('#fff4dc', 3.2); key.position.set(4, 6, 5);
  const rim = new THREE.DirectionalLight('#a9d07c', 3.5); rim.position.set(-5, 2.5, -5);
  scene.add(key, rim);

  // ---- The drone. Every part knows where it goes when the drone comes apart ----
  const shell = new THREE.MeshStandardMaterial({ color: '#2b332e', roughness: 0.42, metalness: 0.35 });
  const dark = new THREE.MeshStandardMaterial({ color: '#121614', roughness: 0.55, metalness: 0.3 });
  const olive = new THREE.MeshStandardMaterial({ color: '#6f8f4c', roughness: 0.45, metalness: 0.25 });
  const metal = new THREE.MeshStandardMaterial({ color: '#b9beb6', roughness: 0.25, metalness: 0.95 });
  const glass = new THREE.MeshPhysicalMaterial({ color: '#0b1512', roughness: 0.05, metalness: 0.2, clearcoat: 1 });
  const lamp = (c) => new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 2.4 });
  const drone = new THREE.Group(), parts = [], rotors = [], blurs = [];
  scene.add(drone);
  const mesh = (geometry, material, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geometry, material); m.position.set(x, y, z); return m; };
  const part = (away, ...children) => { const g = new THREE.Group(); g.add(...children); drone.add(g); parts.push({ g, away: new THREE.Vector3(...away) }); return g; };

  part([0, 0, 0], mesh(new RoundedBoxGeometry(0.92, 0.2, 1.5, 5, 0.09), dark));
  const lid = mesh(new RoundedBoxGeometry(0.8, 0.17, 1.02, 5, 0.08), shell, 0, 0.17, 0.2);
  part([0, 1.05, 0], lid, mesh(new RoundedBoxGeometry(0.09, 0.02, 0.8, 2, 0.01), olive, 0, 0.26, 0.2));
  part([0, -0.55, 0], ...[-1, 1].flatMap((s) => {
    const leg = mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.5, 10), dark, s * 0.44, -0.3, 0.3), back = mesh(leg.geometry, dark, s * 0.44, -0.3, -0.35);
    leg.rotation.z = back.rotation.z = s * 0.3;
    const foot = mesh(new THREE.CapsuleGeometry(0.028, 1.05, 4, 10), olive, s * 0.52, -0.54, -0.02); foot.rotation.x = Math.PI / 2;
    return [leg, back, foot];
  }));

  // Camera at the front
  const eye = mesh(new THREE.SphereGeometry(0.19, 32, 24), shell), lens = mesh(new THREE.CylinderGeometry(0.12, 0.13, 0.12, 32), dark, 0, 0, 0.16), pane = mesh(new THREE.SphereGeometry(0.1, 32, 16), glass, 0, 0, 0.19);
  const hoop = mesh(new THREE.TorusGeometry(0.122, 0.012, 10, 40), olive, 0, 0, 0.222); lens.rotation.x = Math.PI / 2;
  const gimbal = new THREE.Group(); gimbal.add(eye, lens, pane, hoop); gimbal.position.set(0, -0.12, 0.84);
  part([0, -0.12, 0.8], gimbal, mesh(new RoundedBoxGeometry(0.46, 0.06, 0.14, 3, 0.025), dark, 0, 0.04, 0.78));

  // Battery, in from the back
  const battery = part([0, 0.45, -1.15], mesh(new RoundedBoxGeometry(0.62, 0.26, 0.62, 5, 0.06), shell, 0, 0.18, -0.52), mesh(new RoundedBoxGeometry(0.635, 0.07, 0.4, 3, 0.02), olive, 0, 0.18, -0.52));
  const cells = [0, 1, 2, 3].map((i) => mesh(new THREE.BoxGeometry(0.07, 0.025, 0.01), lamp('#c8f08a'), -0.15 + i * 0.1, 0.25, -0.834));
  battery.add(...cells, mesh(new RoundedBoxGeometry(0.2, 0.05, 0.08, 2, 0.02), metal, 0, 0.17, -0.2));

  // Arms, motors, propellers
  const blade = (() => {
    const s = new THREE.Shape(); s.moveTo(0, -0.028); s.bezierCurveTo(0.2, -0.1, 0.45, -0.085, 0.7, -0.02); s.quadraticCurveTo(0.725, 0.005, 0.69, 0.018); s.bezierCurveTo(0.45, 0.045, 0.2, 0.05, 0, 0.028);
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.01, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 1, curveSegments: 14 }); g.rotateX(-Math.PI / 2 + 0.17); return g;
  })();
  const haze = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { power: { value: 1 } },
    vertexShader: 'varying vec2 p; void main(){ p = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'varying vec2 p; uniform float power; void main(){ float r = length(p) / .72; float a = smoothstep(.1, .5, r) * .1 + smoothstep(.9, .97, r) * smoothstep(1., .98, r) * .35; gl_FragColor = vec4(.72, .83, .6, a * power); }' });
  for (const [sx, sz] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
    const from = new THREE.Vector3(sx * 0.36, 0.03, sz * 0.45), to = new THREE.Vector3(sx * 1.22, 0.1, sz * 1.05);
    const span = to.clone().sub(from), arm = mesh(new THREE.CylinderGeometry(0.05, 0.085, span.length(), 14), shell);
    arm.position.copy(from).addScaledVector(span, 0.5); arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), span.clone().normalize());
    const band = mesh(new THREE.CylinderGeometry(0.064, 0.068, 0.1, 14), olive); band.position.copy(from).addScaledVector(span, 0.66); band.quaternion.copy(arm.quaternion);
    part([sx * 0.42, 0, sz * 0.3], arm, band);
    part([sx * 0.8, 0.22, sz * 0.58], mesh(new THREE.CylinderGeometry(0.135, 0.12, 0.13, 28), dark, to.x, 0.13, to.z), mesh(new THREE.CylinderGeometry(0.125, 0.135, 0.12, 28), metal, to.x, 0.255, to.z),
      mesh(new THREE.SphereGeometry(0.03, 12, 8), lamp(sz > 0 ? '#c8f08a' : '#ff6a4d'), to.x, 0.035, to.z));
    const spin = new THREE.Group(), other = mesh(blade, dark); other.rotation.y = Math.PI;
    spin.add(mesh(blade, dark), other, mesh(new THREE.CylinderGeometry(0.045, 0.06, 0.07, 20), olive)); spin.position.set(to.x, 0.36, to.z); spin.rotation.y = sx * 0.6 + sz;
    const blur = mesh(new THREE.CircleGeometry(0.72, 48), haze, to.x, 0.37, to.z); blur.rotation.x = -Math.PI / 2;
    part([sx * 0.8, 0.85, sz * 0.58], spin, blur);
    rotors.push({ spin, way: sx * sz }); blurs.push(blur);
  }

  // ---- The ground: a map with contour lines passing below ----
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(60, 44, 150, 110), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { go: { value: 0 }, show: { value: 1 } },
    vertexShader: `uniform float go; varying float h; varying float far;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
      float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
      void main(){ vec2 q = position.xy * .2 + vec2(0., go); h = noise(q) * .66 + noise(q * 2.1 + 7.) * .27 + noise(q * 4.3) * .07;
        vec4 v = modelViewMatrix * vec4(position.xy, h * 3.4, 1.); far = -v.z; gl_Position = projectionMatrix * v; }`,
    fragmentShader: `uniform float show; varying float h; varying float far;
      void main(){ float s = h * 22., w = fwidth(s), d = abs(fract(s - .5) - .5) / max(w, .0001); float line = 1. - min(d, 1.);
        float bold = step(.5, 1. - min(abs(fract(s / 5. - .5) - .5) / max(w / 5., .0001), 1.) + .001) ;
        float fade = smoothstep(34., 9., far) * smoothstep(1.2, .5, w); gl_FragColor = vec4(mix(vec3(.3, .4, .22), vec3(.52, .66, .38), bold), line * fade * show * .75); }` }));
  ground.rotation.x = -Math.PI / 2; ground.position.set(0, -4.6, -10); scene.add(ground);

  // ---- One pose per section; scrolling moves from one to the next ----
  // x, y: place on the screen (-1..1); size; turn, tilt; apart: how far the parts are; out: battery only; spin: propellers
  const POSES = { hero: { x: 0.47, y: 0.02, size: 0.98, turn: -0.62, tilt: 0.3, apart: 0, out: 0, spin: 1, ground: 1 }, drones: { x: -0.46, y: 0, size: 1.04, turn: 0.75, tilt: 0.52, apart: 0, out: 0, spin: 1, ground: 0.8 },
    batteries: { x: 0.48, y: -0.02, size: 1.06, turn: 2.5, tilt: 0.42, apart: 0, out: 1, spin: 0, ground: 0.35 }, parts: { x: -0.4, y: -0.04, size: 0.76, turn: 3.9, tilt: 0.5, apart: 1, out: 0, spin: 0, ground: 0.2 },
    contact: { x: 0.45, y: 0.06, size: 0.8, turn: 5.6, tilt: 0.22, apart: 0, out: 0, spin: 1, ground: 1 }, end: { x: 0.45, y: 2.6, size: 0.6, turn: 6.2, tilt: -0.2, apart: 0, out: 0, spin: 1, ground: 0.6 } };
  const stops = [...document.querySelectorAll('[data-pose]')].map((el) => ({ el, pose: POSES[el.dataset.pose] }));
  const now = { ...POSES.hero }, want = { ...POSES.hero };
  let narrow = false, W = 1, H = 1;
  const size = () => {
    W = innerWidth; H = canvas.clientHeight; narrow = W < 800;
    renderer.setPixelRatio(Math.min(devicePixelRatio, narrow ? 1.6 : 1.8)); renderer.setSize(W, H, false);
    camera.aspect = W / H; camera.updateProjectionMatrix(); aim();
  };
  function aim() {
    const mid = innerHeight / 2, at = stops.map((s) => { const r = s.el.getBoundingClientRect(); return r.top + Math.min(r.height, innerHeight) / 2 - mid; });
    let i = at.findLastIndex((v) => v <= 0); if (i < 0) i = 0;
    const next = Math.min(i + 1, stops.length - 1), t = next === i ? 0 : smooth((-at[i] / (at[next] - at[i]) - 0.15) / 0.7);
    for (const k in want) want[k] = stops[i].pose[k] + (stops[next].pose[k] - stops[i].pose[k]) * t;
    if (still) draw(0, true);
  }
  const mouse = { x: 0, y: 0, sx: 0, sy: 0 };
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') { mouse.x = (e.clientX / W) * 2 - 1; mouse.y = (e.clientY / H) * 2 - 1; } });
  addEventListener('scroll', aim, { passive: true });
  addEventListener('resize', size);

  let time = 0, intro = still ? 1 : 0;
  function draw(dt, jump) {
    time += dt; intro = Math.min(1, intro + dt / 1.6);
    const ease = jump ? 1 : 1 - Math.exp(-dt * 5);
    for (const k in now) now[k] += (want[k] - now[k]) * ease;
    mouse.sx += (mouse.x - mouse.sx) * ease * 0.8; mouse.sy += (mouse.y - mouse.sy) * ease * 0.8;
    const arrive = 1 - Math.pow(1 - intro, 3), distance = 9, high = Math.tan((camera.fov * Math.PI) / 360) * distance, wide = high * camera.aspect;
    const fit = narrow ? clamp(wide / 2.5, 0.42, 0.95) : clamp(wide / 4.4, 0.58, 1.15);
    drone.scale.setScalar(now.size * fit);
    drone.position.set(narrow ? 0 : now.x * wide, (narrow ? 0.44 + now.y : now.y) * high + Math.sin(time * 1.3) * 0.05 * now.spin + (1 - arrive) * 4, 0);
    drone.rotation.set(now.tilt + mouse.sy * 0.16, now.turn + mouse.sx * 0.38 + now.apart * Math.sin(time * 0.35) * 0.25, -mouse.sx * 0.14 * now.spin + Math.sin(time * 0.9) * 0.02 * now.spin + (1 - arrive) * 0.4);
    for (const p of parts) p.g.position.copy(p.away).multiplyScalar(p.g === battery ? Math.max(now.apart, now.out * 0.92) : now.apart);
    for (const r of rotors) r.spin.rotation.y += r.way * dt * now.spin * 34;
    for (const b of blurs) b.visible = now.spin > 0.05;
    haze.uniforms.power.value = still ? 0 : now.spin;
    cells.forEach((c, i) => { c.material.emissiveIntensity = now.out > 0.5 ? 0.25 + 2.6 * smooth(Math.sin(time * 2 - i * 0.7) * 1.5 + 0.8) : 2.2; });
    gimbal.rotation.set(-now.tilt * 0.5 + mouse.sy * 0.45, mouse.sx * 0.5, 0);
    ground.material.uniforms.go.value = time * 0.085; ground.material.uniforms.show.value = now.ground * arrive;
    ground.position.x = -mouse.sx * 0.35;
    camera.position.set(0, 0, distance); renderer.render(scene, camera);
  }
  size(); Object.assign(now, want); document.body.classList.add('has-3d');
  if (still) { draw(0, true); return; }
  let last = performance.now();
  renderer.setAnimationLoop((t) => { const dt = Math.min(0.05, (t - last) / 1000); last = t; if (!document.hidden) draw(dt); });
}
