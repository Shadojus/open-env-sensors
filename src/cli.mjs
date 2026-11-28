#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { SOURCES, seedSensors, querySensors, getSensor, sensorsNear, computeAqi } from './index.mjs';

const HELP = `open-env-sensors - environmental telemetry normalizer (air, rivers, radiation)

Usage:
  open-env-sensors near <lat,lng | lat lng> [--domain air|river|radiation] [--radius KM] [--limit N] [--live] [--json]
  open-env-sensors sensors [--domain D] [--source S] [--country CC] [--limit N] [--json]
  open-env-sensors sensor <id> [--json]
  open-env-sensors aqi [--pm25 V] [--pm10 V] [--no2 V] [--o3 V]
  open-env-sensors sources
  open-env-sensors serve [--port 8787] [--host 127.0.0.1]
  open-env-sensors --mcp          Run MCP server on stdio
`;

function parse(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (['json', 'live', 'mcp', 'help'].includes(k)) flags[k] = true;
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
  if (s.domain === 'air') return `${dist}[AIR] ${s.id.padEnd(36)} AQI ${String(s.aqi ?? '-').padStart(3)} (${s.aqiCategory ?? '-'}) PM2.5=${s.readings.pm25 ?? '-'} ug/m3`;
  if (s.domain === 'river') return `${dist}[RIV] ${s.id.padEnd(36)} W=${s.readings.levelCm ?? '-'} cm  Q=${s.readings.dischargeM3s ?? '-'} m3/s`;
  return `${dist}[RAD] ${s.id.padEnd(36)} ${s.readings.doseUsvH ?? '-'} uSv/h`;
}

export async function main(argv = process.argv.slice(2), out = (s) => process.stdout.write(s + '\n')) {
  const { flags, pos } = parse(argv);
  if (flags.mcp || pos[0] === 'mcp') {
    (await import('./mcp.mjs')).runMcp();
    return null;
  }
  const cmd = pos[0];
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
      const list = await sensorsNear(lat, lng, {
        domain: flags.domain,
        source: flags.source,
        radiusKm: flags.radius !== undefined ? Number(flags.radius) : 100,
        limit: flags.limit !== undefined ? Number(flags.limit) : 25,
        live: Boolean(flags.live),
      });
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
