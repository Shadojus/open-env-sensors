import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (name) => fs.readFileSync(new URL(`../docs/${name}`, import.meta.url), 'utf8');

test('explorer: land outlines are valid and never jump across the date line', () => {
  const land = JSON.parse(read('land.json'));
  assert.match(land.source, /Natural Earth/);
  assert.match(land.d, /^M[\d. lz\-M]+z$/);
  const rings = land.d.slice(1, -1).split('zM');
  assert.ok(rings.length > 200);
  for (const ring of rings) {
    const steps = ring.split('l')[1].match(/-?(?:\d+\.?\d*|\.\d+)/g).map(Number);
    for (let i = 0; i < steps.length; i += 2) assert.ok(Math.abs(steps[i]) < 180);
  }
});

test('explorer: click and hover follow the current map view, not the full world', () => {
  const js = read('explorer.js');
  assert.doesNotMatch(js, /rect\.width\)\s*\*\s*360/);
  assert.match(js, /function clientToMap/);
});

test('explorer: every element id used by the script exists in the page', () => {
  const html = read('index.html');
  for (const [, id] of read('explorer.js').matchAll(/getElementById\('([^']+)'\)/g)) {
    assert.ok(html.includes(`id="${id}"`), `missing #${id}`);
  }
});

test('explorer: page loads nothing from outside except Pegelonline', () => {
  const csp = read('index.html').match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.deepEqual(csp.match(/https:\/\/[^\s;]+/g), ['https://www.pegelonline.wsv.de']);
});
