import './style.css';
import Lenis from 'lenis';
import plan from './data/plan.json';
import city from './data/city.json';
import { C, run, routeKm } from './cheat.ts';

const $ = (q, el = document) => el.querySelector(q), $$ = (q, el = document) => [...el.querySelectorAll(q)];
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const span = (v, a, b) => clamp((v - a) / (b - a));
const ease = (t) => t * t * (3 - 2 * t);
const root = document.documentElement;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const motion = root.classList.contains('motion');
calm.addEventListener('change', () => location.reload());
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };

/* ---- facts from data, not typed by hand ---- */
$('[data-stops]').textContent = (city.stops.length / 2).toLocaleString('en-CA');
$('[data-routes]').textContent = city.routes.length;

const routePts = Math.round(routeKm * C.MODE_RATES.walk);
$('[data-f=km]').textContent = routeKm.toFixed(1); $('[data-f=pts]').textContent = routePts;
$('.formula').setAttribute('aria-label', `${routeKm.toFixed(1)} verified kilometres times 10 points per kilometre walked, times confidence 1.0, times trust 1.0, equals ${routePts} points`);

/* ---- calculator ---- */
const km = $('#km'), fill = (r) => r.style.setProperty('--fill', `${((r.value - r.min) / (r.max - r.min)) * 100}%`);
function calc() {
  const mode = $('input[name=mode]:checked').value, d = +km.value, raw = Math.round(d * C.MODE_RATES[mode]);
  $('#km-out').textContent = `${d.toFixed(1)} km`; fill(km);
  $('#calc-pts').textContent = Math.min(raw, C.DAILY_POINTS_CAP);
  const eco = Math.min(C.ECO_PENALTY_MAX, Math.max(C.ECO_PENALTY_MIN, Math.round(d * C.ECO_PENALTY_PER_CAR_KM)));
  $('#calc-note').textContent = mode === 'car' ? `Car trips are allowed. They earn nothing, and this one takes ${eco} off your eco score.`
    : raw > C.DAILY_POINTS_CAP ? `${raw} before the daily cap of ${C.DAILY_POINTS_CAP}.`
    : `${C.MODE_RATES[mode]} points for each verified kilometre.`;
}
$$('input[name=mode]').forEach((r) => r.addEventListener('change', calc)); km.addEventListener('input', calc); calc();

/* ---- cheat lab ---- */
const CHECKS = {
  speed_too_high: ['Average speed too high', 'Moving average above 12 km/h on foot, 30 by bike, 28 by scooter, 70 on transit'],
  car_like_burst: ['Car-like burst', 'Any 60 seconds above 20 km/h on foot, 45 by bike, 40 by scooter'],
  impossible_jump: ['Impossible jump', 'Moving 500 m or more faster than the mode possibly could'],
  too_few_points: ['Too few fixes', 'Fewer than 5 usable GPS points'],
  poor_accuracy: ['Poor accuracy', 'More than half the fixes dropped, or a median worse than 30 m'],
  constant_speed: ['Speed too steady', 'Less than 5% variation over 10 or more segments'],
  far_from_last_trip: ['Far from your last trip', 'Starting over 2 km from where you finished less than an hour ago'],
  transit_start_not_near_stop: ['Transit start, no stop', 'Starting more than 200 m from a GRT stop'],
  transit_end_not_near_stop: ['Transit end, no stop', 'Finishing more than 200 m from a GRT stop'],
};
for (const [k, [name, why]] of Object.entries(CHECKS)) {
  const tr = el('tr'); tr.append(el('td', name), el('td', why), el('td', `−${C.PENALTIES[k]}`)); $('#rules').append(tr);
}
const NOTES = {
  honest: ['Uneven pace, steady fixes: this is what walking looks like.', 'Nothing to flag. Full marks.'],
  drive: ['Same streets at 30 to 52 km/h. The fixes spread out.', 'Below 0.3, so it earns nothing, and your trust multiplier drops too.'],
  teleport: ['A 2 km hop in 20 seconds, partway along.', 'The jump isn’t counted as distance, and it halves what’s left.'],
  fake: ['Identical steps, identical timing, dead straight.', 'People don’t move like metronomes. Half the points are gone.'],
  signal: ['Four fixes for the whole walk.', 'Not proof of cheating, so it isn’t zeroed. It just can’t be fully trusted.'],
};
const tc = $('#track'), tx = tc.getContext('2d');
let lab = { r: run('honest'), t: 1 };
function drawTrack() {
  const w = tc.clientWidth, h = tc.clientHeight, d = Math.min(2, devicePixelRatio || 1);
  if (!w) return;
  if (tc.width !== Math.round(w * d) || tc.height !== Math.round(h * d)) { tc.width = Math.round(w * d); tc.height = Math.round(h * d); }
  tx.setTransform(d, 0, 0, d, 0, 0); tx.clearRect(0, 0, w, h);
  const la = city.walk.map((p) => p[0]), lo = city.walk.map((p) => p[1]), kx = Math.cos(la[0] * Math.PI / 180);
  const x0 = Math.min(...lo), x1 = Math.max(...lo), y0 = Math.min(...la), y1 = Math.max(...la);
  const s = Math.min((w - 90) / ((x1 - x0) * kx), (h - 130) / (y1 - y0));
  const ox = (w - (x1 - x0) * kx * s) / 2, oy = (h - 50 - (y1 - y0) * s) / 2;
  const P = (a, b) => [ox + (b - x0) * kx * s, oy + (y1 - a) * s];
  const line = (pts, style, lw) => { tx.beginPath(); pts.forEach((p, i) => tx[i ? 'lineTo' : 'moveTo'](...p)); tx.strokeStyle = style; tx.lineWidth = lw; tx.lineJoin = tx.lineCap = 'round'; tx.stroke(); };
  // nearby real transit routes, for context
  const [LA, LO] = city.origin, [KX, KY] = city.k;
  for (const r of city.routes) { const pts = []; for (let i = 0; i < r.p.length; i += 2) pts.push(P(LA + r.p[i + 1] / 1000 / KY, LO + r.p[i] / 1000 / KX)); line(pts, '#8ccf8a1c', 1.5); }
  line(city.walk.map((p) => P(...p)), '#fff9ee30', 9);
  const pts = lab.r.points, last = Math.floor(lab.t * (pts.length - 1));
  for (let i = 0; i <= last; i++) {
    const p = P(pts[i].lat, pts[i].lng);
    if (i) {
      const q = P(pts[i - 1].lat, pts[i - 1].lng), dt = (Date.parse(pts[i].timestamp) - Date.parse(pts[i - 1].timestamp)) / 3.6e6;
      const v = Math.hypot((pts[i].lat - pts[i - 1].lat) * KY, (pts[i].lng - pts[i - 1].lng) * KX) / dt;
      if (v > C.SPEED_LIMITS.walk.carBurstKmh) line([q, p], '#ff8f78', 3);
    }
    tx.beginPath(); tx.arc(...p, pts.length < 6 ? 6 : 3.4, 0, 7); tx.fillStyle = lab.r.confidence >= .8 ? '#c4ef62' : '#ffd9cf'; tx.fill();
  }
}
function show(id) {
  const r = run(id); lab = { r, t: motion ? 0 : 1 };
  $$('[data-trick]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.trick === id));
  $('#track-note').textContent = `${NOTES[id][0]} ${r.points.length} GPS fixes.`;
  $('#v-conf').textContent = r.confidence.toFixed(1);
  $('#v-bar').style.transform = `scaleX(${r.confidence})`; $('#v-bar').style.background = r.confidence >= .8 ? '' : 'var(--red)';
  const flags = r.flags.filter((f) => CHECKS[f]);
  $('#v-flags').replaceChildren(...(flags.length ? flags.map((f) => { const li = el('li', CHECKS[f][0]); li.append(el('b', `−${C.PENALTIES[f]}`)); return li; }) : [el('li', 'Every check passed')]));
  $('#v-pts').textContent = r.earned; $('.earn').classList.toggle('zero', !r.earned);
  $('#v-note').textContent = `${r.verified_km.toFixed(1)} km verified. ${NOTES[id][1]}`;
  drawTrack();
}
$$('[data-trick]').forEach((b) => b.addEventListener('click', () => show(b.dataset.trick)));
show('honest'); new ResizeObserver(drawTrack).observe(tc);

/* ---- the planner's real answer ---- */
$('#plan-say').textContent = plan.summary.split(' For fares')[0];
for (const m of ['bike', 'transit', 'walk']) {
  const o = plan.options.find((p) => p.mode === m), li = el('li', null, m === plan.recommendation ? 'best' : '');
  const mid = el('span', `${o.minutes} min, ${o.km} km`);
  mid.append(el('small', m === plan.recommendation ? 'Gemini’s pick' : o.next_bus ? `Route ${o.next_bus.route} to ${o.next_bus.headsign}, in ${o.next_bus.minutes} min` : 'Counts toward club steps'));
  li.append(el('b', m[0].toUpperCase() + m.slice(1)), mid, el('strong', `+${o.points_estimate}`)); $('#plan-opts').append(li);
}

/* ---- rewards: titles, prices and thresholds from backend/src/seed.ts ---- */
const REWARDS = [
  ['Free coffee and pastry', 'Belmont Bakehouse', 300, 60], ['15% off any wrap or plate', 'Uptown Shawarma House', 400, 70], ['Free order of 6 dumplings', 'Grand River Dumplings', 700, 75],
  ['$5 coffee card', 'Maple Loop Coffee', 500, 80], ['$10 coffee card', 'Maple Loop Coffee', 1000, 85], ['$20 demo gift card', 'Commutr Demo Gift Card', 2000, 90], ['$25 coffee card', 'Maple Loop Coffee', 2500, 95],
];
const eco = $('#eco');
const tix = REWARDS.map(([t, m, p, e]) => {
  const li = el('li'), a = el('div'), b = el('div'), s = el('small'); a.append(el('h3', t), el('p', `${m} (demo)`)); b.append(el('strong', p.toLocaleString('en-CA')), s); li.append(a, b); $('#tickets').append(li);
  return (v) => { const no = v < e; li.classList.toggle('locked', no); s.textContent = no ? `points, needs eco ${e}` : 'points, unlocked'; };
});
const setEco = () => { $('#eco-out').textContent = eco.value; fill(eco); tix.forEach((f) => f(+eco.value)); };
eco.addEventListener('input', setEco); setEco();

/* ---- architecture ---- */
const WIRES = { 'phone-api': 'M120 220H460', 'api-db': 'M460 220V387', 'api-grt': 'M460 220C640 220 640 53 850 53', 'api-gem': 'M460 220H850', 'api-osm': 'M460 220C640 220 640 387 850 387', 'api-el': 'M460 220C460 110 400 53 290 53', 'phone-el': 'M120 220C120 110 180 53 290 53' };
const FLOWS = [
  [['phone-api', 'phone api', 'The phone uploads GPS points while you travel, then asks to finish.'], ['api-grt', 'grt', 'For transit trips, the start and end are checked against GRT stops.'], ['api-db', 'db', 'The backend scores the trip and saves points, trust, eco score, streak and club steps.'], ['phone-api', 'phone', 'The phone shows what you earned.']],
  [['phone-api', 'phone api', 'The phone sends a destination.'], ['api-osm', 'osm', 'If it’s only a name, Nominatim finds the place.'], ['api-grt', 'grt', 'Live GRT arrivals give the next departure.'], ['api-gem', 'gem', 'Gemini calls tools over that data and recommends a mode.'], ['phone-api', 'phone', 'Checked numbers go back to the map.']],
  [['phone-api', 'phone api', 'The map asks for vehicles every 30 seconds.'], ['api-grt', 'grt', 'The backend decodes both GRT feeds and keeps the result for 10 seconds.'], ['phone-api', 'phone', 'Plain JSON positions appear on the map.']],
  [['phone-api', 'phone api', 'You tap “Let’s talk”.'], ['api-el', 'el', 'The backend asks ElevenLabs for a short-lived signed link. The key never leaves the server.'], ['phone-el', 'phone', 'The phone talks to the voice agent directly over a WebSocket.'], ['phone-api', 'api', 'Tool calls run in the app, which uses the same API as your taps.']],
];
const NS = 'http://www.w3.org/2000/svg', wire = (d, g) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('pathLength', 1); $(g).append(p); return p; };
Object.values(WIRES).forEach((d) => wire(d, '.wires'));
const lights = Object.fromEntries(Object.entries(WIRES).map(([k, d]) => [k, wire(d, '.lit')]));
const nodes = Object.fromEntries($$('.node').map((n) => [n.dataset.n, n])), tabs = $$('.flow-tabs button');
let flow = 0, clock = 0;
const STEP = 1.9;
function paintFlow() {
  const set = FLOWS[flow], items = $$('.flow-steps li');
  Object.values(lights).forEach((p) => { p.style.opacity = 0; }); Object.values(nodes).forEach((n) => n.classList.remove('lit'));
  set.forEach(([w, ns], i) => {
    const p = motion ? ease(span(clock, i * STEP, i * STEP + 1.1)) : 1;
    items[i].classList.toggle('lit', p > 0 || (i === 0));
    if (p <= 0) return;
    lights[w].style.opacity = 1; lights[w].style.strokeDasharray = `${Math.max(p, lights[w].dataset.f === String(flow) && i > 0 && set.slice(0, i).some((s) => s[0] === w) ? 1 : p)} 2`;
    if (p > .6 || i === 0) ns.split(' ').forEach((n) => nodes[n].classList.add('lit'));
  });
}
function setFlow(i, focus) {
  flow = i; clock = 0;
  tabs.forEach((t, n) => { t.setAttribute('aria-selected', n === i); t.tabIndex = n === i ? 0 : -1; }); if (focus) tabs[i].focus();
  $('#flow-panel').setAttribute('aria-labelledby', `t${i}`);
  $('.flow-steps').replaceChildren(...FLOWS[i].map((s) => el('li', s[2]))); paintFlow();
}
tabs.forEach((t, i) => { t.addEventListener('click', () => setFlow(i)); t.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); setFlow((i + d + 4) % 4, true); } }); });
setFlow(0);

/* ---- live vehicles ---- */
let scene = null, fleet = city.snapshot.vehicles;
const when = (iso) => new Date(iso).toLocaleString('en-CA', { timeZone: 'America/Toronto', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function board(list, live, at) {
  $('#bus-n').textContent = list.length;
  $('#bus-state').textContent = live ? `live, updated ${when(at)}` : `recorded ${when(at)}`;
  const seen = new Set(), rows = list.filter((v) => v.r && v.h && !seen.has(v.r) && seen.add(v.r)).slice(0, 6);
  $('#bus-list').replaceChildren(...rows.map((v) => { const li = el('li', null, v.r === '301' ? 'ion' : ''); li.append(el('b', v.r), el('span', v.h)); return li; }));
}
board(fleet, false, city.snapshot.at);
let isLive = false;
async function refreshBuses() {
  try {
    const r = await fetch('/live-buses', { signal: AbortSignal.timeout(20000) }); if (!r.ok) return;
    const d = await r.json(); if (d.source !== 'live' || !d.vehicles?.length) return; // never show placeholder buses as real
    fleet = d.vehicles.map((v) => ({ r: v.route_short_name, h: v.headsign, lat: v.lat, lng: v.lng }));
    isLive = true; board(fleet, true, d.updated_at); scene?.setVehicles(fleet); if (!motion) still();
  } catch { /* the recorded positions stay, labelled as recorded */ }
}
// Ask only when the section is near, then every 30 s while it's on screen, like the app.
let busTimer = 0;
new IntersectionObserver(([e]) => { clearInterval(busTimer); if (e.isIntersecting) { refreshBuses(); busTimer = setInterval(refreshBuses, 30000); } }, { rootMargin: '60% 0px' }).observe($('#live'));

/* ---- the jump into the app ---- */
$$('[data-launch]').forEach((a) => a.addEventListener('click', (e) => {
  if (!motion || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
  e.preventDefault();
  const visible = $$('.phone').filter((p) => p.closest('.hero-phone, .dawn-phone')).map((p) => p.getBoundingClientRect()).find((r) => r.bottom > 80 && r.top < innerHeight - 80);
  const r = visible || a.getBoundingClientRect(), box = el('div', null, 'launch'), img = el('img'); img.src = '/screens/home.webp'; img.alt = ''; box.append(img); document.body.append(box);
  const to = { left: 0, top: 0, width: `${innerWidth}px`, height: `${innerHeight}px`, borderRadius: '0px' };
  const go = () => { location.href = a.href; };
  box.animate([{ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` }, to], { duration: 750, easing: 'cubic-bezier(.7,0,.2,1)', fill: 'forwards' }).finished.then(go, go);
}));
addEventListener('pageshow', (e) => { if (e.persisted) $$('.launch').forEach((n) => n.remove()); });

/* ---- scroll ---- */
const menu = $('.menu');
$$('a', menu).forEach((a) => a.addEventListener('click', () => { menu.open = false; }));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu.open) { menu.open = false; $('summary', menu).focus(); } });
addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.open = false; });
const nav = $('.nav'), links = $$('.nav > nav a'), marks = links.map((a) => $(a.getAttribute('href')));
let tops = [], vh = innerHeight;
const secs = Object.fromEntries(['hero', 'tour', 'points', 'live', 'gemini', 'muta', 'habit', 'team', 'dawn'].map((k) => [k, $(`.${k}`)]));
const S0 = { px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 0, sx: 0, sy: 0, wave: 0, logo: 0, voice: 0, trip: 0, walked: 0, bus: 0, dim: 1 };
const key = (o) => ({ ...S0, ...o });
const V = {
  hero0: key({ px: -2.2, py: 3.1, pz: 7.6, tx: .4, ty: .35, tz: -.8, sx: .1, sy: .1, dim: 1.25 }), hero1: key({ px: 1, py: 2.2, pz: 5.2, tx: .8, tz: -1.5 }),
  tour0: key({ px: 1.6, py: 1.5, pz: 3.2, tx: .6, tz: -2, dim: .55 }), tour1: key({ px: -1.6, py: 1.7, pz: -1.4, tx: 1.8, tz: 1, dim: .5 }),
  trip0: key({ px: 2.3, py: 1.3, pz: 3.3, tx: 1.5, tz: .3, trip: 1, sx: .17, sy: -.04 }), trip1: key({ px: .5, py: 3.8, pz: 4.1, tx: .65, tz: 0, trip: 1, walked: 1, sx: .17, sy: -.04 }),
  rest: key({ px: 1, py: 9, pz: 8, dim: .3 }),
  live0: key({ px: 1, py: 8.5, pz: 7.5, tx: .6, tz: .4, bus: 0, sx: .06, sy: .2 }), live1: key({ px: -2.4, py: 4.6, pz: 6.4, tx: .6, tz: -.2, bus: 1, sx: .06, sy: .3 }),
  rest2: key({ px: -3, py: 7, pz: 9, dim: .26 }),
  voice0: key({ py: 6.8, pz: 11, ty: 6, wave: 1, voice: .1 }), voice1: key({ px: 1, py: 7.4, pz: 9.5, ty: 6, wave: 1, voice: 1 }),
  rest3: key({ py: 7.5, pz: 14, ty: 6, wave: 1, dim: .3 }),
  logo0: key({ py: 6, pz: 13, ty: 6, wave: 1, dim: .6, sy: .1 }), logo1: key({ py: 5.2, pz: 12, ty: 5.1, logo: 1, wave: 1, sy: .12 }),
};
let keys = [];
function measure() {
  vh = innerHeight; tops = marks.map((m) => m.getBoundingClientRect().top + scrollY);
  const box = (s) => { const r = s.getBoundingClientRect(); return [r.top + scrollY, r.height]; };
  const pin = (name, a, b, f0 = 0, f1 = 1) => { const [t, h] = box(secs[name]); return [[t + (h - vh) * f0, V[a]], [t + (h - vh) * f1, V[b]]]; };
  const [gt, gh] = box(secs.gemini), [ct, ch] = box($('.calc')), [ft, fh] = box($('.fair')), [rt] = box($('.rewards')), [bt, bh] = box($('.build'));
  keys = [...pin('hero', 'hero0', 'hero1'), ...pin('tour', 'tour0', 'tour1'), ...pin('points', 'trip0', 'trip1', 0, .72), [ct - vh + (box(secs.points)[1] ? 0 : 0), { ...V.trip1 }], [ct + ch * .3, V.rest], [ft + fh - vh, V.rest],
    ...pin('live', 'live0', 'live1', 0, .5), [box(secs.live)[0] + box(secs.live)[1] - vh, V.live1], [gt, V.rest2], [gt + gh - vh, V.rest2], ...pin('muta', 'voice0', 'voice1', 0, .9), [rt, V.rest3], [bt + bh - vh, V.rest3], ...pin('team', 'logo0', 'logo1', 0, .7)]
    .sort((a, b) => a[0] - b[0]);
}
function stateAt(y) {
  let i = 0; while (i < keys.length - 1 && keys[i + 1][0] <= y) i++;
  const [ya, a] = keys[i], [yb, b] = keys[Math.min(i + 1, keys.length - 1)], t = yb > ya ? ease(span(y, ya, yb)) : 1, o = {};
  for (const k in a) o[k] = a[k] + (b[k] - a[k]) * t;
  return o;
}
const prog = (s) => { const r = s.getBoundingClientRect(); return { p: clamp(-r.top / Math.max(1, r.height - vh)), on: r.top < vh && r.bottom > 0 }; };

const canvas = $('#city');
async function boot() {
  try { const m = await import('./scene.js'); scene = m.createScene(canvas); if (isLive) scene.setVehicles(fleet); } catch (e) { console.warn('3D map unavailable', e); root.classList.add('no-gl'); }
  if (!motion) still();
}
// The still version: one picture per section, swapped with a plain cut. Nothing moves.
const STILLS = { points: 'trip1', live: 'live1', muta: 'voice1', team: 'logo1', hero: 'hero0' };
let shown = '';
function still(force = true) {
  const mid = vh * .55, name = Object.keys(STILLS).find((k) => { const r = secs[k].getBoundingClientRect(); return r.top <= mid && r.bottom > mid; }) || '';
  if (!scene || (!force && name === shown)) return;
  shown = name; scene.draw(V[STILLS[name] || 'rest'], 3, 1, { x: 0, y: 0 });
}

function onNav(y) {
  nav.classList.toggle('stuck', y > 40); nav.style.setProperty('--p', y / Math.max(1, document.documentElement.scrollHeight - vh));
  nav.classList.toggle('light', secs.dawn.getBoundingClientRect().top < vh * .02);
  let cur = -1; tops.forEach((t, i) => { if (y >= t - vh * .4) cur = i; });
  links.forEach((a, i) => { a.classList.toggle('on', i === cur); if (i === cur) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
}

if (motion) {
  const h1 = $('h1'); h1.setAttribute('aria-label', h1.textContent); const words = h1.textContent.split(' ');
  h1.replaceChildren(...words.flatMap((w, i) => { const o = el('span', null, 'w'), n = el('span', w); o.setAttribute('aria-hidden', 'true'); n.style.setProperty('--i', i); o.append(n); return [o, ' ']; }));

  const lenis = new Lenis({ lerp: .11, anchors: { offset: 0 } });
  const cards = $$('.ring li'), cap = $('.ring-caption'), steps = $$('.steps li'), fx = $$('.formula > *'), says = $$('.talk li'), faces = $$('.muta-face [data-m]'), days = $$('.days li'), chain = $('.chain'), links2 = $$(':scope > li', chain), tilt = $('.tilt');
  const heroCopy = $('.hero-copy'), heroPhone = $('.hero-phone'), mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  if (matchMedia('(pointer: fine)').matches) addEventListener('pointermove', (e) => { mouse.tx = (e.clientX / innerWidth - .5) * 2; mouse.ty = (e.clientY / innerHeight - .5) * 2; }, { passive: true });
  let face = -1, capAt = -1;

  function sections(time) {
    let q = prog(secs.hero);
    if (q.on) {
      heroCopy.style.transform = `translateY(${-q.p * 90}px)`; heroCopy.style.opacity = 1 - span(q.p, .45, .95);
      heroPhone.style.transform = `translate3d(${mouse.x * 10}px, ${-q.p * 130 + Math.sin(time * .9) * 7}px, 0) scale(${1 + q.p * .25})`; heroPhone.style.opacity = 1 - span(q.p, .6, 1);
    }
    q = prog(secs.tour);
    if (q.on) {
      const n = cards.length, f = q.p * (n - 1), near = Math.round(f), hold = near + Math.sign(f - near) * Math.pow(Math.abs(f - near) * 2, 2.2) / 2;
      const w = cards[0].offsetWidth, R = w * (innerWidth < 860 ? 1.35 : 1.75), enter = 1 - ease(span(-secs.tour.getBoundingClientRect().top + vh, 0, vh));
      cards.forEach((c, i) => {
        const a = ((i - hold) / n) * Math.PI * 2 + enter * 1.4, front = (Math.cos(a) + 1) / 2;
        c.style.transform = `translate3d(${Math.sin(a) * R}px, ${Math.sin(a * 2 + time * .5) * 7 - (1 - front) * w * .35}px, ${(Math.cos(a) - 1) * R}px) rotateY(${Math.sin(a) * 38}deg) rotateZ(${Math.sin(a) * -4}deg)`;
        c.style.zIndex = Math.round(front * 100); c.style.setProperty('--shade', (.72 * (1 - front) ** .8).toFixed(3));
      });
      if (near !== capAt) { capAt = near; $('strong', cap).textContent = cards[near].dataset.name; $('span', cap).textContent = cards[near].dataset.line; if (time > 1) cap.animate([{ opacity: 0, filter: 'blur(8px)' }, { opacity: 1, filter: 'blur(0)' }], { duration: 450, easing: 'ease-out' }); }
    }
    q = prog(secs.points);
    if (q.on) {
      const cuts = [0, .2, .46, .7, 1.2];
      steps.forEach((s, i) => { const a = i ? span(q.p, cuts[i], cuts[i] + .035) : 1, b = i < 3 ? span(q.p, cuts[i + 1] - .035, cuts[i + 1]) : 0; s.style.setProperty('--o', a * (1 - b)); s.style.setProperty('--dy', 1 - a - b); });
      const walked = ease(span(q.p, 0, .72));
      $('[data-f=km]').textContent = (routeKm * walked).toFixed(1);
      fx.forEach((x, i) => x.style.setProperty('--o', i ? span(q.p, .48 + i * .035, .54 + i * .035) : span(q.p, .12, .2)));
      $('[data-f=pts]').textContent = Math.round(routePts * ease(span(q.p, .74, .9)));
    }
    q = prog(secs.muta);
    if (q.on) {
      says.forEach((s, i) => s.style.setProperty('--o', ease(span(q.p, .1 + i * .19, .19 + i * .19))));
      const f = q.p < .1 ? 0 : q.p < .29 ? 1 : q.p < .48 ? 2 : q.p < .67 ? 1 : 2;
      const cell = f === 2 ? 8 + Math.floor(time / .15) % 8 : Math.floor(time / .28) % 16; faces[f].style.backgroundPosition = `${(cell % 4) * 100 / 3}% ${Math.floor(cell / 4) * 100 / 3}%`;
      if (f !== face) { face = f; faces.forEach((m, i) => m.classList.toggle('on', i === f)); }
    }
    const hr = secs.habit.getBoundingClientRect(); if (hr.top < vh && hr.bottom > 0) days.forEach((d, i) => d.style.setProperty('--o', span((vh - hr.top) / vh, .35 + i * .07, .45 + i * .07)));
    const cr = chain.getBoundingClientRect(); if (cr.top < vh && cr.bottom > 0) { const p = span(vh * .62 - cr.top, 0, cr.height - 30); chain.style.setProperty('--p', p); links2.forEach((l) => l.classList.toggle('lit', l.offsetTop <= p * (cr.height - 30) + 4)); }
    const tr = tilt.getBoundingClientRect(); if (tr.top < vh && tr.bottom > 0) tilt.style.setProperty('--ry', `${22 - 34 * span(vh - tr.top, 0, vh + tr.height)}deg`);
    const fr = $('.flow').getBoundingClientRect(); return { flowOn: fr.top < vh * .8 && fr.bottom > 0 };
  }

  let t0 = 0, prev = 0, start = 0;
  function frame(ms) {
    lenis.raf(ms);
    const now = ms / 1000; if (!t0) t0 = now; const dt = Math.min(.05, now - prev || 0); prev = now;
    mouse.x += (mouse.tx - mouse.x) * .05; mouse.y += (mouse.ty - mouse.y) * .05;
    const y = scrollY, time = now - t0; onNav(y);
    const { flowOn } = sections(time);
    if (flowOn) { clock += dt; paintFlow(); if (clock > FLOWS[flow].length * STEP + 2.2) clock = 0; }
    if (lab.t < 1) { lab.t = Math.min(1, lab.t + dt / 1.1); drawTrack(); }
    if (scene && secs.dawn.getBoundingClientRect().top > 0) { if (!start) start = now; scene.draw(stateAt(y), time, 1 - Math.pow(1 - span(now - start, 0, 3.2), 2), mouse); }
    requestAnimationFrame(frame);
  }
  measure(); new ResizeObserver(measure).observe(document.body); addEventListener('resize', measure);
  requestAnimationFrame(frame);
} else {
  measure(); addEventListener('scroll', () => { onNav(scrollY); still(false); }, { passive: true }); addEventListener('resize', () => { measure(); still(); }); onNav(scrollY);
}
boot();
