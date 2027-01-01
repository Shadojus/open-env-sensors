import dns from 'node:dns';
import { readFileSync } from 'node:fs';
try { dns.setDefaultResultOrder('ipv4first'); } catch { /* ignore */ }
import https from 'node:https';
import { gunzipSync, inflateSync } from 'node:zlib';
import { AQI_CATEGORIES, BREAKPOINTS, aqiCategory, subIndex, computeAqi } from './aqi.mjs';

export { AQI_CATEGORIES, BREAKPOINTS, aqiCategory, subIndex, computeAqi };

const SOURCES_RAW = JSON.parse(readFileSync(new URL('../data/SOURCES.json', import.meta.url), 'utf8'));
/** Package version, the single place the server, the MCP handshake and the User-Agent read it from. */
export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const USER_AGENT = `open-env-sensors/${VERSION} (+https://github.com/Shadojus/open-env-sensors)`;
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

/**
 * Largest area one live lookup asks a source for, in km around the point. A larger radiusKm is
 * cut down to this, so the upstream services are never asked for a whole country.
 */
export const LIVE_RADIUS_KM = { 'sensor-community': 25, 'pegelonline-wsv': 100, 'usgs-water': 20, 'bfs-odl': 100 };

/** Build spatially bounded live upstream URL for a source around (lat, lng, radiusKm). */
export function buildLiveUrl(source, { lat = 50.94, lng = 6.96, radiusKm = 50 } = {}) {
  const la = Number.isFinite(Number(lat)) ? Number(lat) : 50.94;
  const ln = Number.isFinite(Number(lng)) ? Number(lng) : 6.96;
  const rad = Number.isFinite(Number(radiusKm)) && Number(radiusKm) > 0 ? Number(radiusKm) : 50;
  switch (source) {
    case 'sensor-community': {
      const r = Math.min(Math.max(rad, 1), LIVE_RADIUS_KM[source]);
      return `https://data.sensor.community/airrohr/v1/filter/area=${la},${ln},${r}`;
    }
    case 'pegelonline-wsv': {
      const r = Math.min(Math.max(rad, 1), LIVE_RADIUS_KM[source]);
      return `https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?latitude=${la}&longitude=${ln}&radius=${r}&includeTimeseries=true&includeCurrentMeasurement=true`;
    }
    case 'usgs-water': {
      const { west, south, east, north } = computeBbox(la, ln, Math.min(rad, LIVE_RADIUS_KM[source]), 0.18);
      return `https://api.waterdata.usgs.gov/ogcapi/v1/collections/latest-continuous/items?f=json&limit=1000&bbox=${west},${south},${east},${north}&time=PT36H&filter-lang=cql-text&filter=parameter_code%20IN%20('00065','00060')`;
    }
    case 'bfs-odl': {
      const { west, south, east, north } = computeBbox(la, ln, Math.min(rad, LIVE_RADIUS_KM[source]), 1.5);
      return `https://www.imis.bfs.de/ogc/opendata/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=opendata:odlinfo_odl_1h_latest&outputFormat=application/json&maxFeatures=400&BBOX=${west},${south},${east},${north}`;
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
    if (u.username || u.password || u.port) return false;
    return ALLOWED_HOSTS.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Upper bounds for one upstream response, compressed and decompressed. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_DECODED_BYTES = 32 * 1024 * 1024;

function httpsGetJsonOnce(urlStr, timeoutMs = 15_000) {
  const u = new URL(urlStr);
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = https.get(
      {
        hostname: u.hostname,
        port: u.port || 443,
        servername: u.hostname,
        path: u.pathname + u.search,
        agent: false,
        family: 4,
        headers: {
          Host: u.hostname,
          Connection: 'close',
          Accept: 'application/json',
          'Accept-Encoding': 'gzip, deflate',
          'User-Agent': USER_AGENT,
        },
      },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          res.socket?.unref();
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(`Upstream HTTP ${res.statusCode} for ${urlStr}`));
          }
          return;
        }
        const chunks = [];
        let size = 0;
        const fail = (e) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          req.destroy();
          reject(e);
        };
        res.on('error', fail);
        res.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) fail(new Error(`Upstream response too large for ${urlStr}`));
          else chunks.push(c);
        });
        res.on('end', () => {
          if (settled) return;
          try {
            let buf = Buffer.concat(chunks);
            const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
            if (enc === 'gzip') buf = gunzipSync(buf, { maxOutputLength: MAX_DECODED_BYTES });
            else if (enc === 'deflate') buf = inflateSync(buf, { maxOutputLength: MAX_DECODED_BYTES });
            const parsed = JSON.parse(buf.toString('utf8'));
            settled = true;
            clearTimeout(timer);
            res.socket?.unref();
            req.destroy();
            resolve(parsed);
          } catch (e) {
            settled = true;
            clearTimeout(timer);
            res.socket?.unref();
            req.destroy();
            reject(e);
          }
        });
      },
    );
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(new Error(`Upstream timeout after ${timeoutMs}ms for ${urlStr}`));
    }, timeoutMs);
    timer.unref?.();
    req.on('error', (e) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(e);
      }
    });
  });
}

async function httpsGetJson(urlStr, timeoutMs = 15_000) {
  try {
    return await httpsGetJsonOnce(urlStr, timeoutMs);
  } catch (err) {
    if (/HTTP 4\d\d|too large/.test(err.message) || err.code === 'ERR_BUFFER_TOO_LARGE') throw err;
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
      headers: { accept: 'application/json', 'user-agent': USER_AGENT },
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

/** Upstream text as plain, bounded text: no control characters, no bidi overrides. */
const cleanText = (v, max = 200) =>
  String(v ?? '')
    .slice(0, max * 4)
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ')
    .trim()
    .slice(0, max);

/** Upstream timestamp unchanged if it is a parseable date, otherwise null. */
const cleanTime = (v) => (typeof v === 'string' && v.length <= 40 && Number.isFinite(Date.parse(v)) ? v : null);

const inRange = (lat, lng) => lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

const finiteNum = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
};

const round = (v, d = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

/** Normalize WSV Pegelonline stations.json payload (`includeTimeseries=true&includeCurrentMeasurement=true`). */
export function parsePegelonline(payload) {
  if (!Array.isArray(payload)) return [];
  const byId = new Map();
  for (const st of payload) {
    const lat = finiteNum(st?.latitude);
    const lng = finiteNum(st?.longitude);
    if (!inRange(lat, lng)) continue;
    let levelCm = null;
    let dischargeM3s = null;
    let measuredAt = null;
    if (Array.isArray(st.timeseries)) {
      for (const ts of st.timeseries) {
        const sn = String(ts?.shortname ?? '').toUpperCase();
        const val = finiteNum(ts?.currentMeasurement?.value);
        const t = ts?.currentMeasurement?.timestamp ?? null;
        if (sn === 'W' && Number.isFinite(val)) { levelCm = round(val, 1); if (t) measuredAt = t; }
        if (sn === 'Q' && Number.isFinite(val)) { dischargeM3s = round(val, 2); if (!measuredAt && t) measuredAt = t; }
      }
    }
    if (levelCm === null && dischargeM3s === null) continue;
    const name = st.longname || st.shortname || st.number || st.uuid;
    const slug = slugify(st.shortname || st.longname || st.number || st.uuid);
    const id = `pegelonline-wsv:${slug}`;
    const km = finiteNum(st.km);
    byId.set(id, {
      id,
      upstreamId: cleanText(st.uuid || st.number || slug, 80),
      domain: 'river',
      name: cleanText(name),
      water: cleanText(st.water?.longname || st.water?.shortname) || null,
      lat,
      lng,
      country: 'DE',
      source: 'pegelonline-wsv',
      license: 'DL-DE->Zero-2.0',
      officialUrl: 'https://www.pegelonline.wsv.de/',
      riverKm: Number.isFinite(km) ? km : null,
      measuredAt: cleanTime(measuredAt),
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
    const lat = finiteNum(loc.latitude);
    const lng = finiteNum(loc.longitude);
    if (!inRange(lat, lng) || (lat === 0 && lng === 0)) continue;
    let pm10 = null;
    let pm25 = null;
    if (Array.isArray(row.sensordatavalues)) {
      for (const v of row.sensordatavalues) {
        const num = finiteNum(v?.value);
        if (!Number.isFinite(num) || num < 0 || num > 2000) continue;
        if (v.value_type === 'P1') pm10 = round(num, 1);
        if (v.value_type === 'P2') pm25 = round(num, 1);
      }
    }
    if (pm25 === null && pm10 === null) continue;
    const sid = cleanText(row?.sensor?.id ?? loc.id ?? row?.id, 40);
    if (!sid) continue;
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
      country: cleanText(loc.country, 8).toUpperCase() || null,
      source: 'sensor-community',
      license: 'ODbL/Open Data',
      officialUrl: 'https://sensor.community/en/',
      stationType: cleanText(row?.sensor?.sensor_type?.name, 80) || null,
      measuredAt: cleanTime(ts),
      readings,
      aqi: aqiObj?.aqi ?? null,
      aqiCategory: aqiObj?.category ?? null,
      aqiDominant: aqiObj?.dominant ?? null,
    });
  }
  return [...byId.values()];
}

/**
 * Normalize USGS Water Data API `latest-continuous` GeoJSON (`00065` gage height ft -> cm,
 * `00060` discharge ft3/s -> m3/s). The readings carry no station name: `names` maps the
 * monitoring location id (`USGS-01646500`) to it, otherwise the station number is the name.
 */
export function parseUsgsWater(payload, names = new Map()) {
  const features = payload?.features;
  if (!Array.isArray(features)) return [];
  const bySite = new Map();
  for (const f of features) {
    const p = f?.properties ?? {};
    const siteNo = /^[A-Za-z0-9]{1,10}-([A-Za-z0-9-]{1,40})$/.exec(String(p.monitoring_location_id ?? ''))?.[1];
    const lng = finiteNum(f?.geometry?.coordinates?.[0]);
    const lat = finiteNum(f?.geometry?.coordinates?.[1]);
    if (!siteNo || !inRange(lat, lng)) continue;
    const field = { '00065': 'levelCm', '00060': 'dischargeM3s' }[p.parameter_code];
    const raw = finiteNum(p.value);
    if (!field || !Number.isFinite(raw) || raw <= -999990) continue;
    const time = cleanTime(p.time);
    const ms = time ? Date.parse(time) : 0;
    let site = bySite.get(siteNo);
    if (!site) {
      site = { id: String(p.monitoring_location_id), lat, lng, time: null, ms: -1, seen: {}, readings: { levelCm: null, dischargeM3s: null } };
      bySite.set(siteNo, site);
    }
    // A station can have several series of one kind: the newest reading counts
    if (site.seen[field] === undefined || ms > site.seen[field]) {
      site.seen[field] = ms;
      site.readings[field] = field === 'levelCm' ? round(raw * 30.48, 1) : round(raw * 0.0283168, 2);
    }
    if (ms > site.ms) { site.ms = ms; site.time = time; }
  }
  return [...bySite].map(([siteNo, s]) => {
    const name = cleanText(names.get(s.id)) || `USGS ${siteNo}`;
    return {
      id: `usgs-water:${siteNo}`,
      upstreamId: siteNo,
      domain: 'river',
      name,
      water: name.split(/ at | near /i)[0].toUpperCase(),
      lat: s.lat,
      lng: s.lng,
      country: 'US',
      source: 'usgs-water',
      license: 'Public Domain',
      officialUrl: `https://waterdata.usgs.gov/monitoring-location/${siteNo}/`,
      measuredAt: s.time,
      readings: s.readings,
    };
  });
}

/** Station names already known, so that most lookups need one request instead of two. */
const usgsNames = new Map(
  SEED_RAW.sensors.filter((s) => s.source === 'usgs-water').map((s) => [`USGS-${s.upstreamId}`, s.name]),
);
const USGS_NAMES_MAX = 5000;

/** Look up the names missing for a `latest-continuous` answer. Without them the readings still count. */
async function loadUsgsNames(payload, opts) {
  const ids = new Set();
  for (const f of Array.isArray(payload?.features) ? payload.features : []) {
    const id = String(f?.properties?.monitoring_location_id ?? '');
    if (/^[A-Za-z0-9]{1,10}-[A-Za-z0-9-]{1,40}$/.test(id) && !usgsNames.has(id)) ids.add(id);
  }
  if (ids.size === 0) return usgsNames;
  const filter = encodeURIComponent(`id IN (${[...ids].slice(0, 100).map((id) => `'${id}'`).join(',')})`);
  try {
    const json = await fetchAllowed(
      `https://api.waterdata.usgs.gov/ogcapi/v1/collections/monitoring-locations/items?f=json&limit=100&properties=monitoring_location_name&skipGeometry=true&filter-lang=cql-text&filter=${filter}`,
      opts,
    );
    for (const f of Array.isArray(json?.features) ? json.features : []) {
      const name = cleanText(f?.properties?.monitoring_location_name);
      if (!ids.has(f?.id) || !name) continue;
      if (usgsNames.size >= USGS_NAMES_MAX) usgsNames.delete(usgsNames.keys().next().value);
      usgsNames.set(f.id, name);
    }
  } catch { /* the station number stands in for the name */ }
  return usgsNames;
}

/** Normalize BfS ODL GeoJSON FeatureCollection (`value` or `mw` in uSv/h). */
export function parseBfsOdl(payload) {
  const features = payload?.features;
  if (!Array.isArray(features)) return [];
  const byId = new Map();
  for (const f of features) {
    const coords = f?.geometry?.coordinates;
    const lng = finiteNum(coords?.[0]);
    const lat = finiteNum(coords?.[1]);
    const p = f?.properties ?? {};
    const raw = p.value ?? p.mw ?? p.odl;
    const dose = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
    if (!inRange(lat, lng) || !Number.isFinite(dose) || dose <= 0) continue;
    // site_status: 1 in operation, 2 defective, 3 test operation
    if (p.site_status !== undefined && p.site_status !== null && Number(p.site_status) !== 1) continue;
    const slug = slugify(p.name || p.id || p.kenn || f.id);
    const id = `bfs-odl:${slug}`;
    byId.set(id, {
      id,
      upstreamId: cleanText(p.id || p.kenn || slug, 80),
      domain: 'radiation',
      name: cleanText(p.name || p.id || slug),
      lat,
      lng,
      country: 'DE',
      source: 'bfs-odl',
      license: 'DL-DE->BY-2.0',
      officialUrl: 'https://odlinfo.bfs.de/',
      measuredAt: cleanTime(p.end_measure || p.start_measure || p.timestamp),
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
        const names = src === 'usgs-water' ? await loadUsgsNames(json, { fetchImpl, timeoutMs }) : undefined;
        return { sensors: parse(json, names), error: null };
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
  const max = Math.max(1, Math.min(500, Math.floor(atLeastZero(limit, 100)) || 100));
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

/**
 * Where a source has stations, as [south, west, north, east], with a margin for the search radius.
 * Outside its box a source is not asked at all. Sensor.Community is worldwide.
 */
export const LIVE_COVERAGE = {
  'pegelonline-wsv': [46, 4.5, 56, 16.5],
  'bfs-odl': [46, 4.5, 56, 16.5],
  'usgs-water': [13, -180, 72.5, -64],
};

const covers = (source, la, ln) => {
  const box = LIVE_COVERAGE[source];
  return !box || (la >= box[0] && la <= box[2] && ln >= box[1] && ln <= box[3]);
};

/** The live sources that can have stations for this domain near this point. A named source is always asked. */
export function selectLiveSources(la, ln, { domain, source } = {}) {
  if (source) return DEFAULT_LIVE_SOURCES.includes(source) ? [source] : [];
  const byDomain = { air: ['sensor-community'], river: ['pegelonline-wsv', 'usgs-water'], radiation: ['bfs-odl'] };
  const candidates = domain ? byDomain[domain] ?? [] : DEFAULT_LIVE_SOURCES;
  return candidates.filter((s) => covers(s, la, ln));
}

/** A coordinate given as a number or a numeric string. Empty, null and booleans are missing, not zero. */
function coordinate(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') return Number(v);
  return NaN;
}

/** A non-negative number, or the default if the value is missing or not a number. */
function atLeastZero(v, fallback) {
  const n = typeof v === 'string' && v.trim() === '' ? NaN : Number(v ?? NaN);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Stations around a point, nearest first. Without `live` the stored snapshot is searched.
 * With `live` the sources that cover the point are asked (each within its LIVE_RADIUS_KM):
 * `isLive` is true if they returned stations, `fallback` is true if a source failed and the
 * list is the stored snapshot instead, `errors` names the sources that failed.
 */
export async function sensorsNear(
  lat,
  lng,
  { domain, source, radiusKm = 100, limit = 25, live = false, fetchImpl, timeoutMs = 15_000, pool } = {},
) {
  const la = coordinate(lat);
  const ln = coordinate(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln) || la < -90 || la > 90 || ln < -180 || ln > 180) {
    throw new RangeError('lat must be in [-90, 90] and lng in [-180, 180]');
  }
  const rad = atLeastZero(radiusKm, 100);
  const max = Math.max(1, Math.min(500, Math.floor(atLeastZero(limit, 25)) || 25));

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
    const liveSources = selectLiveSources(la, ln, { domain, source });
    const res = await fetchLive(liveSources, { lat: la, lng: ln, radiusKm: rad, fetchImpl, timeoutMs });
    errors = res.errors;
    matches = filterAndRank(res.sensors);
    if (matches.length > 0) {
      isLive = true;
    } else if (errors.length > 0) {
      // A source did not answer: hand out the stored snapshot instead, marked as such.
      // If every source answered and nothing is in reach, the honest answer is an empty list.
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
  // Loaded on first use: the CLI and the MCP server do not need SQLite and stay free of its startup warning
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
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
