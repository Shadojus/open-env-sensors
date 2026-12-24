// US EPA AQI, technical assistance document of May 2024 (PM2.5 breakpoints as revised in 2024).
// Inputs in ug/m3. NO2 and O3 are converted to ppb at 25 C / 1 atm
// (NO2: 1 ppb = 1.88 ug/m3, O3: 1 ppb = 1.96 ug/m3).
//
// As EPA prescribes, the concentration is truncated first (PM2.5 to 0.1 ug/m3, everything else to
// whole units) and then interpolated inside its bracket: [concLow, concHigh, aqiLow, aqiHigh].
//
// The official index is defined on averages (PM: 24 hours, O3: 8 hours, NO2: 1 hour). This module
// applies the same formula to whatever value it is given. For a single sensor reading the result
// is an indication, not an official AQI.
//
// O3: the 8-hour table ends at 200 ppb (AQI 300). EPA continues above that with 1-hour values
// (405-604 ppb for 301-500). With one input value the last bracket bridges 201-604 ppb.

export const AQI_CATEGORIES = [
  { max: 50, name: 'Good' },
  { max: 100, name: 'Moderate' },
  { max: 150, name: 'Unhealthy for Sensitive Groups' },
  { max: 200, name: 'Unhealthy' },
  { max: 300, name: 'Very Unhealthy' },
  { max: 500, name: 'Hazardous' },
];

export const BREAKPOINTS = {
  pm25: [[0, 9, 0, 50], [9.1, 35.4, 51, 100], [35.5, 55.4, 101, 150], [55.5, 125.4, 151, 200], [125.5, 225.4, 201, 300], [225.5, 325.4, 301, 500]],
  pm10: [[0, 54, 0, 50], [55, 154, 51, 100], [155, 254, 101, 150], [255, 354, 151, 200], [355, 424, 201, 300], [425, 604, 301, 500]],
  no2: [[0, 53, 0, 50], [54, 100, 51, 100], [101, 360, 101, 150], [361, 649, 151, 200], [650, 1249, 201, 300], [1250, 2049, 301, 500]],
  o3: [[0, 54, 0, 50], [55, 70, 51, 100], [71, 85, 101, 150], [86, 105, 151, 200], [106, 200, 201, 300], [201, 604, 301, 500]],
};

const UG_PER_PPB = { no2: 1.88, o3: 1.96 };
/** Decimal places kept when truncating the concentration. */
const DECIMALS = { pm25: 1, pm10: 0, no2: 0, o3: 0 };

export function aqiCategory(aqi) {
  for (const c of AQI_CATEGORIES) if (aqi <= c.max) return c.name;
  return 'Hazardous';
}

/** Sub-index for one pollutant (ug/m3 in). Returns null for missing/invalid input. */
export function subIndex(pollutant, ugm3) {
  if (!Object.hasOwn(BREAKPOINTS, pollutant)) throw new RangeError(`unknown pollutant: ${pollutant}`);
  if (ugm3 === null || ugm3 === undefined || ugm3 === '' || typeof ugm3 === 'boolean') return null;
  const v = Number(ugm3);
  if (!Number.isFinite(v) || v < 0) return null;
  const scale = 10 ** DECIMALS[pollutant];
  // The small epsilon keeps 35.4 from becoming 35.3 through binary rounding
  const c = Math.floor((Object.hasOwn(UG_PER_PPB, pollutant) ? v / UG_PER_PPB[pollutant] : v) * scale + 1e-9) / scale;
  for (const [lo, hi, ilo, ihi] of BREAKPOINTS[pollutant]) {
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
