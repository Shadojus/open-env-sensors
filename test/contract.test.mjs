import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from '../src/index.mjs';
import { createApp, RateLimiter } from '../src/server.mjs';
import { buildDb, buildManifest, DEFAULT_DB_PATH } from '../tools/build-data.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

test('seed has 90+ captured records across all 3 domains and 4 live sources with valid coords & unique ids', () => {
  const s = E.seedSensors();
  assert.ok(s.length >= 90, `expected >=90 sensors, got ${s.length}`);
  assert.equal(new Set(s.map((x) => x.id)).size, s.length);
  for (const d of ['air', 'river', 'radiation']) {
    assert.ok(s.some((x) => x.domain === d), `missing domain ${d}`);
  }
  for (const src of ['sensor-community', 'pegelonline-wsv', 'usgs-water', 'bfs-odl']) {
    assert.ok(s.some((x) => x.source === src), `missing source ${src}`);
  }
  for (const x of s) {
    assert.ok(x.lat >= -90 && x.lat <= 90 && x.lng >= -180 && x.lng <= 180, x.id);
    assert.ok(x.readings && typeof x.readings === 'object', x.id);
    if (x.domain === 'air') assert.ok(Number.isInteger(x.aqi) && x.aqi >= 0, x.id);
    if (x.domain === 'river') assert.ok(typeof x.readings.levelCm === 'number', x.id);
    if (x.domain === 'radiation') assert.ok(typeof x.readings.doseUsvH === 'number' && x.readings.doseUsvH > 0, x.id);
  }
});

test('SOURCES allowlist, spatial URL builders, and HTTPS URL guard', () => {
  assert.equal(E.SOURCES.sources.length, 4);
  assert.deepEqual(E.DEFAULT_LIVE_SOURCES, ['sensor-community', 'pegelonline-wsv', 'usgs-water', 'bfs-odl']);
  for (const u of Object.values(E.LIVE_URLS)) assert.ok(E.isAllowedUrl(u), u);

  const bbox = E.computeBbox(38.9, -77.04, 500);
  assert.ok(bbox.east - bbox.west <= 4, 'bbox lng span clamped <= 4 deg');
  assert.ok(bbox.north - bbox.south <= 4, 'bbox lat span clamped <= 4 deg');

  assert.match(E.buildLiveUrl('sensor-community', { lat: 50.94, lng: 6.96, radiusKm: 15 }), /filter\/area=50\.94,6\.96,15$/);
  assert.match(E.buildLiveUrl('pegelonline-wsv', { lat: 50.94, lng: 6.96, radiusKm: 50 }), /latitude=50\.94&longitude=6\.96&radius=50/);
  assert.match(E.buildLiveUrl('usgs-water', { lat: 38.9, lng: -77.04, radiusKm: 25 }), /latest-continuous\/items\?f=json&limit=1000&bbox=-77\.\d+,38\.\d+,-76\.\d+,39\.\d+&time=PT36H&filter-lang=cql-text&filter=parameter_code%20IN%20\('00065','00060'\)$/);
  assert.match(E.buildLiveUrl('bfs-odl', { lat: 50.94, lng: 6.96, radiusKm: 50 }), /maxFeatures=400&BBOX=6\.\d+,50\.\d+,7\.\d+,51\.\d+/);

  for (const bad of [
    'http://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json',
    'https://evil.example/data.json',
    'https://user:pass@data.sensor.community/static/v2/data.json',
    'https://data.sensor.community.evil.com/x',
    'https://127.0.0.1/',
    'not-a-url',
  ]) {
    assert.equal(E.isAllowedUrl(bad), false, bad);
  }
});

test('US EPA 2024 AQI calculation across PM2.5, PM10, NO2, O3', () => {
  assert.equal(E.computeAqi(null, null, null, null), null);
  const g = E.computeAqi(9.0, 20, 10, 30);
  assert.equal(g.aqi, 50);
  assert.equal(g.category, 'Good');
  assert.equal(g.dominant, 'pm25');

  const m = E.computeAqi(35.4, 40, null, null);
  assert.equal(m.aqi, 100);
  assert.equal(m.category, 'Moderate');

  const u = E.computeAqi(10, 200, 20, 40);
  assert.equal(u.dominant, 'pm10');
  assert.ok(u.aqi > 100 && u.aqi <= 150);
  assert.equal(u.category, 'Unhealthy for Sensitive Groups');

  const extreme = E.computeAqi(500, null, null, null);
  assert.equal(extreme.aqi, 500);
  assert.equal(extreme.category, 'Hazardous');
});

test('Upstream parsers: Pegelonline, Sensor.Community, USGS Water, BfS ODL', () => {
  const pegel = E.parsePegelonline([
    {
      uuid: 'u-1',
      shortname: 'KOELN',
      longname: 'KÖLN',
      km: 688,
      latitude: 50.937,
      longitude: 6.963,
      water: { shortname: 'RHEIN', longname: 'RHEIN' },
      timeseries: [
        { shortname: 'W', unit: 'cm', currentMeasurement: { timestamp: '2026-11-28T10:00:00+01:00', value: 312.4 } },
        { shortname: 'Q', unit: 'm³/s', currentMeasurement: { timestamp: '2026-11-28T10:00:00+01:00', value: 1640.5 } },
      ],
    },
    { uuid: 'no-coords', shortname: 'BAD' },
  ]);
  assert.equal(pegel.length, 1);
  assert.equal(pegel[0].id, 'pegelonline-wsv:koeln');
  assert.equal(pegel[0].readings.levelCm, 312.4);
  assert.equal(pegel[0].readings.dischargeM3s, 1640.5);

  const sc = E.parseSensorCommunity([
    {
      id: 1,
      timestamp: '2026-11-28 10:00:00',
      location: { id: 10, latitude: '52.520', longitude: '13.405', country: 'DE', indoor: 0 },
      sensor: { id: 999, sensor_type: { name: 'SDS011' } },
      sensordatavalues: [
        { value_type: 'P1', value: '22.4' },
        { value_type: 'P2', value: '11.2' },
      ],
    },
    {
      id: 2,
      location: { id: 11, latitude: '52.52', longitude: '13.40', indoor: 1 },
      sensordatavalues: [{ value_type: 'P2', value: '50.0' }],
    },
  ]);
  assert.equal(sc.length, 1);
  assert.equal(sc[0].id, 'sensor-community:999');
  assert.equal(sc[0].readings.pm25, 11.2);
  assert.equal(sc[0].readings.pm10, 22.4);
  assert.ok(sc[0].aqi > 50);

  const reading = (parameter_code, value, time) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [-77.1276, 38.9498] },
    properties: { monitoring_location_id: 'USGS-01646500', parameter_code, statistic_id: '00011', value, time },
  });
  const usgs = E.parseUsgsWater({
    type: 'FeatureCollection',
    features: [
      reading('00065', '10.0', '2027-01-01T10:00:00+00:00'),
      reading('00065', '99.0', '2026-12-31T10:00:00+00:00'),
      reading('00060', '1000', '2027-01-01T09:45:00+00:00'),
      reading('00010', '5', '2027-01-01T11:00:00+00:00'),
      reading('00060', null, '2027-01-01T12:00:00+00:00'),
    ],
  }, new Map([['USGS-01646500', 'Potomac River near Wash, DC']]));
  assert.equal(usgs[0].name, 'Potomac River near Wash, DC');
  assert.equal(usgs[0].water, 'POTOMAC RIVER');
  assert.equal(usgs[0].measuredAt, '2027-01-01T10:00:00+00:00');
  assert.equal(usgs.length, 1);
  assert.equal(usgs[0].id, 'usgs-water:01646500');
  assert.equal(usgs[0].readings.levelCm, 304.8);
  assert.equal(usgs[0].readings.dischargeM3s, 28.32);

  const odl = E.parseBfsOdl({
    features: [
      {
        id: 'f1',
        geometry: { coordinates: [13.405, 52.52] },
        properties: { name: 'Berlin', value: 0.094, end_measure: '2026-11-28T10:00:00Z' },
      },
    ],
  });
  assert.equal(odl.length, 1);
  assert.equal(odl[0].id, 'bfs-odl:berlin');
  assert.equal(odl[0].readings.doseUsvH, 0.094);
});

test('fetchAllowed blocks non-allowlisted URLs and sensorsNear supports mock live fetchImpl + fallback metadata', async () => {
  await assert.rejects(E.fetchAllowed('https://evil.example/'), /Blocked/);
  const fetchImpl = async (url) => {
    if (url.includes('pegelonline')) {
      return {
        ok: true,
        json: async () => [
          {
            uuid: 'u1',
            shortname: 'BERLIN-LIVE',
            latitude: 52.52,
            longitude: 13.405,
            timeseries: [{ shortname: 'W', currentMeasurement: { value: 199, timestamp: '2026-11-28T10:00:00Z' } }],
          },
        ],
      };
    }
    return { ok: false, status: 503 };
  };
  const liveRivers = await E.sensorsNear(52.52, 13.405, { domain: 'river', radiusKm: 20, live: true, fetchImpl });
  assert.equal(liveRivers.length, 1);
  assert.equal(liveRivers.isLive, true);
  assert.equal(liveRivers.fallback, false);
  assert.equal(liveRivers[0].id, 'pegelonline-wsv:berlin-live');
  assert.equal(liveRivers[0].readings.levelCm, 199);

  const failFetch = async () => ({ ok: false, status: 503 });
  const fb = await E.sensorsNear(52.52, 13.405, { domain: 'air', radiusKm: 50, live: true, fetchImpl: failFetch });
  assert.ok(fb.length >= 2);
  assert.equal(fb.isLive, false);
  assert.equal(fb.fallback, true);
  assert.ok(fb.errors.length >= 1);
});

test('createEnvSensors SQLite store, buildDb on disk, and buildManifest', async () => {
  const store = E.createEnvSensors({ dbPath: ':memory:' });
  try {
    const koeln = store.getSensor('pegelonline-wsv:koeln');
    assert.ok(koeln);
    assert.equal(koeln.domain, 'river');
    const near = await store.sensorsNear(52.52, 13.405, { radiusKm: 30, limit: 10 });
    assert.ok(near.length >= 3);
    assert.ok(near[0].distanceKm <= near[1].distanceKm);
  } finally {
    store.close();
  }
  const db = buildDb();
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM sensors').get().c, E.seedSensors().length);
  db.close();
  assert.ok(existsSync(DEFAULT_DB_PATH));
  const manifest = buildManifest();
  assert.equal(manifest.sensorCount, E.seedSensors().length);
  assert.ok(manifest.files['data/sensors.sqlite']?.bytes > 0);
  assert.ok(existsSync(new URL('../data/.manifest.json', import.meta.url)));
});

test('RateLimiter groups IPv6 by /64', () => {
  assert.equal(RateLimiter.key('2001:db8:1:2:aaaa::1'), RateLimiter.key('2001:db8:1:2:bbbb:0:0:9'));
  assert.notEqual(RateLimiter.key('2001:db8:1:3::1'), RateLimiter.key('2001:db8:1:2::1'));
  assert.equal(RateLimiter.key('::ffff:1.2.3.4'), '1.2.3.4');
});

test('HTTP server: OpenAPI 3.1.0, domain near endpoints, ETag 304, 404, 429', async () => {
  const app = createApp({ limiter: new RateLimiter({ limit: 1000 }) });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    const spec = await (await fetch(`${base}/openapi.json`)).json();
    assert.equal(spec.openapi, '3.1.0');
    for (const p of ['/health', '/openapi.json', '/v1/sources', '/v1/sensors', '/v1/sensors/near', '/v1/air/near', '/v1/rivers/near', '/v1/radiation/near', '/v1/sensors/{id}']) {
      assert.ok(spec.paths[p], `missing path ${p}`);
    }

    const r1 = await fetch(`${base}/v1/air/near?lat=52.52&lng=13.405&radiusKm=50`);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('access-control-allow-origin'), '*');
    const etag = r1.headers.get('etag');
    assert.ok(etag);
    const body1 = await r1.json();
    assert.equal(body1.isLive, false);
    assert.equal(body1.fallback, false);
    assert.ok(Array.isArray(body1.errors));
    assert.ok(body1.count >= 2 && body1.sensors.every((s) => s.domain === 'air'));

    const r304 = await fetch(`${base}/v1/air/near?lat=52.52&lng=13.405&radiusKm=50`, { headers: { 'if-none-match': etag } });
    assert.equal(r304.status, 304);

    const riv = await (await fetch(`${base}/v1/rivers/near?lat=50.937&lng=6.963&radiusKm=50`)).json();
    assert.ok(riv.count >= 1 && riv.sensors.every((s) => s.domain === 'river'));

    const rad = await (await fetch(`${base}/v1/radiation/near?lat=52.52&lng=13.405&radiusKm=50`)).json();
    assert.ok(rad.count >= 1 && rad.sensors.every((s) => s.domain === 'radiation'));

    assert.equal((await fetch(`${base}/v1/sensors/near`)).status, 400);
    assert.equal((await fetch(`${base}/v1/sensors/${encodeURIComponent('pegelonline-wsv:koeln')}`)).status, 200);
    assert.equal((await fetch(`${base}/v1/sensors/does-not-exist`)).status, 404);
    assert.equal((await fetch(`${base}/health`, { method: 'POST' })).status, 405);
  } finally {
    app.close();
  }

  const app2 = createApp({ limiter: new RateLimiter({ limit: 1 }) });
  await new Promise((r) => app2.listen(0, '127.0.0.1', r));
  try {
    const u = `http://127.0.0.1:${app2.address().port}/health`;
    assert.equal((await fetch(u)).status, 200);
    assert.equal((await fetch(u)).status, 429);
  } finally {
    app2.close();
  }
});

test('CLI commands (both space-separated and comma-separated coordinates)', () => {
  const nearSpace = spawnSync(process.execPath, [cli, 'near', '52.52', '13.405', '--domain', 'air', '--json'], { encoding: 'utf8' });
  assert.equal(nearSpace.status, 0);
  const listSpace = JSON.parse(nearSpace.stdout);
  assert.ok(listSpace.length >= 2 && listSpace.every((s) => s.domain === 'air'));

  const nearComma = spawnSync(process.execPath, [cli, 'near', '50.94,6.96', '--domain', 'river', '--json'], { encoding: 'utf8' });
  assert.equal(nearComma.status, 0);
  const listComma = JSON.parse(nearComma.stdout);
  assert.ok(listComma.length >= 1 && listComma.every((s) => s.domain === 'river'));

  const aqi = spawnSync(process.execPath, [cli, 'aqi', '--pm25', '12.5', '--pm10', '30'], { encoding: 'utf8' });
  assert.equal(aqi.status, 0);
  assert.ok(JSON.parse(aqi.stdout).aqi > 50);

  assert.equal(spawnSync(process.execPath, [cli, 'unknown-cmd'], { encoding: 'utf8' }).status, 2);
});

test('MCP stdio JSON-RPC 2.0 (2024-11-05) all 5 required tools', async () => {
  const child = spawn(process.execPath, [cli, '--mcp'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = [];
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1.0' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'find_env_sensors_near', arguments: { lat: 52.52, lng: 13.405, radiusKm: 30 } } });
  send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'query_air_quality', arguments: { lat: 52.52, lng: 13.405, radiusKm: 30 } } });
  send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'query_river_levels', arguments: { lat: 50.937, lng: 6.963, radiusKm: 30 } } });
  send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'query_ambient_radiation', arguments: { lat: 52.52, lng: 13.405, radiusKm: 30 } } });
  send({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'list_env_sources', arguments: {} } });
  send({ jsonrpc: '2.0', id: 8, method: 'unknown/method' });

  const deadline = Date.now() + 8000;
  while (lines.length < 8 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  child.kill();

  const by = Object.fromEntries(lines.map((l) => [l.id, l]));
  assert.equal(by[1].result.protocolVersion, '2024-11-05');
  const toolNames = by[2].result.tools.map((t) => t.name);
  for (const reqTool of ['find_env_sensors_near', 'query_air_quality', 'query_river_levels', 'query_ambient_radiation', 'list_env_sources']) {
    assert.ok(toolNames.includes(reqTool), `missing tool ${reqTool}`);
  }
  const nearPayload = JSON.parse(by[3].result.content[0].text);
  assert.ok(nearPayload.count >= 3);
  assert.equal(nearPayload.isLive, false);
  assert.equal(nearPayload.fallback, false);
  assert.ok(Array.isArray(nearPayload.errors));
  assert.ok(JSON.parse(by[4].result.content[0].text).sensors.every((s) => s.domain === 'air'));
  assert.ok(JSON.parse(by[5].result.content[0].text).sensors.every((s) => s.domain === 'river'));
  assert.ok(JSON.parse(by[6].result.content[0].text).sensors.every((s) => s.domain === 'radiation'));
  assert.equal(JSON.parse(by[7].result.content[0].text).sources.length, 4);
  assert.equal(by[8].error.code, -32601);
});
