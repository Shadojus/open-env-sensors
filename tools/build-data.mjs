#!/usr/bin/env node
// Builds an indexed SQLite database from data/seed.json using node:sqlite and writes data/.manifest.json.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEnvSensors, seedSensors } from '../src/index.mjs';

export function buildDb(dbPath = ':memory:', sensors = seedSensors()) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
    rmSync(dbPath, { force: true });
  }
  const store = createEnvSensors({ dbPath, sensors });
  return store.db;
}

export function buildManifest(rootUrl = new URL('../', import.meta.url)) {
  const seedBuf = readFileSync(new URL('data/seed.json', rootUrl));
  const sourcesBuf = readFileSync(new URL('data/SOURCES.json', rootUrl));
  const seed = JSON.parse(seedBuf.toString('utf8'));
  const sources = JSON.parse(sourcesBuf.toString('utf8'));
  const byDomain = {};
  const bySource = {};
  for (const s of seed.sensors) {
    byDomain[s.domain] = (byDomain[s.domain] ?? 0) + 1;
    bySource[s.source] = (bySource[s.source] ?? 0) + 1;
  }
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  const manifest = {
    schema: 1,
    package: '@shadojus/open-env-sensors',
    generated: seed.generated,
    sensorCount: seed.sensors.length,
    sourceCount: sources.sources.length,
    byDomain,
    bySource,
    files: {
      'data/seed.json': { bytes: seedBuf.length, sha256: sha(seedBuf) },
      'data/SOURCES.json': { bytes: sourcesBuf.length, sha256: sha(sourcesBuf) },
    },
  };
  writeFileSync(new URL('data/.manifest.json', rootUrl), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const manifest = buildManifest();
  const out = process.argv[2] ?? ':memory:';
  const db = buildDb(out);
  const c = db.prepare('SELECT COUNT(*) AS c FROM sensors').get().c;
  console.log(`Built ${c} sensors into SQLite (${out}) and wrote data/.manifest.json`);
  db.close();
}
