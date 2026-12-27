// The city: every light is a real GRT stop or a point on a real GRT route shape.
// One Points cloud (city -> voice wave -> logo), the ION line, one real walking
// route, and a beam for every vehicle in the feed. main.js drives it by scroll.
import * as THREE from 'three';
import city from './data/city.json';
import logo from './data/logo.json';

const [LAT0, LNG0] = city.origin, [KX, KY] = city.k;
export const toWorld = (lat, lng, y = 0) => new THREE.Vector3((lng - LNG0) * KX, y, -(lat - LAT0) * KY);
const STAGE_Y = 6; // the wave and the logo float this high above the city

function cityPoints() {
  const pos = [], kind = [];
  for (let i = 0; i < city.stops.length; i += 2) { pos.push(city.stops[i] / 1000, 0, -city.stops[i + 1] / 1000); kind.push(1); }
  for (const r of city.routes) {
    const p = r.p; let carry = 0; const step = r.n === '301' ? 0.03 : 0.055;
    for (let i = 2; i < p.length; i += 2) {
      const ax = p[i - 2] / 1000, ay = p[i - 1] / 1000, bx = p[i] / 1000, by = p[i + 1] / 1000;
      const len = Math.hypot(bx - ax, by - ay);
      let d = carry;
      for (; d < len; d += step) { const t = d / len; pos.push(ax + (bx - ax) * t, 0, -(ay + (by - ay) * t)); kind.push(0); }
      carry = d - len;
    }
  }
  return { pos, kind };
}

const VERT = /* glsl */`
  attribute vec3 aWave, aLogo; attribute vec4 aRnd; attribute float aKind;
  uniform float uTime, uIn, uWave, uLogo, uPix, uVoice, uDim;
  varying vec3 vCol; varying float vA;
  float ease(float t){ t = clamp(t, 0., 1.); return t*t*(3.-2.*t); }
  void main(){
    vec3 p = position;
    // Arrive: lights drop into place from the middle of the city outwards.
    float far = length(position.xz) * .035;
    float k = 1. - pow(1. - clamp((uIn * 2.2 - far - aRnd.x * .5), 0., 1.), 4.);
    p.y += (1. - k) * (3. + aRnd.y * 7.);
    p.xz += (1. - k) * (aRnd.zw - .5) * 5.;
    p.y += aKind * .012 * sin(uTime * .8 + aRnd.x * 40.);

    vec3 w = aWave;
    float env = exp(-w.x * w.x * .035);
    w.y += env * (.16 + uVoice * 1.25) * sin(w.x * 1.5 + uTime * 1.7 + w.z * 1.3) * cos(w.x * .47 - uTime * .9 + w.z * 2.1);
    w.z *= .55;
    float tw = ease(uWave * 1.7 - aRnd.x * .7), tl = ease(uLogo * 1.7 - aRnd.y * .7);
    vec3 swirl = vec3(aRnd.z - .5, aRnd.w - .3, aRnd.y - .5) * 3.;
    p = mix(p, w, tw) + swirl * sin(tw * 3.14159);
    vec3 l = aLogo + vec3(0., .03 * sin(uTime + aLogo.x * 2.), 0.);
    p = mix(p, l, tl) + swirl * sin(tl * 3.14159);

    vec4 mv = modelViewMatrix * vec4(p, 1.);
    gl_Position = projectionMatrix * mv;
    float form = max(tw, tl);
    float size = mix(mix(.034, .1, aKind), .062, form);
    gl_PointSize = clamp(size * uPix / -mv.z, 1.2, 26.);
    float twinkle = .72 + .28 * sin(uTime * (.5 + aRnd.z) + aRnd.w * 6.28);
    vec3 street = vec3(.22, .66, .36), stop = vec3(.80, .96, .55);
    vCol = mix(mix(street, stop, aKind), mix(vec3(.30,.78,.38), vec3(.86,.97,.58), aRnd.x), form);
    float fog = smoothstep(34., 6., -mv.z);
    vA = k * mix(mix(.85, twinkle, aKind) * fog, .8, form) * uDim;
  }`;
const FRAG = /* glsl */`
  varying vec3 vCol; varying float vA;
  void main(){
    float d = length(gl_PointCoord - .5);
    float a = smoothstep(.5, .12, d);
    a = a * .55 + smoothstep(.22, .0, d) * .6;
    gl_FragColor = vec4(vCol, a * vA);
  }`;

const add = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };

function ribbon(points, radius, color, segments) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'chordal');
  const mat = new THREE.ShaderMaterial({
    ...add, uniforms: { uTime: { value: 0 }, uTo: { value: 1 }, uA: { value: 1 }, uC: { value: new THREE.Color(color) } },
    vertexShader: `varying float vU; void main(){ vU = uv.x; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }`,
    fragmentShader: `varying float vU; uniform float uTime,uTo,uA; uniform vec3 uC;
      void main(){ if (vU > uTo) discard;
        float pulse = pow(1. - fract(uTime * .09 - vU * 3.), 9.) * .8;
        float head = smoothstep(.05, 0., uTo - vU) * step(uTo, .999);
        gl_FragColor = vec4(mix(uC, vec3(1.), pulse * .5 + head * .7), uA * (.62 + pulse + head)); }`,
  });
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, segments, radius, 6), mat);
  return { mesh, curve, u: mat.uniforms };
}

export function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setClearColor(0, 0);
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(42, 1, 0.05, 80);

  /* lights of the city */
  const { pos, kind } = cityPoints();
  const n = kind.length, wave = new Float32Array(n * 3), mark = new Float32Array(n * 3), rnd = new Float32Array(n * 4);
  for (let i = 0; i < n * 4; i++) rnd[i] = Math.random();
  for (let i = 0; i < n; i++) {
    const row = i % 26;
    wave.set([(Math.random() - .5) * 26, STAGE_Y + (Math.random() - .5) * .05, (row / 25 - .5) * 7], i * 3);
    const j = (i * 2) % logo.length;
    mark.set([logo[j] * 8.6 + (Math.random() - .5) * .03, STAGE_Y + logo[j + 1] * 8.6 + (Math.random() - .5) * .03, (Math.random() - .5) * .5], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aWave', new THREE.BufferAttribute(wave, 3));
  g.setAttribute('aLogo', new THREE.BufferAttribute(mark, 3));
  g.setAttribute('aRnd', new THREE.BufferAttribute(rnd, 4));
  g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
  const u = { uTime: { value: 0 }, uIn: { value: 0 }, uWave: { value: 0 }, uLogo: { value: 0 }, uPix: { value: 900 }, uVoice: { value: 0 }, uDim: { value: 1 } };
  const cloud = new THREE.Points(g, new THREE.ShaderMaterial({ ...add, uniforms: u, vertexShader: VERT, fragmentShader: FRAG }));
  cloud.frustumCulled = false;
  scene.add(cloud);

  /* ION light rail */
  const ionPts = city.routes.find((r) => r.n === '301').p;
  const ionV = []; for (let i = 0; i < ionPts.length; i += 2) ionV.push(new THREE.Vector3(ionPts[i] / 1000, .02, -ionPts[i + 1] / 1000));
  const ion = ribbon(ionV, .022, '#ffb648', 700);
  scene.add(ion.mesh);

  /* one real walking route, with GPS fixes along it */
  const trip = ribbon(city.walk.map(([a, b]) => toWorld(a, b, .06)), .026, '#fff6dc', 400);
  scene.add(trip.mesh);
  const FIX = 42, fixes = new THREE.InstancedMesh(new THREE.SphereGeometry(.032, 10, 8), new THREE.MeshBasicMaterial({ color: '#d5f57a', transparent: true }), FIX);
  const m4 = new THREE.Matrix4(), v = new THREE.Vector3(), q = new THREE.Quaternion(), s3 = new THREE.Vector3();
  scene.add(fixes);
  const ends = [0, 1].map((t) => {
    const pin = new THREE.Mesh(new THREE.TorusGeometry(.1, .012, 8, 40), new THREE.MeshBasicMaterial({ color: '#fff6dc', transparent: true }));
    pin.rotation.x = Math.PI / 2; pin.position.copy(trip.curve.getPointAt(t)); scene.add(pin); return pin;
  });

  /* vehicles */
  const MAX = 220, beamGeo = new THREE.CylinderGeometry(.012, .03, 1, 8, 1, true).translate(0, .5, 0);
  const bu = { uA: { value: 0 }, uTime: u.uTime };
  const beamMat = new THREE.ShaderMaterial({
    ...add, side: THREE.DoubleSide, uniforms: bu,
    vertexShader: `attribute vec3 aCol; varying vec3 vC; varying float vY; void main(){ vC = aCol; vY = position.y; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.); }`,
    fragmentShader: `varying vec3 vC; varying float vY; uniform float uA; void main(){ gl_FragColor = vec4(mix(vC, vec3(1.), pow(1.-vY, 6.)), pow(1.-vY, 1.7) * uA); }`,
  });
  const beams = new THREE.InstancedMesh(beamGeo, beamMat, MAX);
  const col = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  beamGeo.setAttribute('aCol', col); beams.frustumCulled = false; scene.add(beams);
  const heads = new THREE.InstancedMesh(new THREE.SphereGeometry(.055, 12, 8), new THREE.MeshBasicMaterial({ transparent: true }), MAX);
  heads.frustumCulled = false; scene.add(heads);
  let fleet = [];
  const amber = new THREE.Color('#ffb648'), lime = new THREE.Color('#c4ef62');
  function setVehicles(list) {
    fleet = list.slice(0, MAX).map((b) => ({ p: toWorld(b.lat, b.lng, .02), h: 0.7 + Math.random() * .5, d: Math.random() }));
    list.slice(0, MAX).forEach((b, i) => { const c = b.r === '301' ? amber : lime; col.setXYZ(i, c.r, c.g, c.b); heads.setColorAt(i, c); });
    col.needsUpdate = true; if (heads.instanceColor) heads.instanceColor.needsUpdate = true;
    beams.count = heads.count = fleet.length;
  }
  setVehicles(city.snapshot.vehicles);

  let W = 0, H = 0;
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h || (w === W && h === H)) return;
    W = w; H = h;
    const dpr = Math.min(devicePixelRatio || 1, w < 700 ? 1.6 : 1.5);
    renderer.setPixelRatio(dpr); renderer.setSize(w, h, false);
    cam.aspect = w / h; cam.fov = w < h ? 58 : 42;
    u.uPix.value = h * dpr * (w < h ? .95 : 1.25);
  }

  const look = new THREE.Vector3();
  function draw(st, time, enter, mouse) {
    resize();
    u.uTime.value = ion.u.uTime.value = trip.u.uTime.value = time;
    u.uIn.value = enter; u.uWave.value = st.wave; u.uLogo.value = st.logo; u.uVoice.value = st.voice; u.uDim.value = st.dim;
    const ground = (1 - Math.max(st.wave, st.logo)) * Math.min(1, enter * 1.4);
    ion.u.uA.value = .8 * ground * st.dim; ion.u.uTo.value = Math.min(1, Math.max(0, enter * 1.8 - .5));
    ion.mesh.visible = ground > .01;

    const on = st.trip * ground; trip.u.uA.value = on; trip.u.uTo.value = Math.max(.0001, st.walked); trip.mesh.visible = fixes.visible = on > .01;
    fixes.material.opacity = on;
    for (let i = 0; i < FIX && on > .01; i++) {
      const t = i / (FIX - 1), k = Math.min(1, Math.max(0, (st.walked - t) * 14));
      trip.curve.getPointAt(t, v); v.y += (1 - k) * .5 + .02;
      m4.compose(v, q, s3.setScalar(k)); fixes.setMatrixAt(i, m4);
    }
    fixes.instanceMatrix.needsUpdate = true;
    ends.forEach((e, i) => { e.visible = on > .01; e.material.opacity = on * (i ? Math.max(.25, st.walked) : 1); e.scale.setScalar(1 + .15 * Math.sin(time * 2 + i)); });

    const bus = st.bus * ground; bu.uA.value = bus * .85; heads.material.opacity = bus; beams.visible = heads.visible = bus > .01;
    if (bus > .01) {
      fleet.forEach((b, i) => {
        const k = Math.min(1, Math.max(0, st.bus * 1.8 - b.d * .8));
        m4.compose(b.p, q, s3.set(1, Math.max(.001, b.h * k * (1 + .06 * Math.sin(time * 1.5 + b.d * 9))), 1)); beams.setMatrixAt(i, m4);
        m4.compose(b.p, q, s3.setScalar(Math.max(.001, k))); heads.setMatrixAt(i, m4);
      });
      beams.instanceMatrix.needsUpdate = heads.instanceMatrix.needsUpdate = true;
    }

    const back = W < H ? 1 + st.logo * .95 : 1; // a phone stands further back to fit the whole mark
    cam.position.set(st.px + mouse.x * .35, st.py - mouse.y * .2, st.pz * back);
    look.set(st.tx, st.ty, st.tz); cam.lookAt(look);
    // Slide the picture sideways or up, so the subject clears the text beside it.
    const wide = W > H && W > 860;
    cam.setViewOffset(W, H, wide ? -st.sx * W : 0, wide ? 0 : (st.sy + (H < 740 ? st.logo * .1 : 0)) * H, W, H);
    renderer.render(scene, cam);
  }
  return { draw, setVehicles, points: n, dispose: () => renderer.dispose() };
}
