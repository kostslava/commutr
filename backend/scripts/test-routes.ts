// Street routes, POST /api/route and the paths in a plan, against a fake Valhalla.
// Runs in-process: no server, no network, no keys. Part of npm test.
//   npm run test:routes

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { mockStreets, startMockProviders, TEST_GRT, type StreetAnswer } from './lib/mock-providers.js';
import { testPort, testUser } from './lib/harness.js';

const mock = await startMockProviders(testPort(8790));
const dir = mkdtempSync(join(tmpdir(), 'commutr-routes-'));
Object.assign(process.env, {
  COMMUTR_ENV_FILE: 'none', GEMINI_API_KEY: '', PLAN_CACHE_OFF: '1',
  VALHALLA_BASE_URL: mock.url, NOMINATIM_BASE_URL: mock.url,
  STREET_TIMEOUT_MS: '500', STREET_REST_MS: '700', STREET_BURST: '1000', STREET_PER_SECOND: '100',
  GEOCODE_CACHE_FILE: join(dir, 'geocode.json'), CHAT_USAGE_FILE: join(dir, 'usage.json'), GRT_CACHE_DIR: join(dir, 'gtfs'),
  GRT_STATIC_URLS: `${mock.url}/grt/staticfeeds/1`, GRT_VEHICLES_URLS: `${mock.url}/grt/vehiclepositions/1`, GRT_TRIPUPDATES_URLS: `${mock.url}/grt/tripupdates/1`,
});
const { haversineM } = await import('../src/geo.js');
const { openDb } = await import('../src/db.js');
const { seedDemoWorld } = await import('../src/seed.js');
const { SUGGESTED_PLACES } = await import('../src/demoPlaces.js');
const { planCacheKey } = await import('../src/planner/cache.js');
const { plan } = await import('../src/planner/plan.js');
const { PlaceBook, rankResults, resolveDestination, personalPlaceAt } = await import('../src/planner/places.js');
const { rememberShown } = await import('../src/planner/shown.js');
const { discoverPlaces } = await import('../src/chat/discover.js');
const { scoreTrip } = await import('../src/scoring/score.js');
const { tripPoints } = await import('../src/scoring/apply.js');
const { nearestStopMeters } = await import('../src/transit/staticGtfs.js');
const { inKwArea } = await import('../src/planner/config.js');
const { estimateRoute, pathKm, streetRoute } = await import('../src/planner/street.js');
const { planRoutes } = await import('../src/routes/plan.js');
const { routeRoutes } = await import('../src/routes/route.js');
const { initStaticGtfs } = await import('../src/transit/staticGtfs.js');
type LatLng = [number, number];

let failures = 0, total = 0;
function check(label: string, ok: boolean, detail = '') {
  total++;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const db = openDb(':memory:');
seedDemoWorld(db);
const HOME: LatLng = [43.4762, -80.5371];
db.prepare("UPDATE saved_locations SET lat = ?, lng = ? WHERE user_id = 1 AND kind = 'home'").run(...HOME);
const app = new Hono();
app.use('*', testUser() as never);
app.route('/api', routeRoutes(db));
app.route('/api', planRoutes(db));
let nextUser = 100;
async function post(path: string, body: unknown, user = nextUser++) {
  const res = await app.request('/api' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Test-User': String(user) }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any, headers: res.headers };
}
const ll = ([lat, lng]: LatLng) => ({ lat, lng });
/** A fresh pair of points each time, so the route cache never hides a request. */
let shift = 0;
const pair = (): [LatLng, LatLng] => {
  shift += 0.0002;
  return [[43.45 + shift, -80.5], [43.46 + shift, -80.49]];
};
const endsAt = (path: LatLng[], a: LatLng, b: LatLng) => haversineM(path[0]!, a) < 1 && haversineM(path[path.length - 1]!, b) < 1;
const lengthAgrees = (o: { km: number; path: LatLng[] }) => Math.abs(pathKm(o.path) - o.km) <= Math.max(0.051, o.km * 0.03);

try {
  await initStaticGtfs();

  // --- A normal street route
  let [a, b] = pair();
  let r = await post('/route', { mode: 'walk', from: ll(a), to: ll(b) });
  check('walk: 200 with the street path', r.status === 200 && r.json.source === 'street' && r.json.path.length === 3, JSON.stringify(r.json));
  check('walk: path starts and ends at the points asked for', endsAt(r.json.path, a, b));
  check('walk: km is the length of the path', lengthAgrees(r.json) && r.json.km > 0);
  check('walk: minutes are at 5 km/h', r.json.minutes === Math.round((r.json.km / 5) * 60));
  const walk = r.json;
  r = await post('/route', { mode: 'bike', from: ll(a), to: ll(b) });
  check('bike: its own route (one-way streets), not the walking one', r.json.source === 'street' && JSON.stringify(r.json.path) !== JSON.stringify(walk.path) && lengthAgrees(r.json) && endsAt(r.json.path, a, b));
  check('Valhalla is asked for the right kind of route', mock.valhalla.map((v) => v.mode).join() === 'pedestrian,bicycle');
  check('Valhalla gets coordinates only, with a generic client id', mock.valhalla.every((v) => v.clientId === 'commutr-demo' && Object.keys(JSON.parse(v.raw)).every((k) => ['locations', 'costing', 'costing_options', 'directions_type', 'units'].includes(k))));

  // --- Exact GPS points: rounded for Valhalla, exact on the map
  a = [43.4500123456, -80.5000987654];
  r = await post('/route', { mode: 'walk', from: ll(a), to: ll(b) });
  check('coordinates are sent with at most 5 decimals', mock.valhalla.at(-1)!.from.every((n) => /^-?\d+(\.\d{1,5})?$/.test(String(n))), String(mock.valhalla.at(-1)!.from));
  check('the drawn path still starts at the exact point', endsAt(r.json.path, a, b));

  // --- Cache and shared requests
  [a, b] = pair();
  let n = mock.valhalla.length;
  await Promise.all([1, 2, 3, 4].map(() => streetRoute('walk', a, b)));
  check('four requests at once: one Valhalla call', mock.valhalla.length === n + 1);
  await streetRoute('walk', a, b);
  check('the same route again: from the cache', mock.valhalla.length === n + 1);
  await streetRoute('bike', a, b);
  await streetRoute('walk', b, a);
  check('another mode or the way back is a new route', mock.valhalla.length === n + 3);

  // --- Bad answers
  for (const kind of ['garbage', 'far', 'short', 'loop', 'not_json', 'no_route', 'error'] as StreetAnswer[]) {
    mock.state.street = kind;
    [a, b] = pair();
    r = await post('/route', { mode: 'walk', from: ll(a), to: ll(b) });
    const guess = estimateRoute('walk', a, b);
    check(`${kind}: 200 with a straight-line estimate`, r.status === 200 && r.json.source === 'estimate' && r.json.path.length === 2 && endsAt(r.json.path, a, b) && Math.abs(r.json.km - guess.km) < 0.001, r.json.source);
    mock.state.street = 'normal';
    await streetRoute('walk', ...pair()); // a good answer resets the failure count
  }
  Object.assign(mock.state, { street: 'slow', slowMs: 900 });
  [a, b] = pair();
  const t0 = Date.now();
  r = await post('/route', { mode: 'walk', from: ll(a), to: ll(b) });
  check('slow server: an estimate as soon as the time limit passes', r.json.source === 'estimate' && Date.now() - t0 < 800, `${Date.now() - t0} ms`);

  // --- Server down: left alone for a while, then used again
  mock.state.street = 'error';
  for (let i = 0; i < 3; i++) await streetRoute('walk', ...pair());
  n = mock.valhalla.length;
  check('after repeated failures the server is left alone', (await streetRoute('walk', ...pair())).source === 'estimate' && mock.valhalla.length === n);
  mock.state.street = 'normal';
  await sleep(750);
  check('and is used again after the pause', (await streetRoute('walk', ...pair())).source === 'street');

  // --- Validation, area, limits
  [a, b] = pair();
  const ok = { mode: 'walk', from: ll(a), to: ll(b) };
  const bad: [string, unknown][] = [
    ['not JSON', '{'], ['no body', []], ['mode transit', { ...ok, mode: 'transit' }], ['mode missing', { from: ok.from, to: ok.to }], ['to missing', { mode: 'walk', from: ok.from }],
    ['lat as text', { ...ok, from: { lat: '43.45', lng: -80.5 } }], ['lat out of range', { ...ok, from: { lat: 143, lng: -80.5 } }], ['null point', { ...ok, to: null }],
  ];
  for (const [label, body] of bad) {
    r = await post('/route', body);
    check(`${label}: 400 validation_error`, r.status === 400 && r.json.error?.code === 'validation_error', String(r.status));
  }
  for (const [label, body] of [['Toronto', { ...ok, to: { lat: 43.65, lng: -79.38 } }], ['start in Guelph', { ...ok, from: { lat: 43.55, lng: -80.25 } }], ['latitude and longitude swapped', { ...ok, to: { lat: -80.49, lng: 43.45 } }]] as const) {
    r = await post('/route', body);
    check(`${label}: 422 outside_area`, r.status === 422 && r.json.error?.code === 'outside_area' && !!r.json.error.message, String(r.status));
  }
  r = await post('/route', { ...ok, to: ok.from });
  check('already there: 0 km, no request needed', r.status === 200 && r.json.km === 0 && r.json.path.length === 2);
  const codes: number[] = [];
  for (let i = 0; i < 21; i++) codes.push((r = await post('/route', ok, 77)).status);
  check('20 a minute for one user, then 429 with the wait', codes.slice(0, 20).every((c) => c === 200) && codes[20] === 429 && r.json.retry_after_sec > 0 && r.headers.get('retry-after') === String(r.json.retry_after_sec));
  check("another user isn't affected", (await post('/route', ok, 78)).status === 200);

  // --- Plans: the numbers and the line are the same route
  const library = { name: 'Test Library', lat: TEST_GRT.library.lat, lng: TEST_GRT.library.lng };
  const L: LatLng = [library.lat, library.lng];
  const option = (json: any, mode: string) => json.options?.find((o: any) => o.mode === mode);
  r = await post('/plan', { destination: library }, 1);
  check('plan from home: walk, bike and transit, all on streets', r.status === 200 && ['walk', 'bike', 'transit'].every((m) => option(r.json, m)?.source === 'street'), JSON.stringify(r.json.error ?? r.json.options?.map((o: any) => `${o.mode} ${o.km} ${o.source}`)));
  for (const o of r.json.options ?? []) {
    check(`plan ${o.mode}: path runs from the start to the destination`, endsAt(o.path, HOME, L));
    check(`plan ${o.mode}: km is the length of the path`, lengthAgrees(o), `${o.km} vs ${pathKm(o.path).toFixed(2)}`);
  }
  check('plan walk: the line is the street route', JSON.stringify(option(r.json, 'walk').path) === JSON.stringify(mockStreets('pedestrian', HOME, L)));
  const ride = option(r.json, 'transit').path as LatLng[];
  const inside = TEST_GRT.shape.filter(([lat]) => lat < TEST_GRT.stopA.lat - 0.0006 && lat > TEST_GRT.stopB.lat + 0.0006);
  check('plan transit: follows the GRT route between the stops', inside.length > 30 && inside.every((p) => ride.some((q) => haversineM(p as LatLng, q) < 1)), `${ride.length} points`);
  check('plan: map points', r.json.map_origin?.lat === HOME[0] && r.json.map_origin?.name === 'your saved home' && r.json.map_destination?.lat === L[0] && r.json.map_destination?.name === 'Test Library');

  const gps: LatLng = [43.4701, -80.5302];
  r = await post('/plan', { destination: library, origin_lat: gps[0], origin_lng: gps[1] }, 1);
  check('plan: GPS wins over the saved home', r.json.origin === 'given' && r.json.map_origin.lat === gps[0] && r.json.options.every((o: any) => endsAt(o.path, gps, L)));
  r = await post('/plan', { destination: library }, 555);
  check('plan: no GPS and no home: no_origin', r.status === 400 && r.json.error.code === 'no_origin');
  r = await post('/plan', { destination: library, origin_lat: 43.65, origin_lng: -79.38 }, 1);
  check('plan: GPS outside KW: 422 outside_area', r.status === 422 && r.json.error.code === 'outside_area');
  r = await post('/plan', { destination: { name: 'Swapped', lat: library.lng, lng: library.lat } }, 1);
  check('plan: swapped destination: 422 outside_area', r.status === 422 && r.json.error.code === 'outside_area');

  mock.state.street = 'error';
  r = await post('/plan', { destination: { ...library, lat: library.lat + 0.0011 } }, 1);
  check('plan: street server down, still a full plan', r.status === 200 && r.json.options.length === 3 && r.json.options.every((o: any) => o.source === 'estimate' && endsAt(o.path, HOME, [library.lat + 0.0011, library.lng])));
  mock.state.street = 'normal';
  await sleep(750);

  const spoken = await plan(db, 1, { destination: library });
  check('plan for the voice agent: no paths, no coordinates', !/"path"|map_origin|\d+\.\d{4,}/.test(JSON.stringify(spoken)));

  // --- Finding the right place
  const names = ['Kitchener City Hall', 'Victoria Park, Kitchener', 'Kitchener Market', 'Waterloo Public Library', 'University of Waterloo', 'Kitchener GO station'];
  check('six suggested places, names unchanged, all in the area', SUGGESTED_PLACES.map((p) => p.name).join() === names.join() && SUGGESTED_PLACES.every((p) => inKwArea(p.lat, p.lng)));
  n = mock.nominatim.length;
  for (const [said, name] of [['the Kitchener GO station', names[5]], ['take me to Victoria Park', names[1]], ['UW', names[4]]] as const) {
    const f = await resolveDestination(db, 1, said, new PlaceBook(), 2000, HOME);
    check(`"${said}" is ${name}`, f.ok && f.candidates[0]!.display_name === name && mock.nominatim.length === n);
  }
  const near: LatLng = [43.4505, -80.4925];
  const parks = [{ name: 'Victoria Park, Charles Street West, Kitchener', lat: 43.45014, lng: -80.4935, stop: true }, { name: 'Victoria Park, Kitchener', lat: 43.44611, lng: -80.499, area: true }, { name: 'Victoria Park, Kitchener', lat: 43.44642, lng: -80.49827 }];
  check('a park beats the nearer ION stop of the same name', rankResults('Victoria Park', parks, near)[0] === parks[2]);
  check('unless the stop is asked for', rankResults('Victoria Park station', parks, near)[0] === parks[0]);
  const branch = [{ name: 'City Library, Far Road, Kitchener', lat: 43.458, lng: -80.4367 }, { name: 'City Library - Main, Queen Street, Kitchener', lat: 43.4527, lng: -80.4861 }];
  check('a nearer "- Main" branch counts as the same name', rankResults('City Library', branch, near)[0] === branch[1]);
  // One person's search must never decide where another person goes.
  const goes = async (user: number, said: string, at: LatLng) => {
    const f = await resolveDestination(db, user, said, new PlaceBook(), 3000, at);
    return f.ok ? f.candidates[0]! : null;
  };
  const southEast: LatLng = [43.4, -80.4], northWest: LatLng = [43.499, -80.53];
  const cafes = await discoverPlaces('cafes within 2 km', { db, userId: 900, origin: { at: southEast, kind: 'given' } });
  const named = cafes.places![0] as { name: string; lat: number; lng: number };
  const short = named.name.split(', ')[0]!;
  const same = (p: { at: LatLng } | null, q: { lat: number; lng: number }) => !!p && haversineM(p.at, [q.lat, q.lng]) < 2;
  check('Muta: "take me to that one" goes to the branch it just named', same(await goes(900, short, southEast), named) && same(await goes(900, named.name, southEast), named), named.name);
  const theirs = await goes(901, short, northWest);
  check("another user's same words go to the branch near them", !!theirs && !same(theirs, named) && haversineM(theirs.at, northWest) < 2000, theirs?.display_name);
  check('both people keep their own', same(await goes(900, short, southEast), named));
  const cafes2 = await discoverPlaces('cafes within 2 km', { db, userId: 900, origin: { at: northWest, kind: 'given' } });
  check('a newer search replaces the older name', same(await goes(900, short, northWest), cafes2.places![0] as { lat: number; lng: number }) && !same(await goes(900, short, northWest), named));
  rememberShown(902, [{ name: 'Mock Donuts, King Street, Kitchener', lat: 43.44, lng: -80.48 }, { name: 'Mock Donuts, Weber Street, Waterloo', lat: 43.5, lng: -80.53 }]);
  check('two branches in one answer: the one named first', /King/.test((await goes(902, 'mock donuts', northWest))?.display_name ?? ''));
  const { readFileSync } = await import('node:fs');
  check('nothing about people or their results in the shared cache file', !/Donuts/.test(readFileSync(process.env.GEOCODE_CACHE_FILE!, 'utf8')));

  // --- The transit estimate is what following the plan pays
  r = await post('/plan', { destination: library }, 1);
  const bus = option(r.json, 'transit');
  const line = bus.path as LatLng[], boardAt = line.findIndex((p) => haversineM(p, [TEST_GRT.stopA.lat, TEST_GRT.stopA.lng]) < 100);
  let alightAt = line.length - 1;
  while (haversineM(line[alightAt]!, [TEST_GRT.stopB.lat, TEST_GRT.stopB.lng]) >= 100) alightAt--;
  const fixes: { lat: number; lng: number; accuracy: number; timestamp: string }[] = [];
  let clock = Date.now() - 3 * 3600_000;
  const fix = (p: LatLng) => fixes.push({ lat: p[0], lng: p[1], accuracy: 5, timestamp: new Date(clock).toISOString() });
  fix(line[0]!);
  for (let i = 1; i < line.length; i++) {
    const p = line[i - 1]!, q = line[i]!, m = haversineM(p, q), riding = i > boardAt && i <= alightAt;
    if (i === boardAt + 1) for (let w = 0; w < 30; w++) (clock += 10_000), fix(p); // waiting for the bus
    const steps = Math.max(1, Math.round(m / (riding ? 60 : 13)));
    for (let k = 1; k <= steps; k++) {
      clock += ((m / steps) / (riding ? 7 : 1.35)) * 1000 * (1 + 0.2 * Math.sin(i * 3 + k));
      fix([p[0] + ((q[0] - p[0]) * k) / steps, p[1] + ((q[1] - p[1]) * k) / steps]);
    }
  }
  const scored = scoreTrip({ mode: 'transit', points: fixes, previousTrip: null, nearestStopMeters });
  const paid = tripPoints(scored.verified_km, 'transit', scored.confidence!, 1, scored.walk_link_km);
  const promised = tripPoints(bus.points_km, 'transit', 1, 1, bus.walk_km);
  check('riding the planned trip pays the estimate, within 2 points', Math.abs(paid - promised) <= 2 && scored.confidence === 1, `${promised} promised, ${paid} paid; ${JSON.stringify(scored)}`);
  check('transit steps give no advice about when to start tracking', !/in the app|start your/i.test(bus.steps.join(' ')), bus.steps.join(' '));

  // --- Cached plans never mix places or people
  const from = { at: HOME, kind: 'home' as const, name: 'your saved home' };
  const key = () => planCacheKey(1, 'home', from, personalPlaceAt(db, 1, 'home'));
  const before = key();
  db.prepare("UPDATE saved_locations SET lat = 43.46 WHERE user_id = 1 AND kind = 'home'").run();
  check('moving home: the old plan is not reused', key() !== before);
  rememberShown(1, [{ name: 'Shown Place, A Street', lat: 43.45, lng: -80.5 }]);
  const shownKey = () => planCacheKey(1, 'shown place', from, personalPlaceAt(db, 1, 'shown place'));
  const k1 = shownKey();
  rememberShown(1, [{ name: 'Shown Place, B Street', lat: 43.47, lng: -80.52 }]);
  check('a newly named place: the plan to the older one is not reused', shownKey() !== k1);
  check('other user, other start or other name of the start: other key', new Set([planCacheKey(1, 'x', from), planCacheKey(2, 'x', from), planCacheKey(1, 'x', { ...from, at: [43.47, -80.53] }), planCacheKey(1, 'x', { ...from, name: 'Elsewhere' })]).size === 4);

  // --- The whole-server ceiling
  const { fileURLToPath } = await import('node:url');
  const street = fileURLToPath(new URL('../src/planner/street.ts', import.meta.url));
  const code = `import(${JSON.stringify(street)}).then(async ({ streetRoute }) => { const out = await Promise.all([...Array(10)].map((_, i) => streetRoute('walk', [43.45 + i / 1000, -80.5], [43.47, -80.49]))); console.log(out.filter((x) => x.source === 'street').length); });`;
  // A child process: the limits are read once at start. It must not block this one, which runs the mock.
  const { spawn } = await import('node:child_process');
  n = mock.valhalla.length;
  const out = await new Promise<string>((resolve) => {
    const child = spawn('npx', ['tsx', '-e', code], { env: { ...process.env, STREET_BURST: '3', STREET_PER_SECOND: '1', STREET_TIMEOUT_MS: '2500' } });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.on('exit', () => resolve(text.trim()));
  });
  check('ten new routes at once: only the burst (and one after it) reach the server', ['3', '4'].includes(out) && mock.valhalla.length - n === Number(out), `${out} street routes`);
} finally {
  await mock.stop();
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${total - failures}/${total} checks passed`);
process.exit(failures ? 1 : 0);
