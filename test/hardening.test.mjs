import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import * as E from '../src/index.mjs';
import { createApp, RateLimiter } from '../src/server.mjs';
import { handleMessage } from '../src/mcp.mjs';

async function withApp(opts, fn) {
  const app = createApp({ limiter: new RateLimiter({ limit: 1000 }), ...opts });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  try {
    return await fn(app.address().port);
  } finally {
    app.close();
  }
}

/** Raw request, because fetch() normalizes targets and refuses a custom Host. */
function raw(port, target, host = 'localhost') {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1');
    let d = '';
    s.on('data', (c) => (d += c));
    s.on('error', reject);
    s.on('close', () => resolve({ status: Number(d.split(' ')[1]), text: d }));
    s.write(`GET ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
  });
}

test('server answers malformed targets with 400 and does not reflect the Host header', () =>
  withApp({}, async (port) => {
    assert.equal((await raw(port, '/v1/sensors/%E0%A4%A')).status, 400);
    assert.equal((await raw(port, 'http://other.example/health')).status, 400);
    assert.equal((await raw(port, '//')).status, 404);
    assert.equal((await raw(port, '/health/')).status, 200);
    const spec = await raw(port, '/openapi.json', 'other.example');
    assert.equal(spec.status, 200);
    assert.ok(!spec.text.includes('other.example'));
    const missing = await raw(port, '/nope');
    assert.match(missing.text, /cache-control: no-store/i);
  }));

test('live lookups are limited per client and in parallel', async () => {
  const open = [];
  const fetchImpl = () => new Promise((r) => open.push(() => r({ ok: false, status: 503 })));
  const url = (port) => `http://127.0.0.1:${port}/v1/air/near?lat=52.52&lng=13.405&live=true`;
  await withApp({ fetchImpl, maxLive: 1 }, async (port) => {
    const first = fetch(url(port));
    while (!open.length) await new Promise((r) => setTimeout(r, 5));
    assert.equal((await fetch(url(port))).status, 503);
    open.shift()();
    assert.equal((await first).status, 200);
    const again = fetch(url(port));
    while (!open.length) await new Promise((r) => setTimeout(r, 5));
    open.shift()();
    assert.equal((await again).status, 200);
  });
  await withApp({ fetchImpl: async () => ({ ok: false, status: 503 }), liveLimiter: new RateLimiter({ limit: 1 }) }, async (port) => {
    assert.equal((await fetch(url(port))).status, 200);
    assert.equal((await fetch(url(port))).status, 429);
    assert.equal((await fetch(url(port).replace('&live=true', ''))).status, 200);
  });
});

test('RateLimiter memory is bounded and keeps counting', () => {
  let t = 0;
  const l = new RateLimiter({ limit: 2, windowMs: 1000, maxKeys: 100, now: () => t });
  for (let i = 0; i < 5000; i++) l.check(`10.0.${i >> 8}.${i & 255}`);
  assert.ok(l.hits.size <= 100);
  assert.equal(l.check('1.1.1.1').allowed, true);
  assert.equal(l.check('1.1.1.1').allowed, true);
  assert.equal(l.check('1.1.1.1').allowed, false);
  t = 1000;
  assert.equal(l.check('1.1.1.1').allowed, true);
  assert.equal(l.check(undefined).allowed, true);
});

test('MCP rejects non-object messages and ignores undocumented arguments', async () => {
  for (const m of [null, 5, 'x', []]) assert.equal((await handleMessage(m)).error.code, -32600);
  const call = (args) => handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_env_sensors_near', arguments: args } });
  assert.equal((await call(null)).result.isError, true);
  const r = await call({ lat: 0, lng: 0, radiusKm: 1, pool: [{ id: 'fake', domain: 'air', lat: 0, lng: 0 }] });
  assert.equal(JSON.parse(r.result.content[0].text).count, 0);
});

test('parsers strip control characters and drop invalid ids and timestamps', () => {
  const [p] = E.parsePegelonline([{
    uuid: 'u', shortname: 'X', longname: 'A\u001b[31mB\u202eC' + 'z'.repeat(500), latitude: 50, longitude: 7,
    timeseries: [{ shortname: 'W', currentMeasurement: { value: 1, timestamp: '<img src=x>' } }],
  }]);
  assert.ok(!/[\u0000-\u001f\u202e]/.test(p.name));
  assert.ok(p.name.length <= 200);
  assert.equal(p.measuredAt, null);
  const usgs = (code) => E.parseUsgsWater({ value: { timeSeries: [{
    sourceInfo: { siteName: 'S', siteCode: [{ value: code }], geoLocation: { geogLocation: { latitude: 1, longitude: 1 } } },
    variable: { variableCode: [{ value: '00065' }] },
    values: [{ value: [{ value: '1', dateTime: '2026-11-28T10:00:00.000-05:00' }] }],
  }] } });
  assert.equal(usgs('../../x').length, 0);
  assert.equal(usgs('01646500')[0].measuredAt, '2026-11-28T10:00:00.000-05:00');
});

test('allowlist accepts the default HTTPS port only', () => {
  assert.equal(E.isAllowedUrl('https://data.sensor.community:8443/x'), false);
  assert.equal(E.isAllowedUrl('https://data.sensor.community:443/x'), true);
});

test('parsers drop coordinates outside the globe', () => {
  const at = (lat, lng) => [
    E.parsePegelonline([{ uuid: 'u', shortname: 'X', latitude: lat, longitude: lng, timeseries: [{ shortname: 'W', currentMeasurement: { value: 1 } }] }]),
    E.parseSensorCommunity([{ location: { latitude: lat, longitude: lng }, sensor: { id: 1 }, sensordatavalues: [{ value_type: 'P2', value: '5' }] }]),
    E.parseUsgsWater({ value: { timeSeries: [{
      sourceInfo: { siteName: 'S', siteCode: [{ value: '1' }], geoLocation: { geogLocation: { latitude: lat, longitude: lng } } },
      variable: { variableCode: [{ value: '00065' }] }, values: [{ value: [{ value: '1' }] }],
    }] } }),
    E.parseBfsOdl({ features: [{ geometry: { coordinates: [lng, lat] }, properties: { id: 'a', value: 0.1 } }] }),
  ].map((l) => l.length);
  assert.deepEqual(at(50, 7), [1, 1, 1, 1]);
  assert.deepEqual(at(500, 7), [0, 0, 0, 0]);
  assert.deepEqual(at(50, -181), [0, 0, 0, 0]);
});

test('empty coordinates are missing, not zero', () =>
  withApp({}, async (port) => {
    for (const q of ['lat=&lng=', 'lat=50&lng=', 'lat=%20&lng=7']) assert.equal((await raw(port, `/v1/air/near?${q}`)).status, 400, q);
    assert.equal((await raw(port, '/v1/air/near?lat=0&lng=0')).status, 200);
  }));

test('parsers drop missing coordinates and readings instead of coercing null or empty strings to zero', () => {
  assert.deepEqual(
    E.parsePegelonline([
      { uuid: 'u1', shortname: 'NULLCOORD', latitude: null, longitude: null, timeseries: [{ shortname: 'W', currentMeasurement: { value: 120 } }] },
      { uuid: 'u2', shortname: 'EMPTYVAL', latitude: 50.9, longitude: 6.9, timeseries: [{ shortname: 'W', currentMeasurement: { value: '' } }, { shortname: 'Q', currentMeasurement: { value: null } }] },
    ]),
    [],
  );
  const [pegelWithNullKm] = E.parsePegelonline([
    { uuid: 'u3', shortname: 'VALID', latitude: 50.9, longitude: 6.9, km: null, timeseries: [{ shortname: 'W', currentMeasurement: { value: 210 } }] },
  ]);
  assert.equal(pegelWithNullKm.riverKm, null);

  assert.deepEqual(
    E.parseSensorCommunity([
      { location: { latitude: '52.5', longitude: '13.4' }, sensor: { id: 1 }, sensordatavalues: [{ value_type: 'P2', value: '' }, { value_type: 'P1', value: null }] },
      { location: { latitude: '52.5', longitude: null }, sensor: { id: 2 }, sensordatavalues: [{ value_type: 'P2', value: '5' }] },
    ]),
    [],
  );

  assert.deepEqual(
    E.parseUsgsWater({
      value: {
        timeSeries: [
          {
            sourceInfo: { siteName: 'Empty', siteCode: [{ value: '01' }], geoLocation: { geogLocation: { latitude: 38.9, longitude: -77.0 } } },
            variable: { variableCode: [{ value: '00065' }] },
            values: [{ value: [{ value: '' }] }],
          },
          {
            sourceInfo: { siteName: 'NullCoord', siteCode: [{ value: '02' }], geoLocation: { geogLocation: { latitude: null, longitude: null } } },
            variable: { variableCode: [{ value: '00065' }] },
            values: [{ value: [{ value: '5.0' }] }],
          },
        ],
      },
    }),
    [],
  );

  assert.deepEqual(
    E.parseBfsOdl({
      features: [{ geometry: { coordinates: [null, null] }, properties: { id: 'a', value: 0.1 } }],
    }),
    [],
  );
});
