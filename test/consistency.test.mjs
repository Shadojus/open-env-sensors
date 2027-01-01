// One truth for all six surfaces: the same data, the same AQI, the same version, the same fields.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from '../src/index.mjs';
import { createApp, openApiSpec, RateLimiter } from '../src/server.mjs';
import { TOOLS, handleMessage } from '../src/mcp.mjs';

const root = new URL('../', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, root));
const text = (rel) => read(rel).toString('utf8');
const cli = fileURLToPath(new URL('src/cli.mjs', root));
const pkg = JSON.parse(text('package.json'));
const seed = JSON.parse(text('data/seed.json'));

const HOME = {
  'sensor-community': 'https://sensor.community/',
  'pegelonline-wsv': 'https://www.pegelonline.wsv.de/',
  'usgs-water': 'https://waterdata.usgs.gov/',
  'bfs-odl': 'https://odlinfo.bfs.de/',
};
const READINGS = { air: ['no2', 'o3', 'pm10', 'pm25'], river: ['dischargeM3s', 'levelCm'], radiation: ['doseUsvH'] };

test('snapshot holds only readings of the declared sources, taken at the stated time', () => {
  const declared = Object.fromEntries(E.SOURCES.sources.map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(declared).sort(), Object.keys(HOME).sort());
  assert.equal(seed.count, seed.sensors.length);
  const taken = Date.parse(seed.generated);
  assert.ok(Number.isFinite(taken));
  for (const s of seed.sensors) {
    const src = declared[s.source];
    assert.ok(src, `${s.id}: source ${s.source} is not in SOURCES.json`);
    assert.equal(s.domain, src.domain, s.id);
    assert.ok(s.id.startsWith(`${s.source}:`), s.id);
    assert.ok(String(s.officialUrl).startsWith(HOME[s.source]), `${s.id}: ${s.officialUrl}`);
    assert.deepEqual(Object.keys(s.readings).sort(), READINGS[s.domain], s.id);
    const age = taken - Date.parse(s.measuredAt);
    assert.ok(age > -864e5 && age < 7 * 864e5, `${s.id}: measured ${s.measuredAt}, snapshot ${seed.generated}`);
    if (s.domain === 'air') {
      const a = E.computeAqi(s.readings.pm25, s.readings.pm10, s.readings.no2, s.readings.o3);
      assert.deepEqual([s.aqi, s.aqiCategory, s.aqiDominant], [a.aqi, a.category, a.dominant], s.id);
    }
  }
  // One license text per source
  for (const id of Object.keys(HOME)) {
    assert.equal(new Set(seed.sensors.filter((s) => s.source === id).map((s) => s.license)).size, 1, id);
  }
});

test('copies of the snapshot and the manifest match data/', () => {
  const sha = (rel) => createHash('sha256').update(read(rel)).digest('hex');
  assert.equal(sha('docs/seed.json'), sha('data/seed.json'), 'run npm run build:data');
  assert.equal(sha('python/shadojus_env_sensors/data/seed.json'), sha('data/seed.json'), 'run npm run build:data');
  assert.equal(sha('python/shadojus_env_sensors/data/SOURCES.json'), sha('data/SOURCES.json'), 'run npm run build:data');
  const manifest = JSON.parse(text('data/.manifest.json'));
  assert.equal(manifest.files['data/seed.json'].sha256, sha('data/seed.json'), 'run npm run build:data');
  assert.equal(manifest.files['data/SOURCES.json'].sha256, sha('data/SOURCES.json'), 'run npm run build:data');
  assert.equal(manifest.sensorCount, seed.sensors.length);
  assert.deepEqual(Object.keys(manifest.bySource).sort(), Object.keys(HOME).sort());
  assert.equal(manifest.sourceCount, Object.keys(manifest.bySource).length);
});

test('README, SOURCES.json and the code name the same sources, hosts and endpoints', () => {
  const readme = text('README.md');
  for (const s of E.SOURCES.sources) {
    assert.ok(readme.includes(`\`${s.id}\``), `README lacks ${s.id}`);
    assert.ok(readme.includes(s.liveUrl), `README lacks the live endpoint of ${s.id}`);
    assert.ok(E.ALLOWED_HOSTS.includes(new URL(s.liveUrl.replace(/[{}]/g, '')).hostname), s.id);
    // The URL the engine really builds has the shape that is documented
    const built = E.buildLiveUrl(s.id, { lat: 50.94, lng: 6.96, radiusKm: 30 });
    assert.equal(built.split(/[?=]/)[0], s.liveUrl.split(/[?=]/)[0], s.id);
    assert.ok(E.isAllowedUrl(built), built);
  }
  assert.ok(readme.includes(`${seed.sensors.length} real readings captured on ${seed.generated.slice(0, 10)}`), 'README states size and date of the snapshot');
  const py = text('python/shadojus_env_sensors/client.py');
  for (const h of E.ALLOWED_HOSTS) assert.ok(py.includes(`"${h}"`), `python allowlist lacks ${h}`);
});

test('AQI follows the EPA tables: truncation, bracket edges, reference values', () => {
  const cases = [
    ['pm25', 0, 0], ['pm25', 9.0, 50], ['pm25', 9.09, 50], ['pm25', 9.1, 51], ['pm25', 12.4, 57], ['pm25', 35.4, 100],
    ['pm25', 35.49, 100], ['pm25', 35.5, 101], ['pm25', 55.4, 150], ['pm25', 55.5, 151], ['pm25', 125.4, 200],
    ['pm25', 225.4, 300], ['pm25', 225.5, 301], ['pm25', 325.4, 500], ['pm25', 900, 500],
    ['pm10', 54, 50], ['pm10', 54.9, 50], ['pm10', 55, 51], ['pm10', 154, 100], ['pm10', 155, 101], ['pm10', 604, 500],
    ['no2', 53 * 1.88, 50], ['no2', 100 * 1.88 + 0.01, 100], ['o3', 54 * 1.96 + 0.01, 50], ['o3', 70 * 1.96 + 0.01, 100], ['o3', 200 * 1.96 + 0.01, 300],
  ];
  for (const [k, v, want] of cases) assert.equal(E.subIndex(k, v), want, `${k} ${v}`);
  for (const bad of [null, undefined, '', 'x', -1, NaN, Infinity, true]) assert.equal(E.subIndex('pm25', bad), null, String(bad));
  assert.throws(() => E.subIndex('constructor', 1), RangeError);
  assert.deepEqual(E.computeAqi(12.4, 28.0, 19.0, 44.0), {
    aqi: 57, category: 'Moderate', dominant: 'pm25', subIndices: { pm25: 57, pm10: 26, no2: 9, o3: 20 },
  });
  assert.ok(text('README.md').includes("{ aqi: 57, category: 'Moderate', dominant: 'pm25', subIndices: { pm25: 57, pm10: 26, no2: 9, o3: 20 } }"));
  // The sub-index never falls when the concentration rises
  for (const k of Object.keys(E.BREAKPOINTS)) {
    let last = -1;
    for (let v = 0; v <= 1300; v += 0.05) {
      const s = E.subIndex(k, v);
      assert.ok(s >= last && s <= 500, `${k} ${v}`);
      last = s;
    }
  }
});

/** Values that hit every bracket and its edges. */
const AQI_GRID = [];
for (let v = 0; v <= 700; v += 0.37) AQI_GRID.push(Math.round(v * 100) / 100);
for (const edge of [9, 9.05, 9.1, 35.4, 35.45, 35.5, 54, 54.5, 55, 55.4, 55.5, 125.4, 125.5, 154, 155, 225.4, 225.5, 254, 255, 325.4, 354, 355, 424, 425, 604]) AQI_GRID.push(edge);

test('explorer computes the same AQI as the engine', () => {
  const js = text('docs/explorer.js');
  const block = js.slice(js.indexOf('// AQI-BEGIN'), js.indexOf('// AQI-END'));
  assert.ok(block.length > 500, 'AQI block of the explorer not found');
  const computeAQI = new Function(`${block}; return computeAQI;`)();
  for (const pm25 of AQI_GRID) {
    for (const pm10 of [null, pm25 * 1.7]) {
      const want = E.computeAqi(pm25, pm10);
      const got = computeAQI({ pm25, pm10 });
      assert.deepEqual([got.aqi, got.category, got.dominant], [want.aqi, want.category, want.dominant], `pm25 ${pm25}, pm10 ${pm10}`);
    }
  }
  assert.equal(computeAQI({ pm25: null, pm10: null }).aqi, null);
  assert.equal(computeAQI(undefined).aqi, null);
});

test('python computes the same AQI and carries the same version', (t) => {
  const py = ['python3', 'python'].find((bin) => spawnSync(bin, ['--version']).status === 0);
  if (!py) return t.skip('no python on this machine');
  const code = [
    'import json, sys',
    'from shadojus_env_sensors import compute_aqi, __version__',
    'grid = json.load(sys.stdin)',
    'out = [compute_aqi(pm25=v, pm10=v * 1.7, no2=v * 2.1, o3=v * 0.9) for v in grid]',
    'print(json.dumps({"version": __version__, "out": out}))',
  ].join('\n');
  const run = spawnSync(py, ['-c', code], { cwd: fileURLToPath(new URL('python/', root)), input: JSON.stringify(AQI_GRID), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const { version, out } = JSON.parse(run.stdout);
  assert.equal(version, pkg.version);
  AQI_GRID.forEach((v, i) => assert.deepEqual(out[i], E.computeAqi(v, v * 1.7, v * 2.1, v * 0.9), `value ${v}`));
  assert.match(text('python/pyproject.toml'), new RegExp(`^version = "${pkg.version.replaceAll('.', '\\.')}"$`, 'm'));
});

test('one version everywhere', async () => {
  assert.equal(E.VERSION, pkg.version);
  assert.equal(openApiSpec().info.version, pkg.version);
  const init = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.version, pkg.version);
  const out = spawnSync(process.execPath, [cli, '--version'], { encoding: 'utf8' });
  assert.equal(out.stdout.trim(), pkg.version);
  assert.deepEqual(pkg.dependencies, {}, 'zero runtime dependencies');
});

test('coordinates: missing is not zero, on every way in', async () => {
  for (const bad of [null, undefined, '', ' ', true, false, [], {}, 'x', NaN, 91]) {
    await assert.rejects(E.sensorsNear(bad, 13.4), RangeError, `lat ${JSON.stringify(bad)}`);
    await assert.rejects(E.sensorsNear(52.5, bad === 91 ? 181 : bad), RangeError, `lng ${JSON.stringify(bad)}`);
  }
  assert.ok((await E.sensorsNear('52.52', '13.405')).length > 0, 'numeric strings are fine');
  assert.equal((await E.sensorsNear(0, 0, { radiusKm: 500 })).length, 0);
  const viaMcp = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query_air_quality', arguments: { lat: null, lng: null } } });
  assert.equal(viaMcp.result.isError, true);
  const viaCli = spawnSync(process.execPath, [cli, 'near', '95', '0'], { encoding: 'utf8' });
  assert.equal(viaCli.status, 1);
  assert.match(viaCli.stderr, /lat must be in/);
});

test('radius and limit: zero means zero, nonsense means the default', async () => {
  const pool = E.seedSensors();
  const at = pool[0];
  assert.deepEqual((await E.sensorsNear(at.lat, at.lng, { radiusKm: 0, pool })).map((s) => s.distanceKm), [0]);
  const all = await E.sensorsNear(at.lat, at.lng, { pool, limit: 500 });
  for (const junk of ['abc', '', null, undefined, NaN, -5]) {
    assert.equal((await E.sensorsNear(at.lat, at.lng, { pool, radiusKm: junk, limit: 500 })).length, all.length, `radius ${junk}`);
    assert.equal((await E.sensorsNear(at.lat, at.lng, { pool, limit: junk })).length, Math.min(25, all.length), `limit ${junk}`);
  }
  assert.equal((await E.sensorsNear(at.lat, at.lng, { pool, limit: 3.9 })).length, 3);
  assert.equal(E.querySensors(pool, { limit: 0 }).length, 100);
});

/** Upstream double: answers per host, remembers what was asked. */
function upstream(answers) {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const host = new URL(url).hostname;
    if (!(host in answers)) return { ok: false, status: 503 };
    return { ok: true, json: async () => answers[host] };
  };
  return { asked, fetchImpl };
}
const gauge = (name, lat, lng, value) => ({
  uuid: `u-${name}`, shortname: name, latitude: lat, longitude: lng,
  timeseries: [{ shortname: 'W', currentMeasurement: { value, timestamp: '2026-12-24T10:00:00+01:00' } }],
});

test('live: asks the requested radius, only the sources that cover the point', async () => {
  const cologne = upstream({ 'www.pegelonline.wsv.de': [gauge('NAH', 50.94, 6.96, 250), gauge('FERN', 51.4, 6.96, 300)] });
  const near = await E.sensorsNear(50.94, 6.96, { domain: 'river', radiusKm: 60, live: true, fetchImpl: cologne.fetchImpl });
  assert.equal(cologne.asked.length, 1, 'USGS is not asked in Germany');
  assert.match(cologne.asked[0], /radius=60&/);
  assert.deepEqual(near.map((s) => s.id), ['pegelonline-wsv:nah', 'pegelonline-wsv:fern']);
  assert.deepEqual([near.isLive, near.fallback, near.errors], [true, false, []]);

  assert.deepEqual(E.selectLiveSources(50.94, 6.96), ['sensor-community', 'pegelonline-wsv', 'bfs-odl']);
  assert.deepEqual(E.selectLiveSources(38.9, -77.04), ['sensor-community', 'usgs-water']);
  assert.deepEqual(E.selectLiveSources(21.3, -157.86, { domain: 'river' }), ['usgs-water'], 'Hawaii');
  assert.deepEqual(E.selectLiveSources(35.68, 139.77), ['sensor-community'], 'Tokyo');
  assert.deepEqual(E.selectLiveSources(35.68, 139.77, { domain: 'radiation' }), []);
  assert.deepEqual(E.selectLiveSources(35.68, 139.77, { source: 'bfs-odl' }), ['bfs-odl'], 'a named source is asked anywhere');
  assert.deepEqual(E.selectLiveSources(50, 7, { source: 'nope' }), []);

  for (const [id, km] of Object.entries(E.LIVE_RADIUS_KM)) {
    const far = E.buildLiveUrl(id, { lat: 50.94, lng: 6.96, radiusKm: 5000 });
    const box = far.match(/b[Bb][Oo][Xx]=([-\d.,]+)/i)?.[1].split(',').map(Number);
    if (box) assert.ok((box[3] - box[1]) * 111.32 / 2 <= km + 1, `${id} box is larger than ${km} km`);
    else assert.ok(far.includes(`${km}`), `${id} radius is larger than ${km} km`);
  }
});

test('live: USGS station names are looked up once, and readings survive without them', async () => {
  const row = (id, lng) => ({
    geometry: { coordinates: [lng, 38.9] },
    properties: { monitoring_location_id: id, parameter_code: '00065', value: '1', time: '2027-01-01T10:00:00+00:00' },
  });
  const ask = async (rows, names) => {
    const asked = [];
    const fetchImpl = async (url) => {
      asked.push(url);
      const list = url.includes('/monitoring-locations/') ? names : rows;
      return list ? { ok: true, json: async () => ({ features: list }) } : { ok: false, status: 429 };
    };
    const res = await E.sensorsNear(38.9, -77.04, { domain: 'river', radiusKm: 20, live: true, fetchImpl });
    return { asked, res };
  };
  const known = seed.sensors.find((s) => s.source === 'usgs-water');
  const a = await ask([row(`USGS-${known.upstreamId}`, -77.04)], null);
  assert.deepEqual([a.asked.length, a.res[0].name], [1, known.name], 'a name from the snapshot needs no request');

  const b = await ask([row('USGS-99999901', -77.04)], null);
  assert.deepEqual([b.asked.length, b.res.isLive, b.res[0].name], [2, true, 'USGS 99999901']);

  const named = [{ id: 'USGS-99999901', properties: { monitoring_location_name: 'Test Creek at Town' } }];
  const c = await ask([row('USGS-99999901', -77.04)], named);
  assert.deepEqual([c.res[0].name, c.res[0].water], ['Test Creek at Town', 'TEST CREEK']);
  const d = await ask([row('USGS-99999901', -77.04)], null);
  assert.deepEqual([d.asked.length, d.res[0].name], [1, 'Test Creek at Town'], 'the name is remembered');

  const down = await ask(null, null);
  assert.deepEqual([down.res.isLive, down.res.fallback, down.res.errors[0].source], [false, true, 'usgs-water']);
});

test('live: a failed source falls back to the snapshot, an empty answer stays empty', async () => {
  const down = upstream({});
  const fb = await E.sensorsNear(52.52, 13.405, { domain: 'air', radiusKm: 30, live: true, fetchImpl: down.fetchImpl });
  assert.deepEqual([fb.isLive, fb.fallback], [false, true]);
  assert.equal(fb.errors[0].source, 'sensor-community');
  assert.ok(fb.length > 0 && fb.every((s) => Date.parse(s.measuredAt) <= Date.parse(seed.generated) + 864e5), 'fallback rows are the snapshot');

  const empty = upstream({ 'data.sensor.community': [] });
  const none = await E.sensorsNear(52.52, 13.405, { domain: 'air', radiusKm: 30, live: true, fetchImpl: empty.fetchImpl });
  assert.equal(none.length, 0, 'no old readings are handed out as an answer to a live question');
  assert.deepEqual([none.isLive, none.fallback, none.errors], [false, false, []]);

  const outside = upstream({});
  const tokyo = await E.sensorsNear(35.68, 139.77, { domain: 'radiation', live: true, fetchImpl: outside.fetchImpl });
  assert.deepEqual([tokyo.length, tokyo.fallback, outside.asked.length], [0, false, 0]);
});

test('parsers: BfS station status and ids, Sensor.Community without id or country', () => {
  const odl = E.parseBfsOdl({
    features: [
      { geometry: { coordinates: [7, 51] }, properties: { id: 'DEZ0001', kenn: '051110000', name: 'Köln-Süd', value: 0.09, site_status: 1 } },
      { geometry: { coordinates: [7.1, 51] }, properties: { id: 'DEZ0002', kenn: '051110001', name: 'Defekt', value: 0.2, site_status: 2 } },
      { geometry: { coordinates: [7.2, 51] }, properties: { id: 'DEZ0003', kenn: '051110002', name: 'Test', value: 0.1, site_status: 3 } },
      { geometry: { coordinates: [7.3, 51] }, properties: { id: 'DEZ0004', kenn: '051110003', name: 'Leer', value: null, site_status: 1 } },
      { geometry: { coordinates: [7.4, 51] }, properties: { kenn: '051110004', value: 0.11 } },
    ],
  });
  assert.deepEqual(odl.map((s) => [s.id, s.upstreamId]), [['bfs-odl:koeln-sued', 'DEZ0001'], ['bfs-odl:051110004', '051110004']]);

  const row = (sensor, location) => ({ sensor, location: { latitude: 52.5, longitude: 13.4, ...location }, sensordatavalues: [{ value_type: 'P2', value: '5' }] });
  const sc = E.parseSensorCommunity([row({ id: 7 }, {}), row({}, {}), row({ id: 8 }, { country: 'pl' })]);
  assert.deepEqual(sc.map((s) => [s.id, s.country]), [['sensor-community:7', null], ['sensor-community:8', 'PL']]);
});

test('OpenAPI describes what the server really answers', async () => {
  const spec = openApiSpec();
  const app = createApp({ limiter: new RateLimiter({ limit: 1000 }) });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    const list = spec.components.schemas.SensorList;
    const sensor = spec.components.schemas.EnvSensor;
    const near = await (await fetch(`${base}/v1/sensors/near?lat=52.52&lng=13.405&radiusKm=60&limit=500`)).json();
    assert.deepEqual(Object.keys(near).sort(), Object.keys(list.properties).sort());
    assert.deepEqual(Object.keys(near).sort(), [...list.required].sort());
    for (const s of near.sensors) {
      for (const k of Object.keys(s)) assert.ok(k in sensor.properties, `EnvSensor lacks ${k}`);
      for (const k of sensor.required) assert.ok(k in s, `${s.id} lacks ${k}`);
    }
    const all = await (await fetch(`${base}/v1/sensors?limit=500`)).json();
    assert.deepEqual(Object.keys(all).sort(), Object.keys(list.properties).sort());
    const health = await (await fetch(`${base}/health`)).json();
    assert.deepEqual(Object.keys(health).sort(), Object.keys(spec.components.schemas.Health.properties).sort());
    assert.equal(health.sensors, seed.sensors.length);

    for (const [path, item] of Object.entries(spec.paths)) {
      assert.ok(item.get.summary, `${path} has no summary`);
      assert.ok(item.get.responses[429], `${path} does not document 429`);
    }
    for (const path of ['/v1/sensors/near', '/v1/air/near', '/v1/rivers/near', '/v1/radiation/near']) {
      const names = spec.paths[path].get.parameters.map((p) => p.name);
      for (const n of ['lat', 'lng', 'radiusKm', 'limit', 'source', 'live']) assert.ok(names.includes(n), `${path} lacks ${n}`);
      assert.ok(spec.paths[path].get.responses[400] && spec.paths[path].get.responses[503], path);
    }
    // Same parameters on the MCP tools and the Python client
    const py = text('python/shadojus_env_sensors/client.py');
    for (const tool of TOOLS.filter((t) => t.name !== 'list_env_sources')) {
      for (const n of ['lat', 'lng', 'radiusKm', 'limit', 'source', 'live']) assert.ok(n in tool.inputSchema.properties, `${tool.name} lacks ${n}`);
    }
    for (const n of ['radiusKm=radius_km', 'limit=limit', 'live=live', 'source=source']) assert.ok(py.includes(n), `python client lacks ${n}`);

    // Empty and zero values of radiusKm and limit behave like in the SDK
    const zero = await (await fetch(`${base}/v1/sensors/near?lat=52.52&lng=13.405&radiusKm=0`)).json();
    assert.equal(zero.count, 0);
    const blank = await (await fetch(`${base}/v1/sensors/near?lat=52.52&lng=13.405&radiusKm=&limit=`)).json();
    assert.equal(blank.count, 25);
  } finally {
    app.close();
  }
});

test('explorer uses the same station ids, hosts and limits as the engine', () => {
  const js = text('docs/explorer.js');
  const html = text('docs/index.html');
  assert.match(js, /`bfs-odl:\$\{slugify\(p\.name \|\| p\.id \|\| p\.kenn \|\| f\.id\)\}`/);
  assert.match(js, /`pegelonline-wsv:\$\{slugify\(st\.shortname \|\| st\.longname \|\| st\.number \|\| st\.uuid\)\}`/);
  assert.doesNotMatch(html, /\(\d+\)<\/span>|">\d+<\/span> STATIONS/, 'no station counts typed into the page');
  // Every upstream the page fetches from is one the engine allows, and the page's CSP allows no other
  const fetched = [...js.matchAll(/url: \(lat, lng\) =>[^`]*`(https:\/\/[^/`]+)/g)].map((m) => new URL(m[1]).hostname);
  const boxed = js.match(/return `(https:\/\/[^/`]+)\/ogc/)[1];
  const hosts = [...new Set([...fetched, new URL(boxed).hostname])].sort();
  assert.equal(hosts.length, 3);
  for (const h of hosts) assert.ok(E.ALLOWED_HOSTS.includes(h), h);
  const csp = html.match(/connect-src 'self' ([^;]+);/)[1].split(' ').map((u) => new URL(u).hostname).sort();
  assert.deepEqual(csp, hosts);
  assert.match(js, /LIVE_AIR_RADIUS_KM = 25;/);
  assert.equal(E.LIVE_RADIUS_KM['sensor-community'], 25);
});
