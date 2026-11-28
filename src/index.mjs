import dns from 'node:dns';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync, inflateSync } from 'node:zlib';
import { AQI_CATEGORIES, BREAKPOINTS, aqiCategory, subIndex, computeAqi } from './aqi.mjs';

export { AQI_CATEGORIES, BREAKPOINTS, aqiCategory, subIndex, computeAqi };

try {
  dns.setDefaultResultOrder?.('ipv4first');
  net.setDefaultAutoSelectFamily?.(false);
  const srvs = dns.getServers?.() ?? [];
  const v4 = srvs.filter((s) => !s.includes(':'));
  if (v4.length && v4.length < srvs.length) {
    dns.setServers([...v4, ...srvs.filter((s) => s.includes(':'))]);
  }
} catch {}

const SOURCES_RAW = JSON.parse(readFileSync(new URL('../data/SOURCES.json', import.meta.url), 'utf8'));
const SEED_RAW = JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8'));

export const SOURCES = SOURCES_RAW;
export const DOMAINS = ['air', 'river', 'radiation'];
export const ALLOWED_HOSTS = SOURCES_RAW.allowedHosts;
export const DEFAULT_LIVE_SOURCES = ['sensor-community', 'pegelonline-wsv', 'usgs-water', 'bfs-odl'];

/** Compute geographic bounding box (west, south, east, north) clamped to <= 4 deg span. */
export function computeBbox(lat = 38.9, lng = -77.04, radiusKm = 50, maxHalfSpanDeg = 1.8) {
  const la = Number.isFinite(Number(lat)) ? Number(lat) : 38.9;
  const ln = Number.isFinite(Number(lng)) ? Number(lng) : -77.04;
  const rKm = Math.max(5, Number(radiusKm) || 50);
  const cap = Math.min(2, Math.max(0.1, Number(maxHalfSpanDeg) || 1.8));
  const dLat = Math.min(cap, Math.max(0.05, rKm / 111.32));
  const cosLat = Math.max(0.2, Math.cos((la * Math.PI) / 180));
  const dLng = Math.min(cap, Math.max(0.05, rKm / (111.32 * cosLat)));
  const west = Number(Math.max(-180, ln - dLng).toFixed(4));
  const south = Number(Math.max(-90, la - dLat).toFixed(4));
  const east = Number(Math.min(180, ln + dLng).toFixed(4));
  const north = Number(Math.min(90, la + dLat).toFixed(4));
  return { west, south, east, north };
}

/** Build spatially bounded live upstream URL for a source around (lat, lng, radiusKm). */
export function buildLiveUrl(source, { lat = 50.94, lng = 6.96, radiusKm = 50 } = {}) {
  const la = Number.isFinite(Number(lat)) ? Number(lat) : 50.94;
  const ln = Number.isFinite(Number(lng)) ? Number(lng) : 6.96;
  const rad = Number.isFinite(Number(radiusKm)) && Number(radiusKm) > 0 ? Number(radiusKm) : 50;
  switch (source) {
    case 'sensor-community': {
      const r = Math.min(Math.max(rad, 5), 50);
      return `https://data.sensor.community/airrohr/v1/filter/area=${la},${ln},${r}`;
    }
    case 'pegelonline-wsv': {
      const r = Math.min(Math.max(rad, 10), 100);
      return `https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?latitude=${la}&longitude=${ln}&radius=${r}&includeTimeseries=true&includeCurrentMeasurement=true`;
    }
    case 'usgs-water': {
      const { west, south, east, north } = computeBbox(la, ln, Math.min(rad, 20), 0.18);
      return `https://waterservices.usgs.gov/nwis/iv/?format=json&bBox=${west},${south},${east},${north}&parameterCd=00065,00060&siteStatus=active`;
    }
    case 'bfs-odl': {
      const { west, south, east, north } = computeBbox(la, ln, rad, 1.2);
      return `https://www.imis.bfs.de/ogc/opendata/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=opendata:odlinfo_odl_1h_latest&outputFormat=application/json&maxFeatures=50&BBOX=${west},${south},${east},${north}`;
    }
    default:
      return null;
  }
}

export const LIVE_URLS = {
  'sensor-community': buildLiveUrl('sensor-community', { lat: 50.94, lng: 6.96, radiusKm: 15 }),
  'pegelonline-wsv': buildLiveUrl('pegelonline-wsv', { lat: 50.94, lng: 6.96, radiusKm: 50 }),
  'usgs-water': buildLiveUrl('usgs-water', { lat: 38.9, lng: -77.04, radiusKm: 50 }),
  'bfs-odl': buildLiveUrl('bfs-odl', { lat: 50.94, lng: 6.96, radiusKm: 50 }),
};

export function seedSensors() {
  return SEED_RAW.sensors.map((s) => ({ ...s, readings: { ...s.readings } }));
}

export function isAllowedUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    return ALLOWED_HOSTS.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

const httpsAgent = new https.Agent({ keepAlive: true, family: 4, maxSockets: 32 });
const dnsCache = new Map([
  ['data.sensor.community', ['85.214.116.164', '85.214.134.218']],
  ['www.pegelonline.wsv.de', ['141.17.30.73']],
  ['www.imis.bfs.de', ['193.174.230.104', '193.174.231.104', '194.94.69.104']],
  ['waterservices.usgs.gov', ['137.227.235.121']],
]);

function resolveIps(hostname) {
  if (dnsCache.has(hostname)) return Promise.resolve(dnsCache.get(hostname));
  return new Promise((resolve) => {
    let done = false;
    const finish = (ips) => {
      if (done) return;
      done = true;
      if (ips.length) dnsCache.set(hostname, ips);
      resolve(ips.length ? ips : [hostname]);
    };
    const timer = setTimeout(() => finish([]), 2000);
    dns.resolve4(hostname, (err, ips) => {
      clearTimeout(timer);
      if (!err && Array.isArray(ips) && ips.length) return finish(ips);
      dns.lookup(hostname, { all: true, family: 4 }, (err2, addrs) => {
        if (!err2 && Array.isArray(addrs) && addrs.length) return finish(addrs.map((a) => a.address));
        finish([]);
      });
    });
  });
}

async function httpsGetJsonOnce(urlStr, timeoutMs = 15_000) {
  const u = new URL(urlStr);
  const ips = await resolveIps(u.hostname);
  return new Promise((resolve, reject) => {
    const reqs = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      for (const r of reqs) r.destroy();
      reject(new Error(`Upstream timeout after ${timeoutMs}ms for ${urlStr}`));
    }, timeoutMs);

    let pending = ips.length;
    let lastErr = new Error(`Upstream request failed for ${urlStr}`);

    for (const ip of ips) {
      const req = https.get(
        {
          host: ip,
          port: u.port || 443,
          servername: u.hostname,
          path: u.pathname + u.search,
          agent: httpsAgent,
          family: 4,
          headers: {
            Host: u.hostname,
            Accept: 'application/json',
            'Accept-Encoding': 'gzip, deflate',
            'User-Agent': 'open-env-sensors/1.0 (+https://github.com/shadojus/open-env-sensors)',
          },
        },
        (res) => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            res.resume();
            lastErr = new Error(`Upstream HTTP ${res.statusCode} for ${urlStr}`);
            if (--pending === 0 && !settled) {
              settled = true;
              clearTimeout(timer);
              reject(lastErr);
            }
            return;
          }
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            if (settled) return;
            try {
              let buf = Buffer.concat(chunks);
              const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
              if (enc === 'gzip') buf = gunzipSync(buf);
              else if (enc === 'deflate') buf = inflateSync(buf);
              const parsed = JSON.parse(buf.toString('utf8'));
              settled = true;
              clearTimeout(timer);
              dnsCache.set(u.hostname, [ip]);
              for (const r of reqs) if (r !== req) r.destroy();
              resolve(parsed);
            } catch (e) {
              lastErr = e;
              if (--pending === 0 && !settled) {
                settled = true;
                clearTimeout(timer);
                reject(lastErr);
              }
            }
          });
        },
      );
      reqs.push(req);
      req.on('error', (e) => {
        lastErr = e;
        if (--pending === 0 && !settled) {
          settled = true;
          clearTimeout(timer);
          reject(lastErr);
        }
      });
    }
  });
}

async function httpsGetJson(urlStr, timeoutMs = 15_000) {
  try {
    return await httpsGetJsonOnce(urlStr, timeoutMs);
  } catch (err) {
    if (/HTTP 4\d\d/.test(err.message)) throw err;
    return await httpsGetJsonOnce(urlStr, timeoutMs);
  }
}

export async function fetchAllowed(url, { fetchImpl = globalThis.fetch, timeoutMs = 15_000 } = {}) {
  if (!isAllowedUrl(url)) throw new Error(`Blocked URL outside HTTPS allowlist: ${url}`);
  if (!fetchImpl || fetchImpl === globalThis.fetch) {
    return httpsGetJson(url, timeoutMs);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: ctrl.signal,
      headers: { accept: 'application/json', 'user-agent': 'open-env-sensors/1.0 (+https://github.com/shadojus/open-env-sensors)' },
    });
    if (!res.ok) throw new Error(`Upstream HTTP ${res.status} for ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371.0088;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

const slugify = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'unknown';

const round = (v, d = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

/** Normalize WSV Pegelonline stations.json payload (`includeTimeseries=true&includeCurrentMeasurement=true`). */
export function parsePegelonline(payload) {
  if (!Array.isArray(payload)) return [];
  const byId = new Map();
  for (const st of payload) {
    const lat = Number(st?.latitude);
    const lng = Number(st?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
    let levelCm = null;
    let dischargeM3s = null;
    let measuredAt = null;
    if (Array.isArray(st.timeseries)) {
      for (const ts of st.timeseries) {
        const sn = String(ts?.shortname ?? '').toUpperCase();
        const val = Number(ts?.currentMeasurement?.value);
        const t = ts?.currentMeasurement?.timestamp ?? null;
        if (sn === 'W' && Number.isFinite(val)) { levelCm = round(val, 1); if (t) measuredAt = t; }
        if (sn === 'Q' && Number.isFinite(val)) { dischargeM3s = round(val, 2); if (!measuredAt && t) measuredAt = t; }
      }
    }
    if (levelCm === null && dischargeM3s === null) continue;
    const name = st.longname || st.shortname || st.number || st.uuid;
    const slug = slugify(st.shortname || st.longname || st.number || st.uuid);
    const id = `pegelonline-wsv:${slug}`;
    byId.set(id, {
      id,
      upstreamId: st.uuid || st.number || slug,
      domain: 'river',
      name: String(name),
      water: st.water?.longname || st.water?.shortname || null,
      lat,
      lng,
      country: 'DE',
      source: 'pegelonline-wsv',
      license: 'DL-DE->Zero-2.0',
      officialUrl: 'https://www.pegelonline.wsv.de/',
      riverKm: Number.isFinite(Number(st.km)) ? Number(st.km) : null,
      measuredAt,
      readings: { levelCm, dischargeM3s },
    });
  }
  return [...byId.values()];
}

/** Normalize Sensor.Community JSON array (`P1` = PM10, `P2` = PM2.5). Skips indoor sensors. */
export function parseSensorCommunity(payload) {
  if (!Array.isArray(payload)) return [];
  const byId = new Map();
  for (const row of payload) {
    const loc = row?.location;
    if (!loc || loc.indoor === 1 || loc.indoor === '1' || loc.indoor === true) continue;
    const lat = Number(loc.latitude);
    const lng = Number(loc.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;
    let pm10 = null;
    let pm25 = null;
    if (Array.isArray(row.sensordatavalues)) {
      for (const v of row.sensordatavalues) {
        const num = Number(v?.value);
        if (!Number.isFinite(num) || num < 0 || num > 2000) continue;
        if (v.value_type === 'P1') pm10 = round(num, 1);
        if (v.value_type === 'P2') pm25 = round(num, 1);
      }
    }
    if (pm25 === null && pm10 === null) continue;
    const sid = String(row?.sensor?.id ?? loc.id ?? row?.id);
    const id = `sensor-community:${sid}`;
    const prev = byId.get(id);
    const readings = {
      pm25: pm25 ?? prev?.readings?.pm25 ?? null,
      pm10: pm10 ?? prev?.readings?.pm10 ?? null,
      no2: null,
      o3: null,
    };
    const aqiObj = computeAqi(readings.pm25, readings.pm10, null, null);
    const ts = row.timestamp ? (String(row.timestamp).endsWith('Z') ? String(row.timestamp) : String(row.timestamp).replace(' ', 'T') + 'Z') : null;
    byId.set(id, {
      id,
      domain: 'air',
      name: `Sensor.Community #${sid}`,
      lat,
      lng,
      country: loc.country ? String(loc.country).toUpperCase() : 'DE',
      source: 'sensor-community',
      license: 'ODbL/Open Data',
      officialUrl: 'https://sensor.community/en/',
      stationType: row?.sensor?.sensor_type?.name || 'low-cost optical PM sensor',
      measuredAt: ts,
      readings,
      aqi: aqiObj?.aqi ?? null,
      aqiCategory: aqiObj?.category ?? null,
      aqiDominant: aqiObj?.dominant ?? null,
    });
  }
  return [...byId.values()];
}

/** Normalize USGS NWIS Instantaneous Values JSON (`00065` gage height ft -> cm, `00060` discharge cfs -> m3/s). */
export function parseUsgsWater(payload) {
  const series = payload?.value?.timeSeries;
  if (!Array.isArray(series)) return [];
  const bySite = new Map();
  for (const ts of series) {
    const info = ts?.sourceInfo;
    const siteNo = info?.siteCode?.[0]?.value;
    const geo = info?.geoLocation?.geogLocation;
    const lat = Number(geo?.latitude);
    const lng = Number(geo?.longitude);
    if (!siteNo || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const param = ts?.variable?.variableCode?.[0]?.value;
    const pts = ts?.values?.[0]?.value;
    const latest = Array.isArray(pts) && pts.length ? pts[pts.length - 1] : null;
    const rawVal = latest ? Number(latest.value) : NaN;
    if (!Number.isFinite(rawVal) || rawVal <= -999990) continue;
    let entry = bySite.get(siteNo);
    if (!entry) {
      const name = info.siteName || `USGS ${siteNo}`;
      entry = {
        id: `usgs-water:${siteNo}`,
        upstreamId: String(siteNo),
        domain: 'river',
        name,
        water: String(name).split(/ at | near /i)[0].toUpperCase(),
        lat,
        lng,
        country: 'US',
        source: 'usgs-water',
        license: 'Public Domain',
        officialUrl: `https://waterdata.usgs.gov/monitoring-location/${siteNo}/`,
        measuredAt: latest?.dateTime ?? null,
        readings: { levelCm: null, dischargeM3s: null },
      };
      bySite.set(siteNo, entry);
    }
    if (param === '00065') entry.readings.levelCm = round(rawVal * 30.48, 1);
    if (param === '00060') entry.readings.dischargeM3s = round(rawVal * 0.0283168, 2);
    if (latest?.dateTime) entry.measuredAt = latest.dateTime;
  }
  return [...bySite.values()].filter((e) => e.readings.levelCm !== null || e.readings.dischargeM3s !== null);
}

/** Normalize BfS ODL GeoJSON FeatureCollection (`value` or `mw` in uSv/h). */
export function parseBfsOdl(payload) {
  const features = payload?.features;
  if (!Array.isArray(features)) return [];
  const byId = new Map();
  for (const f of features) {
    const coords = f?.geometry?.coordinates;
    const lng = Number(coords?.[0]);
    const lat = Number(coords?.[1]);
    const p = f?.properties ?? {};
    const dose = Number(p.value ?? p.mw ?? p.odl);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(dose) || dose <= 0) continue;
    const slug = slugify(p.name || p.id || p.ken || f.id);
    const id = `bfs-odl:${slug}`;
    byId.set(id, {
      id,
      upstreamId: String(p.id || p.ken || slug),
      domain: 'radiation',
      name: String(p.name || p.id || slug),
      lat,
      lng,
      country: 'DE',
      source: 'bfs-odl',
      license: 'DL-DE->BY-2.0',
      officialUrl: 'https://odlinfo.bfs.de/',
      measuredAt: p.end_measure || p.start_measure || p.timestamp || null,
      readings: { doseUsvH: round(dose, 3) },
    });
  }
  return [...byId.values()];
}

export async function fetchLive(
  sources = DEFAULT_LIVE_SOURCES,
  { lat, lng, radiusKm = 50, fetchImpl = globalThis.fetch, timeoutMs = 15_000 } = {},
) {
  const parsers = {
    'pegelonline-wsv': parsePegelonline,
    'sensor-community': parseSensorCommunity,
    'usgs-water': parseUsgsWater,
    'bfs-odl': parseBfsOdl,
  };
  const hasCoords = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
  const results = await Promise.all(
    sources.map(async (src) => {
      const parse = parsers[src];
      const url = hasCoords ? buildLiveUrl(src, { lat: Number(lat), lng: Number(lng), radiusKm }) : LIVE_URLS[src];
      if (!url || !parse) return { sensors: [], error: null };
      try {
        const json = await fetchAllowed(url, { fetchImpl, timeoutMs });
        return { sensors: parse(json), error: null };
      } catch (e) {
        return { sensors: [], error: { source: src, error: e.message } };
      }
    }),
  );
  const sensors = [];
  const errors = [];
  for (const r of results) {
    if (r.sensors.length) sensors.push(...r.sensors);
    if (r.error) errors.push(r.error);
  }
  return {
    sensors,
    isLive: sensors.length > 0,
    fallback: sensors.length === 0,
    errors,
  };
}

export function querySensors(pool = seedSensors(), { domain, source, country, limit = 100 } = {}) {
  const max = Math.max(1, Math.min(500, Number(limit) || 100));
  const out = [];
  for (const s of pool) {
    if (domain && s.domain !== domain) continue;
    if (source && s.source !== source) continue;
    if (country && String(s.country).toUpperCase() !== String(country).toUpperCase()) continue;
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

export function getSensor(id, pool = seedSensors()) {
  if (!id) return null;
  return pool.find((s) => s.id === id) ?? null;
}

function selectLiveSources(la, ln, { domain, source, fetchImpl } = {}) {
  if (source) return [source];
  let candidates =
    domain === 'air'
      ? ['sensor-community']
      : domain === 'river'
        ? ['pegelonline-wsv', 'usgs-water']
        : domain === 'radiation'
          ? ['bfs-odl']
          : [...DEFAULT_LIVE_SOURCES];
  const isCustomMock = fetchImpl && fetchImpl !== globalThis.fetch;
  if (!isCustomMock && candidates.length > 1) {
    if (ln > -30) {
      candidates = candidates.filter((s) => s !== 'usgs-water');
    } else {
      candidates = candidates.filter((s) => s !== 'pegelonline-wsv' && s !== 'bfs-odl');
    }
  }
  return candidates;
}

export async function sensorsNear(
  lat,
  lng,
  { domain, source, radiusKm = 100, limit = 25, live = false, fetchImpl, timeoutMs = 15_000, pool } = {},
) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln) || la < -90 || la > 90 || ln < -180 || ln > 180) {
    throw new RangeError('lat must be in [-90, 90] and lng in [-180, 180]');
  }
  const rad = Math.max(0, Number(radiusKm) || 100);
  const max = Math.max(1, Math.min(500, Number(limit) || 25));

  const filterAndRank = (items) => {
    const matches = [];
    for (const s of items) {
      if (domain && s.domain !== domain) continue;
      if (source && s.source !== source) continue;
      const distanceKm = round(haversineKm(la, ln, s.lat, s.lng), 3);
      if (distanceKm <= rad) matches.push({ ...s, distanceKm });
    }
    matches.sort((a, b) => a.distanceKm - b.distanceKm || a.id.localeCompare(b.id));
    return matches.slice(0, max);
  };

  let isLive = false;
  let fallback = false;
  let errors = [];
  let matches = [];

  if (pool) {
    matches = filterAndRank(pool);
  } else if (live) {
    const liveSources = selectLiveSources(la, ln, { domain, source, fetchImpl });
    const res = await fetchLive(liveSources, { lat: la, lng: ln, radiusKm: rad, fetchImpl, timeoutMs });
    errors = res.errors;
    matches = filterAndRank(res.sensors);
    if (matches.length > 0) {
      isLive = true;
      fallback = false;
    } else {
      isLive = false;
      fallback = true;
      matches = filterAndRank(seedSensors());
    }
  } else {
    matches = filterAndRank(seedSensors());
  }

  return Object.assign(matches, { isLive, fallback, errors });
}

/** SQLite-backed environmental sensors store using Node's built-in node:sqlite. */
export function createEnvSensors({ dbPath = ':memory:', sensors } = {}) {
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE IF NOT EXISTS sensors (
    id TEXT PRIMARY KEY,
    domain TEXT NOT NULL,
    name TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    country TEXT,
    source TEXT NOT NULL,
    license TEXT NOT NULL,
    official_url TEXT,
    measured_at TEXT,
    aqi INTEGER,
    aqi_category TEXT,
    pm25 REAL,
    pm10 REAL,
    no2 REAL,
    o3 REAL,
    level_cm REAL,
    discharge_m3s REAL,
    dose_usvh REAL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sensors_domain ON sensors(domain);
  CREATE INDEX IF NOT EXISTS idx_sensors_source ON sensors(source);`);

  const count = db.prepare('SELECT COUNT(*) AS c FROM sensors').get().c;
  if (count === 0) {
    const initial = sensors ?? seedSensors();
    const ins = db.prepare(`INSERT OR REPLACE INTO sensors VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    db.exec('BEGIN');
    for (const s of initial) {
      const r = s.readings ?? {};
      ins.run(
        s.id, s.domain, s.name, s.lat, s.lng, s.country ?? null, s.source, s.license,
        s.officialUrl ?? null, s.measuredAt ?? null, s.aqi ?? null, s.aqiCategory ?? null,
        r.pm25 ?? null, r.pm10 ?? null, r.no2 ?? null, r.o3 ?? null,
        r.levelCm ?? null, r.dischargeM3s ?? null, r.doseUsvH ?? null,
        JSON.stringify(s),
      );
    }
    db.exec('COMMIT');
  }

  const allFromDb = (domain) => {
    const rows = domain
      ? db.prepare('SELECT payload_json FROM sensors WHERE domain = ?').all(domain)
      : db.prepare('SELECT payload_json FROM sensors').all();
    return rows.map((r) => JSON.parse(r.payload_json));
  };

  return {
    db,
    computeAqi,
    getSensor(id) {
      const row = db.prepare('SELECT payload_json FROM sensors WHERE id = ?').get(id);
      return row ? JSON.parse(row.payload_json) : null;
    },
    querySensors(opts = {}) {
      return querySensors(allFromDb(opts.domain), opts);
    },
    async sensorsNear(lat, lng, opts = {}) {
      if (opts.live) return sensorsNear(lat, lng, opts);
      return sensorsNear(lat, lng, { ...opts, pool: allFromDb(opts.domain) });
    },
    close() {
      db.close();
    },
  };
}
