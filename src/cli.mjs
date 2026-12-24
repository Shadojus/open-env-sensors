#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SOURCES, VERSION, seedSensors, querySensors, getSensor, sensorsNear, computeAqi } from './index.mjs';

const HELP = `open-env-sensors - environmental telemetry normalizer (air, rivers, radiation)

Usage:
  open-env-sensors near <lat,lng | lat lng> [--domain air|river|radiation] [--source S] [--radius KM] [--limit N] [--live] [--json]
  open-env-sensors sensors [--domain D] [--source S] [--country CC] [--limit N] [--json]
  open-env-sensors sensor <id> [--json]
  open-env-sensors aqi [--pm25 V] [--pm10 V] [--no2 V] [--o3 V]
  open-env-sensors sources
  open-env-sensors serve [--port 8787] [--host 127.0.0.1]
  open-env-sensors --mcp          Run MCP server on stdio
  open-env-sensors --version

Without --live the answers come from the stored snapshot bundled with the package, not from
current readings. With --live the upstream sources are asked; notes about failed sources go to stderr.
`;

function parse(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['json', 'live', 'mcp', 'help', 'version'].includes(k)) flags[k] = true;
      else flags[k] = argv[++i];
    } else if (a === '-h') {
      flags.help = true;
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

function parseLatLng(pos, startIdx = 1) {
  const first = String(pos[startIdx] ?? '').trim();
  if (first.includes(',')) {
    const [a, b] = first.split(',').map((s) => Number(s.trim()));
    return [a, b];
  }
  return [Number(first), Number(String(pos[startIdx + 1] ?? '').trim())];
}

function formatLine(s) {
  const dist = s.distanceKm !== undefined ? `${s.distanceKm.toFixed(1).padStart(6)} km  ` : '';
  const r = s.readings ?? {};
  const when = `  @ ${s.measuredAt ?? 'time unknown'}`;
  if (s.domain === 'air') return `${dist}[AIR] ${s.id.padEnd(36)} AQI ${String(s.aqi ?? '-').padStart(3)} (${s.aqiCategory ?? '-'}) PM2.5=${r.pm25 ?? '-'} PM10=${r.pm10 ?? '-'} ug/m3${when}`;
  if (s.domain === 'river') return `${dist}[RIV] ${s.id.padEnd(36)} W=${r.levelCm ?? '-'} cm  Q=${r.dischargeM3s ?? '-'} m3/s${when}`;
  return `${dist}[RAD] ${s.id.padEnd(36)} ${r.doseUsvH ?? '-'} uSv/h${when}`;
}

/** Says on stderr where a near result came from, so stdout stays plain data. */
function explainNear(list, live) {
  const note = (t) => process.stderr.write(`note: ${t}\n`);
  for (const e of list.errors ?? []) note(`live source ${e.source} failed: ${e.error}`);
  if (list.fallback) note('showing the stored snapshot instead of live data, check the measuredAt times');
  else if (live && !list.isLive) note('no live station in reach');
}

export async function main(argv = process.argv.slice(2), out = (s) => process.stdout.write(s + '\n')) {
  const { flags, pos } = parse(argv);
  if (flags.mcp || pos[0] === 'mcp') {
    (await import('./mcp.mjs')).runMcp();
    return null;
  }
  const cmd = pos[0];
  if (flags.version) {
    out(VERSION);
    return 0;
  }
  if (!cmd || flags.help || cmd === 'help') {
    out(HELP);
    return 0;
  }
  const print = (v, fmt) => out(flags.json ? JSON.stringify(v, null, 2) : fmt(v));

  switch (cmd) {
    case 'near': {
      const [lat, lng] = parseLatLng(pos, 1);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || pos[1] === undefined || (!String(pos[1]).includes(',') && pos[2] === undefined)) {
        process.stderr.write('usage: near <lat> <lng> | near <lat>,<lng>\n');
        return 1;
      }
      let list;
      try {
        list = await sensorsNear(lat, lng, {
          domain: flags.domain,
          source: flags.source,
          radiusKm: flags.radius,
          limit: flags.limit,
          live: Boolean(flags.live),
        });
      } catch (err) {
        if (!(err instanceof RangeError)) throw err;
        process.stderr.write(`${err.message}\n`);
        return 1;
      }
      explainNear(list, Boolean(flags.live));
      print(list, (l) => l.map(formatLine).join('\n') || 'No sensors found.');
      return 0;
    }
    case 'sensors': {
      const list = querySensors(seedSensors(), {
        domain: flags.domain,
        source: flags.source,
        country: flags.country,
        limit: flags.limit ?? 25,
      });
      print(list, (l) => l.map(formatLine).join('\n') || 'No sensors found.');
      return 0;
    }
    case 'sensor': {
      if (!pos[1]) {
        process.stderr.write('usage: sensor <id>\n');
        return 1;
      }
      const s = getSensor(pos[1]);
      if (!s) {
        process.stderr.write('not found\n');
        return 1;
      }
      out(JSON.stringify(s, null, 2));
      return 0;
    }
    case 'aqi': {
      const res = computeAqi(flags.pm25, flags.pm10, flags.no2, flags.o3);
      if (!res) {
        process.stderr.write('usage: aqi [--pm25 V] [--pm10 V] [--no2 V] [--o3 V]\n');
        return 1;
      }
      out(JSON.stringify(res, null, 2));
      return 0;
    }
    case 'sources':
      out(JSON.stringify(SOURCES.sources.map(({ id, name, domain, host, license }) => ({ id, name, domain, host, license })), null, 2));
      return 0;
    case 'serve': {
      const { serve } = await import('./server.mjs');
      const port = Number(flags.port ?? 8787);
      const host = flags.host ?? '127.0.0.1';
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        process.stderr.write('usage: serve [--port 0-65535] [--host ADDRESS]\n');
        return 1;
      }
      await serve({ port, host });
      out(`open-env-sensors listening on http://${host}:${port}`);
      return null;
    }
    default:
      process.stderr.write(`Unknown command: ${cmd}\n${HELP}`);
      return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const code = await main();
  if (code !== null) process.exitCode = code;
}
