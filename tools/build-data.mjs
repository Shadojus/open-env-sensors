#!/usr/bin/env node
// Builds an indexed SQLite database on disk (data/sensors.sqlite) from data/seed.json,
// mirrors seed.json & SOURCES.json into docs/ and python/, and writes data/.manifest.json.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createEnvSensors, seedSensors } from '../src/index.mjs';

const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));
export const DEFAULT_DB_PATH = join(ROOT_DIR, 'data', 'sensors.sqlite');

export function buildDb(dbPath = DEFAULT_DB_PATH, sensors = seedSensors()) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
    rmSync(dbPath, { force: true });
  }
  const store = createEnvSensors({ dbPath, sensors });
  return store.db;
}

export function syncMirrors(rootDir = ROOT_DIR) {
  const seedBuf = readFileSync(join(rootDir, 'data', 'seed.json'));
  const sourcesBuf = readFileSync(join(rootDir, 'data', 'SOURCES.json'));

  const docsDir = join(rootDir, 'docs');
  if (existsSync(docsDir)) {
    writeFileSync(join(docsDir, 'seed.json'), seedBuf);
  }

  const pyDataDir = join(rootDir, 'python', 'shadojus_env_sensors', 'data');
  mkdirSync(pyDataDir, { recursive: true });
  writeFileSync(join(pyDataDir, 'seed.json'), seedBuf);
  writeFileSync(join(pyDataDir, 'SOURCES.json'), sourcesBuf);
}

export function buildManifest(rootUrl = new URL('../', import.meta.url)) {
  const rootDir = fileURLToPath(rootUrl);
  syncMirrors(rootDir);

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
  const files = {
    'data/seed.json': { bytes: seedBuf.length, sha256: sha(seedBuf) },
    'data/SOURCES.json': { bytes: sourcesBuf.length, sha256: sha(sourcesBuf) },
  };
  const sqlitePath = join(rootDir, 'data', 'sensors.sqlite');
  if (existsSync(sqlitePath)) {
    const sqliteBuf = readFileSync(sqlitePath);
    files['data/sensors.sqlite'] = { bytes: sqliteBuf.length, sha256: sha(sqliteBuf) };
  }
  const manifest = {
    schema: 1,
    package: '@shadojus/open-env-sensors',
    generated: seed.generated,
    sensorCount: seed.sensors.length,
    sourceCount: sources.sources.length,
    byDomain,
    bySource,
    files,
  };
  writeFileSync(new URL('data/.manifest.json', rootUrl), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const out = process.argv[2] ?? DEFAULT_DB_PATH;
  const db = buildDb(out);
  const c = db.prepare('SELECT COUNT(*) AS c FROM sensors').get().c;
  db.close();
  buildManifest();
  console.log(`Built ${c} sensors into SQLite (${out}) and wrote data/.manifest.json`);
}
