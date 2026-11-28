// US EPA AQI (2024 PM2.5 revision). Inputs in ug/m3; NO2 and O3 are converted to ppb
// at 25 C / 1 atm (NO2: 1 ppb = 1.88 ug/m3, O3: 1 ppb = 1.96 ug/m3).
// Each bracket: [concLow, concHigh, aqiLow, aqiHigh].

export const AQI_CATEGORIES = [
  { max: 50, name: 'Good' },
  { max: 100, name: 'Moderate' },
  { max: 150, name: 'Unhealthy for Sensitive Groups' },
  { max: 200, name: 'Unhealthy' },
  { max: 300, name: 'Very Unhealthy' },
  { max: 500, name: 'Hazardous' },
];

export const BREAKPOINTS = {
  pm25: [[0, 9, 0, 50], [9, 35.4, 50, 100], [35.4, 55.4, 100, 150], [55.4, 125.4, 150, 200], [125.4, 225.4, 200, 300], [225.4, 325.4, 300, 500]],
  pm10: [[0, 54, 0, 50], [54, 154, 50, 100], [154, 254, 100, 150], [254, 354, 150, 200], [354, 424, 200, 300], [424, 604, 300, 500]],
  no2: [[0, 53, 0, 50], [53, 100, 50, 100], [100, 360, 100, 150], [360, 649, 150, 200], [649, 1249, 200, 300], [1249, 2049, 300, 500]],
  o3: [[0, 54, 0, 50], [54, 70, 50, 100], [70, 85, 100, 150], [85, 105, 150, 200], [105, 200, 200, 300], [200, 604, 300, 500]],
};

const UG_PER_PPB = { no2: 1.88, o3: 1.96 };

export function aqiCategory(aqi) {
  for (const c of AQI_CATEGORIES) if (aqi <= c.max) return c.name;
  return 'Hazardous';
}

/** Sub-index for one pollutant (ug/m3 in). Returns null for missing/invalid input. */
export function subIndex(pollutant, ugm3) {
  const table = BREAKPOINTS[pollutant];
  if (!table) throw new RangeError(`unknown pollutant: ${pollutant}`);
  if (ugm3 === null || ugm3 === undefined || ugm3 === '') return null;
  const v = Number(ugm3);
  if (!Number.isFinite(v) || v < 0) return null;
  const c = pollutant in UG_PER_PPB ? v / UG_PER_PPB[pollutant] : v;
  for (const [lo, hi, ilo, ihi] of table) {
    if (c <= hi) return Math.round(((ihi - ilo) / (hi - lo)) * (c - lo) + ilo);
  }
  return 500;
}

/** Composite AQI = max sub-index. Returns { aqi, category, dominant, subIndices } or null if no valid input. */
export function computeAqi(pm25, pm10, no2, o3) {
  const subIndices = {};
  let best = null;
  for (const [k, v] of Object.entries({ pm25, pm10, no2, o3 })) {
    const s = subIndex(k, v);
    if (s === null) continue;
    subIndices[k] = s;
    if (best === null || s > best.aqi) best = { aqi: s, dominant: k };
  }
  if (!best) return null;
  return { aqi: best.aqi, category: aqiCategory(best.aqi), dominant: best.dominant, subIndices };
}
