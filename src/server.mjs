import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { SOURCES, DOMAINS, seedSensors, querySensors, getSensor, sensorsNear } from './index.mjs';

/** Rate limiter keyed by IPv4 address or IPv6 /64 prefix. */
export class RateLimiter {
  constructor({ limit = 120, windowMs = 60_000, maxKeys = 10_000, now = () => Date.now() } = {}) {
    this.maxKeys = maxKeys;
    this.nextSweep = 0;
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.hits = new Map();
  }
  static key(ip) {
    ip = String(ip ?? '').replace(/^::ffff:/i, '');
    if (!isIPv6(ip)) return ip;
    const [head, tail] = ip.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const groups = ip.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
    return groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
  }
  /** Drops expired entries at most once per second, then the oldest one if still full. */
  makeRoom(t) {
    if (t >= this.nextSweep) {
      this.nextSweep = t + 1000;
      for (const [k, v] of this.hits) if (t >= v.reset) this.hits.delete(k);
    }
    if (this.hits.size >= this.maxKeys) this.hits.delete(this.hits.keys().next().value);
  }
  check(ip) {
    const k = RateLimiter.key(ip);
    const t = this.now();
    let e = this.hits.get(k);
    if (!e || t >= e.reset) {
      e = { count: 0, reset: t + this.windowMs };
      this.hits.delete(k);
      if (this.hits.size >= this.maxKeys) this.makeRoom(t);
      this.hits.set(k, e);
    }
    e.count++;
    return { allowed: e.count <= this.limit, remaining: Math.max(0, this.limit - e.count), retryAfterSec: Math.ceil((e.reset - t) / 1000) };
  }
}

export function openApiSpec(serverUrl = 'http://localhost:8787') {
  const q = (name, schema, description, required = false) => ({ name, in: 'query', required, schema, description });
  const ok = (ref) => ({ 200: { description: 'OK', content: { 'application/json': { schema: ref } } } });
  const nearParams = [
    q('lat', { type: 'number', minimum: -90, maximum: 90 }, 'Latitude in decimal degrees', true),
    q('lng', { type: 'number', minimum: -180, maximum: 180 }, 'Longitude in decimal degrees', true),
    q('radiusKm', { type: 'number', minimum: 0 }, 'Search radius in kilometers (default 100)'),
    q('limit', { type: 'integer', minimum: 1, maximum: 500 }, 'Max stations returned (default 25)'),
    q('live', { type: 'boolean' }, 'Fetch live upstream telemetry instead of bundled seed'),
  ];
  return {
    openapi: '3.1.0',
    info: {
      title: 'open-env-sensors',
      version: '1.0.0',
      description: 'Unified environmental telemetry API for Air Quality (PM2.5, PM10, NO2, O3, US EPA AQI), River Water Levels (cm, m3/s), and Ambient Gamma Radiation (uSv/h).',
      license: { name: 'MIT', identifier: 'MIT' },
    },
    servers: [{ url: serverUrl }],
    paths: {
      '/health': { get: { operationId: 'health', responses: ok({ type: 'object' }) } },
      '/openapi.json': { get: { operationId: 'openapi', responses: ok({ type: 'object' }) } },
      '/v1/sources': { get: { operationId: 'listSources', responses: ok({ type: 'object' }) } },
      '/v1/sensors': {
        get: {
          operationId: 'listSensors',
          parameters: [
            q('domain', { enum: DOMAINS }, 'Sensor domain (air, river, radiation)'),
            q('source', { type: 'string' }, 'Upstream source ID'),
            q('country', { type: 'string' }, 'ISO-3166-1 alpha-2 country code'),
            q('limit', { type: 'integer', minimum: 1, maximum: 500 }, 'Max stations'),
          ],
          responses: ok({ $ref: '#/components/schemas/SensorList' }),
        },
      },
      '/v1/sensors/near': {
        get: {
          operationId: 'sensorsNear',
          parameters: [...nearParams, q('domain', { enum: DOMAINS }, 'Optional domain filter')],
          responses: ok({ $ref: '#/components/schemas/SensorList' }),
        },
      },
      '/v1/air/near': {
        get: {
          operationId: 'airNear',
          parameters: nearParams,
          responses: ok({ $ref: '#/components/schemas/SensorList' }),
        },
      },
      '/v1/rivers/near': {
        get: {
          operationId: 'riversNear',
          parameters: nearParams,
          responses: ok({ $ref: '#/components/schemas/SensorList' }),
        },
      },
      '/v1/radiation/near': {
        get: {
          operationId: 'radiationNear',
          parameters: nearParams,
          responses: ok({ $ref: '#/components/schemas/SensorList' }),
        },
      },
      '/v1/sensors/{id}': {
        get: {
          operationId: 'getSensor',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { ...ok({ $ref: '#/components/schemas/EnvSensor' }), 404: { description: 'Not found' } },
        },
      },
    },
    components: {
      schemas: {
        EnvSensor: {
          type: 'object',
          required: ['id', 'domain', 'name', 'lat', 'lng', 'source', 'license', 'readings'],
          properties: {
            id: { type: 'string' },
            domain: { enum: DOMAINS },
            name: { type: 'string' },
            lat: { type: 'number' },
            lng: { type: 'number' },
            country: { type: ['string', 'null'] },
            source: { type: 'string' },
            license: { type: 'string' },
            officialUrl: { type: 'string', format: 'uri' },
            measuredAt: { type: ['string', 'null'] },
            readings: { type: 'object' },
            aqi: { type: ['integer', 'null'] },
            aqiCategory: { type: ['string', 'null'] },
            distanceKm: { type: 'number' },
          },
        },
        SensorList: {
          type: 'object',
          properties: {
            count: { type: 'integer' },
            sensors: { type: 'array', items: { $ref: '#/components/schemas/EnvSensor' } },
          },
        },
      },
    },
  };
}

/**
 * `liveLimiter` and `maxLive` bound live lookups, because each one calls the upstream
 * services from this server's address. `publicUrl` is the server URL in /openapi.json.
 */
export function createApp({
  sensors = seedSensors(),
  limiter = new RateLimiter(),
  liveLimiter = new RateLimiter({ limit: 20 }),
  maxLive = 8,
  publicUrl = '/',
  fetchImpl,
} = {}) {
  let liveActive = 0;
  const app = createServer({ maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 15_000 }, async (req, res) => {
    const send = (status, body, extra = {}) => {
      const text = JSON.stringify(body);
      const etag = '"' + createHash('sha256').update(text).digest('hex').slice(0, 32) + '"';
      const h = {
        'content-type': 'application/json; charset=utf-8',
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
        'cache-control': status === 200 ? 'public, max-age=30' : 'no-store',
        etag,
        ...extra,
      };
      if (status === 200 && req.headers['if-none-match'] === etag) {
        res.writeHead(304, h);
        return res.end();
      }
      res.writeHead(status, h);
      res.end(req.method === 'HEAD' ? undefined : text);
    };

    try {
      const rl = limiter.check(req.socket.remoteAddress);
      if (!rl.allowed) return send(429, { error: 'rate_limited' }, { 'retry-after': String(rl.retryAfterSec) });
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, HEAD, OPTIONS',
          'access-control-allow-headers': 'if-none-match, content-type',
        });
        return res.end();
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return send(405, { error: 'method_not_allowed' }, { allow: 'GET, HEAD, OPTIONS' });
      }
      if (!req.url.startsWith('/')) return send(400, { error: 'bad_request' });
      const url = new URL('http://localhost' + req.url);
      let end = url.pathname.length;
      while (end > 1 && url.pathname[end - 1] === '/') end--;
      const p = url.pathname.slice(0, end);
      const sp = Object.fromEntries(url.searchParams);

      if (p === '/health') return send(200, { status: 'ok', sensors: sensors.length });
      if (p === '/openapi.json') return send(200, openApiSpec(publicUrl));
      if (p === '/v1/sources') return send(200, SOURCES);
      if (p === '/v1/sensors') {
        const list = querySensors(sensors, sp);
        return send(200, {
          count: list.length,
          isLive: Boolean(list.isLive),
          fallback: Boolean(list.fallback),
          errors: list.errors ?? [],
          sensors: list,
        });
      }

      const nearRoutes = {
        '/v1/sensors/near': sp.domain,
        '/v1/air/near': 'air',
        '/v1/rivers/near': 'river',
        '/v1/radiation/near': 'radiation',
      };
      if (p in nearRoutes) {
        if (sp.lat === undefined || sp.lng === undefined) {
          return send(400, { error: 'missing_coordinates', message: 'Query parameters lat and lng are required' });
        }
        const live = sp.live === 'true' || sp.live === '1';
        if (live) {
          const lrl = liveLimiter.check(req.socket.remoteAddress);
          if (!lrl.allowed) return send(429, { error: 'live_rate_limited' }, { 'retry-after': String(lrl.retryAfterSec) });
          if (liveActive >= maxLive) return send(503, { error: 'live_busy' }, { 'retry-after': '5' });
          liveActive++;
        }
        let list;
        try {
          list = await sensorsNear(Number(sp.lat), Number(sp.lng), {
            domain: nearRoutes[p],
            source: sp.source,
            radiusKm: sp.radiusKm !== undefined ? Number(sp.radiusKm) : 100,
            limit: sp.limit !== undefined ? Number(sp.limit) : 25,
            live,
            fetchImpl,
            pool: live ? undefined : sensors,
          });
        } catch (err) {
          if (!(err instanceof RangeError)) throw err;
          return send(400, { error: 'invalid_coordinates', message: err.message });
        } finally {
          if (live) liveActive--;
        }
        return send(200, {
          count: list.length,
          isLive: Boolean(list.isLive),
          fallback: Boolean(list.fallback),
          errors: list.errors ?? [],
          sensors: list,
        });
      }

      const m = p.match(/^\/v1\/sensors\/(.+)$/);
      if (m) {
        let id;
        try {
          id = decodeURIComponent(m[1]);
        } catch {
          return send(400, { error: 'bad_request' });
        }
        const item = getSensor(id, sensors);
        return item ? send(200, item) : send(404, { error: 'not_found' });
      }
      return send(404, { error: 'not_found' });
    } catch {
      return send(500, { error: 'internal_error' });
    }
  });
  app.maxConnections = 1000;
  return app;
}

export function serve({ port = 8787, host = '127.0.0.1', ...opts } = {}) {
  const app = createApp(opts);
  return new Promise((resolve, reject) => {
    app.once('error', reject);
    app.listen(port, host, () => resolve(app));
  });
}
