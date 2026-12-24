import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { SOURCES, DOMAINS, VERSION, DEFAULT_LIVE_SOURCES, sensorsNear } from './index.mjs';

const PROTOCOL = '2024-11-05';

const nearSchema = (extra = {}) => ({
  type: 'object',
  required: ['lat', 'lng'],
  properties: {
    lat: { type: 'number', description: 'Latitude (-90..90)' },
    lng: { type: 'number', description: 'Longitude (-180..180)' },
    radiusKm: { type: 'number', description: 'Radius in kilometers (default 100)' },
    limit: { type: 'integer', description: 'Maximum results (default 25)' },
    source: { type: 'string', enum: DEFAULT_LIVE_SOURCES, description: 'Only this upstream source' },
    live: { type: 'boolean', description: 'Ask the upstream sources now. Without it the answer is the stored snapshot bundled with the package, which is not current: check measuredAt.' },
    ...extra,
  },
});

export const TOOLS = [
  {
    name: 'find_env_sensors_near',
    description: 'Find environmental telemetry stations (air quality, river water levels, ambient gamma radiation) near coordinates.',
    inputSchema: nearSchema({ domain: { type: 'string', enum: DOMAINS, description: 'Optional domain filter: air, river, or radiation' } }),
  },
  {
    name: 'query_air_quality',
    description: 'Query air quality stations (PM2.5, PM10 and the US EPA AQI formula applied to the current reading) near coordinates from Sensor.Community.',
    inputSchema: nearSchema(),
  },
  {
    name: 'query_river_levels',
    description: 'Query river water level gauges (cm and m3/s discharge) near coordinates from WSV Pegelonline (Germany) and USGS (United States).',
    inputSchema: nearSchema(),
  },
  {
    name: 'query_ambient_radiation',
    description: 'Query ambient gamma radiation dose rate probes (uSv/h) near coordinates from BfS ODL-Info (Germany).',
    inputSchema: nearSchema(),
  },
  {
    name: 'list_env_sources',
    description: 'List upstream environmental telemetry sources, domains, units, licenses, and allowed HTTPS hosts.',
    inputSchema: { type: 'object', properties: {} },
  },
];

/** Only the documented arguments reach the engine. */
function nearArgs(a) {
  const { domain, source, radiusKm, limit, live } = a;
  return { domain, source, radiusKm, limit, live };
}

async function callTool(name, args) {
  const a = args !== null && typeof args === 'object' ? args : {};
  switch (name) {
    case 'find_env_sensors_near': {
      const list = await sensorsNear(a.lat, a.lng, nearArgs(a));
      return { count: list.length, isLive: Boolean(list.isLive), fallback: Boolean(list.fallback), errors: list.errors ?? [], sensors: list };
    }
    case 'query_air_quality': {
      const list = await sensorsNear(a.lat, a.lng, { ...nearArgs(a), domain: 'air' });
      return { count: list.length, isLive: Boolean(list.isLive), fallback: Boolean(list.fallback), errors: list.errors ?? [], sensors: list };
    }
    case 'query_river_levels': {
      const list = await sensorsNear(a.lat, a.lng, { ...nearArgs(a), domain: 'river' });
      return { count: list.length, isLive: Boolean(list.isLive), fallback: Boolean(list.fallback), errors: list.errors ?? [], sensors: list };
    }
    case 'query_ambient_radiation': {
      const list = await sensorsNear(a.lat, a.lng, { ...nearArgs(a), domain: 'radiation' });
      return { count: list.length, isLive: Boolean(list.isLive), fallback: Boolean(list.fallback), errors: list.errors ?? [], sensors: list };
    }
    case 'list_env_sources':
      return SOURCES;
    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
  }
}

export async function handleMessage(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const { id, method, params } = msg;
  const isNote = id === undefined;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  try {
    switch (method) {
      case 'initialize':
        return ok({
          protocolVersion: PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'open-env-sensors', version: VERSION },
        });
      case 'ping':
        return ok({});
      case 'tools/list':
        return ok({ tools: TOOLS });
      case 'tools/call': {
        try {
          const out = await callTool(params?.name, params?.arguments);
          return ok({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
        } catch (e) {
          if (e.code === -32602) return err(-32602, e.message);
          return ok({ content: [{ type: 'text', text: e.message }], isError: true });
        }
      }
      default:
        return isNote ? null : err(-32601, `Method not found: ${method}`);
    }
  } catch (e) {
    return isNote ? null : err(-32603, e.message);
  }
}

export function runMcp(input = process.stdin, output = process.stdout) {
  const rl = createInterface({ input });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      return;
    }
    const r = await handleMessage(msg);
    if (r) output.write(JSON.stringify(r) + '\n');
  });
  return rl;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) runMcp();
