/**
 * Open Environmental Sensors - Dark-Instrument Explorer
 * Monospace / Telemetry HUD Architecture
 * Zero CDN dependencies
 */

(() => {
  'use strict';

  // State Management
  const state = {
    mode: 'seed', // 'seed' | 'live'
    seedSensors: [],
    activeSensors: [],
    filteredSensors: [],
    selectedSensorId: null,
    activeDomain: 'all', // 'all' | 'air' | 'river' | 'radiation'
    searchQuery: '',
    targetCoords: { lat: 52.52, lng: 13.405 }, // Default: Berlin
    activePreset: 'world',
    activeSnippetTab: 'node'
  };

  // Map view in equirectangular degrees: x = lng + 180, y = 90 - lat.
  // The height follows the aspect ratio of the map box, so the world is never distorted.
  const WORLD_W = 360;
  const WORLD_H = 180;
  const MIN_VIEW_W = 1;
  const view = { x: 0, y: 0, w: WORLD_W };

  // AQI-BEGIN (same tables and rounding as src/aqi.mjs, checked by test/consistency.test.mjs)
  // US EPA AQI formula for PM2.5 and PM10. Applied to a single reading it is an indication only.
  const AQI_TABLES = {
    pm25: { decimals: 1, steps: [[0, 9, 0, 50], [9.1, 35.4, 51, 100], [35.5, 55.4, 101, 150], [55.5, 125.4, 151, 200], [125.5, 225.4, 201, 300], [225.5, 325.4, 301, 500]] },
    pm10: { decimals: 0, steps: [[0, 54, 0, 50], [55, 154, 51, 100], [155, 254, 101, 150], [255, 354, 151, 200], [355, 424, 201, 300], [425, 604, 301, 500]] }
  };
  const AQI_LEVELS = [
    { max: 50, name: 'Good', color: '#10b981' },
    { max: 100, name: 'Moderate', color: '#eab308' },
    { max: 150, name: 'Unhealthy for Sensitive Groups', color: '#f97316' },
    { max: 200, name: 'Unhealthy', color: '#ef4444' },
    { max: 300, name: 'Very Unhealthy', color: '#a855f7' },
    { max: 500, name: 'Hazardous', color: '#7e22ce' }
  ];

  function aqiSubIndex(pollutant, value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    const { decimals, steps } = AQI_TABLES[pollutant];
    const scale = 10 ** decimals;
    const c = Math.floor(value * scale + 1e-9) / scale;
    for (const [lo, hi, ilo, ihi] of steps) {
      if (c <= hi) return Math.round(((ihi - ilo) / (hi - lo)) * (c - lo) + ilo);
    }
    return 500;
  }

  function aqiLevel(aqi) {
    return AQI_LEVELS.find((l) => aqi <= l.max) || AQI_LEVELS[AQI_LEVELS.length - 1];
  }

  function computeAQI(readings) {
    let aqi = null;
    let dominant = null;
    for (const k of ['pm25', 'pm10']) {
      const sub = aqiSubIndex(k, readings ? readings[k] : null);
      if (sub !== null && (aqi === null || sub > aqi)) { aqi = sub; dominant = k; }
    }
    if (aqi === null) return { aqi: null, category: 'Unrated', dominant: null, color: '#06b6d4' };
    const level = aqiLevel(aqi);
    return { aqi, category: level.name, dominant, color: level.color };
  }
  // AQI-END

  // Same station ids as the engine (src/index.mjs)
  function slugify(text) {
    return String(text ?? '')
      .toLowerCase()
      .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'unknown';
  }

  function finiteNum(value) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && value.trim() !== '') return Number(value);
    return NaN;
  }

  function onGlobe(lat, lng) {
    return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
  }

  function roundTo(value, decimals) {
    return Math.round(value * 10 ** decimals) / 10 ** decimals;
  }

  function getAirMarkerColor(sensor) {
    if (typeof sensor.aqi === 'number') return aqiLevel(sensor.aqi).color;
    return computeAQI(sensor.readings).color;
  }

  function getSensorColor(sensor) {
    if (sensor.domain === 'air') return getAirMarkerColor(sensor);
    if (sensor.domain === 'river') return '#38bdf8';
    if (sensor.domain === 'radiation') return '#f59e0b';
    return '#94a3b8';
  }

  // Haversine distance in km
  function haversineDistanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371.0088; // km, same mean radius as the engine
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  // Equirectangular Projection helpers:
  // x = lng + 180, y = 90 - lat
  function projX(lng) {
    return lng + 180;
  }
  function projY(lat) {
    return 90 - lat;
  }
  function unprojLng(x) {
    return x - 180;
  }
  function unprojLat(y) {
    return 90 - y;
  }

  function formatLatLng(lat, lng) {
    return `${Math.abs(lat).toFixed(2)}°${lat < 0 ? 'S' : 'N'}, ${Math.abs(lng).toFixed(2)}°${lng < 0 ? 'W' : 'E'}`;
  }

  // Normalization for WSV Pegelonline REST API stations
  function normalizePegelonlineStation(st) {
    const lat = finiteNum(st?.latitude);
    const lng = finiteNum(st?.longitude);
    if (!onGlobe(lat, lng)) return null;
    let levelCm = null;
    let dischargeM3s = null;
    let measuredAt = null;
    for (const ts of Array.isArray(st.timeseries) ? st.timeseries : []) {
      const kind = String(ts?.shortname ?? '').toUpperCase();
      const value = ts?.currentMeasurement?.value;
      const time = ts?.currentMeasurement?.timestamp || null;
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      if (kind === 'W') { levelCm = roundTo(value, 1); if (time) measuredAt = time; }
      if (kind === 'Q') { dischargeM3s = roundTo(value, 2); if (!measuredAt && time) measuredAt = time; }
    }
    if (levelCm === null && dischargeM3s === null) return null;

    return {
      id: `pegelonline-wsv:${slugify(st.shortname || st.longname || st.number || st.uuid)}`,
      upstreamId: st.uuid,
      domain: 'river',
      name: String(st.longname || st.shortname || st.number || st.uuid),
      water: st.water?.longname || st.water?.shortname || '',
      lat,
      lng,
      country: 'DE',
      source: 'pegelonline-wsv',
      license: 'DL-DE->Zero-2.0',
      officialUrl: 'https://www.pegelonline.wsv.de/',
      riverKm: typeof st.km === 'number' ? st.km : null,
      measuredAt,
      readings: { levelCm, dischargeM3s }
    };
  }

  // DOM Elements cache
  const el = {};

  function initDOMElements() {
    el.statusBadge = document.getElementById('statusBadge');
    el.statusText = document.getElementById('statusText');
    el.btnSyncLive = document.getElementById('btnSyncLive');
    el.btnResetSeed = document.getElementById('btnResetSeed');
    el.statTotal = document.getElementById('statTotal');
    el.chipAllCount = document.getElementById('chipAllCount');
    el.chipAirCount = document.getElementById('chipAirCount');
    el.chipRiverCount = document.getElementById('chipRiverCount');
    el.chipRadCount = document.getElementById('chipRadCount');
    el.filterChips = document.querySelectorAll('.chip[data-domain]');
    el.searchInput = document.getElementById('searchInput');
    el.coordLat = document.getElementById('coordLat');
    el.coordLng = document.getElementById('coordLng');
    el.btnFindNearest = document.getElementById('btnFindNearest');
    el.btnGps = document.getElementById('btnGps');
    el.nearestList = document.getElementById('nearestList');
    el.detailContainer = document.getElementById('detailContainer');
    el.mapSvg = document.getElementById('mapSvg');
    el.mapMarkersGroup = document.getElementById('mapMarkersGroup');
    el.targetPinGroup = document.getElementById('targetPinGroup');
    el.mapTooltip = document.getElementById('mapTooltip');
    el.crosshairCoords = document.getElementById('crosshairCoords');
    el.btnZoomIn = document.getElementById('btnZoomIn');
    el.btnZoomOut = document.getElementById('btnZoomOut');
    el.mapHint = document.getElementById('mapHint');
    el.btnPresetWorld = document.getElementById('btnPresetWorld');
    el.btnPresetEurope = document.getElementById('btnPresetEurope');
    el.btnPresetUS = document.getElementById('btnPresetUS');
    el.snippetCode = document.getElementById('snippetCode');
    el.btnCopySnippet = document.getElementById('btnCopySnippet');
    el.snippetTabs = document.querySelectorAll('.snippet-tab');
  }

  // Load Seed JSON
  async function loadSeedData() {
    try {
      const resp = await fetch('seed.json');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      state.seedSensors = Array.isArray(data.sensors) ? data.sensors : [];
      state.seedDate = data.generated;
      state.activeSensors = [...state.seedSensors];
      state.mode = 'seed';
      updateStatusBadge('seed', snapshotLabel());
      applyFilters();
      if (state.filteredSensors.length > 0) {
        selectSensor(nearestSensorId());
      }
    } catch (err) {
      console.error('Failed to load seed.json:', err);
      updateStatusBadge('seed', 'SEED LOAD ERROR');
    }
  }

  // Live sources, all queried straight from the visitor's browser and only after a click.
  // Air sensors are dense, so they are asked for a smaller circle than gauges and probes.
  const LIVE_RADIUS_KM = 50;
  const LIVE_AIR_RADIUS_KM = 25;

  function normalizeAirRows(rows) {
    const byId = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      const loc = row?.location;
      const lat = finiteNum(loc?.latitude);
      const lng = finiteNum(loc?.longitude);
      if (!loc || Number(loc.indoor) === 1 || !onGlobe(lat, lng) || (lat === 0 && lng === 0)) continue;
      const sid = String(row.sensor?.id ?? loc.id ?? '').trim();
      if (!sid) continue;
      const id = `sensor-community:${sid}`;
      const readings = { pm25: byId.get(id)?.readings.pm25 ?? null, pm10: byId.get(id)?.readings.pm10 ?? null, no2: null, o3: null };
      let found = false;
      for (const v of row.sensordatavalues || []) {
        const n = finiteNum(v?.value);
        if (!Number.isFinite(n) || n < 0 || n > 2000) continue;
        if (v.value_type === 'P1') { readings.pm10 = roundTo(n, 1); found = true; }
        if (v.value_type === 'P2') { readings.pm25 = roundTo(n, 1); found = true; }
      }
      if (!found) continue;
      const time = String(row.timestamp || '').replace(' ', 'T');
      const aqi = computeAQI(readings);
      byId.set(id, {
        id, domain: 'air', name: `Sensor.Community #${sid}`, lat, lng,
        country: String(loc.country || '').toUpperCase(), source: 'sensor-community', license: 'ODbL/Open Data',
        officialUrl: 'https://sensor.community/en/', stationType: row.sensor?.sensor_type?.name || '',
        measuredAt: time ? (time.endsWith('Z') ? time : `${time}Z`) : null, readings,
        aqi: aqi.aqi, aqiCategory: aqi.aqi === null ? null : aqi.category, aqiDominant: aqi.dominant
      });
    }
    return [...byId.values()];
  }

  function normalizeOdlFeatures(data) {
    const byId = new Map();
    for (const f of Array.isArray(data?.features) ? data.features : []) {
      const coords = f?.geometry?.coordinates || [];
      const lng = finiteNum(coords[0]);
      const lat = finiteNum(coords[1]);
      const p = f?.properties || {};
      const dose = typeof p.value === 'number' ? p.value : NaN;
      if (!onGlobe(lat, lng) || !(dose > 0)) continue;
      // site_status: 1 in operation, 2 defective, 3 test operation
      if (p.site_status != null && Number(p.site_status) !== 1) continue;
      const id = `bfs-odl:${slugify(p.name || p.id || p.kenn || f.id)}`;
      byId.set(id, {
        id, upstreamId: String(p.id || p.kenn || ''), domain: 'radiation', name: String(p.name || p.id || p.kenn), lat, lng,
        country: 'DE', source: 'bfs-odl', license: 'DL-DE->BY-2.0', officialUrl: 'https://odlinfo.bfs.de/',
        measuredAt: p.end_measure || p.start_measure || null, readings: { doseUsvH: roundTo(dose, 3) }
      });
    }
    return [...byId.values()];
  }

  const LIVE_SOURCES = [
    {
      name: 'air',
      radiusKm: LIVE_AIR_RADIUS_KM,
      url: (lat, lng) => `https://data.sensor.community/airrohr/v1/filter/area=${lat},${lng},${LIVE_AIR_RADIUS_KM}`,
      parse: normalizeAirRows
    },
    {
      name: 'rivers',
      radiusKm: LIVE_RADIUS_KM,
      url: (lat, lng) => `https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?latitude=${lat}&longitude=${lng}&radius=${LIVE_RADIUS_KM}&includeTimeseries=true&includeCurrentMeasurement=true`,
      parse: (rows) => (Array.isArray(rows) ? rows : []).map(normalizePegelonlineStation).filter(Boolean)
    },
    {
      name: 'radiation',
      radiusKm: LIVE_RADIUS_KM,
      url: (lat, lng) => {
        const dLat = LIVE_RADIUS_KM / 111;
        const dLng = dLat / Math.max(0.2, Math.cos(lat * Math.PI / 180));
        const box = [lng - dLng, lat - dLat, lng + dLng, lat + dLat].map((n) => n.toFixed(3)).join(',');
        return `https://www.imis.bfs.de/ogc/opendata/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=opendata:odlinfo_odl_1h_latest&outputFormat=application/json&maxFeatures=400&BBOX=${box}`;
      },
      parse: normalizeOdlFeatures
    }
  ];

  let liveRun = 0;

  // Loads all three domains around the target. Live and stored values are never mixed.
  async function syncLive() {
    const run = ++liveRun;
    const { lat, lng } = state.targetCoords;
    if (el.btnSyncLive) el.btnSyncLive.disabled = true;
    updateStatusBadge(state.mode, `LOADING LIVE DATA AROUND ${formatLatLng(lat, lng)} ...`);

    const results = await Promise.all(LIVE_SOURCES.map(async (src) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const resp = await fetch(src.url(lat, lng), { signal: controller.signal, referrerPolicy: 'no-referrer', credentials: 'omit' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        // A box or an upstream filter can reach further than the circle: keep what is inside it
        const inReach = src.parse(await resp.json()).filter((x) => haversineDistanceKm(lat, lng, x.lat, x.lng) <= src.radiusKm);
        return { name: src.name, sensors: inReach };
      } catch (err) {
        console.warn(`Live source "${src.name}" failed:`, err);
        return { name: src.name, sensors: [], failed: true };
      } finally {
        clearTimeout(timer);
      }
    }));
    if (run !== liveRun) return; // the target moved on meanwhile
    if (el.btnSyncLive) el.btnSyncLive.disabled = false;

    const failed = results.filter((r) => r.failed).map((r) => r.name);
    const problem = failed.length ? ` - NO ANSWER: ${failed.join(', ').toUpperCase()}` : '';
    const sensors = results.flatMap((r) => r.sensors);
    if (failed.length === LIVE_SOURCES.length) {
      resetToSeedSnapshot();
      updateStatusBadge('seed', 'LIVE SOURCES NOT RESPONDING, SHOWING STORED SNAPSHOT');
      return;
    }
    state.activeSensors = sensors;
    state.mode = 'live';
    const reach = `AIR WITHIN ${LIVE_AIR_RADIUS_KM} KM, RIVERS AND RADIATION WITHIN ${LIVE_RADIUS_KM} KM`;
    updateStatusBadge('live', sensors.length
      ? `LIVE: ${sensors.length} STATIONS (${reach})${problem}`
      : `NO LIVE STATION (${reach})${problem}`);
    if (el.btnResetSeed) el.btnResetSeed.style.display = 'inline-flex';
    state.selectedSensorId = null;
    applyFilters();
    if (sensors.length) focusTarget();
  }

  // Bring the live stations into view, they all sit close to the target
  function focusTarget() {
    const box = mapBox();
    // Fit the search circle into the shorter side of the map
    const span = 2.3 * LIVE_RADIUS_KM / 111;
    const lngSpan = span / Math.max(0.2, Math.cos(state.targetCoords.lat * Math.PI / 180));
    view.w = Math.max(MIN_VIEW_W, lngSpan, span * box.width / box.height);
    const h = view.w * box.height / box.width;
    view.x = projX(state.targetCoords.lng) - view.w / 2;
    view.y = projY(state.targetCoords.lat) - h / 2;
    markPreset(null);
    applyView();
  }

  function nearestSensorId() {
    const { lat, lng } = state.targetCoords;
    let best = null;
    let bestDist = Infinity;
    for (const s of state.filteredSensors) {
      const d = haversineDistanceKm(lat, lng, s.lat, s.lng);
      if (d < bestDist) { best = s.id; bestDist = d; }
    }
    return best;
  }

  function resetToSeedSnapshot() {
    liveRun++; // drop a live answer that is still on its way
    if (el.btnSyncLive) el.btnSyncLive.disabled = false;
    state.selectedSensorId = null;
    state.activeSensors = [...state.seedSensors];
    state.mode = 'seed';
    updateStatusBadge('seed', snapshotLabel());
    if (el.btnResetSeed) el.btnResetSeed.style.display = 'none';
    applyFilters();
  }

  // A snapshot is not a current reading: always say from when it is
  function snapshotLabel() {
    const day = String(state.seedDate || '').slice(0, 10);
    return `STORED SNAPSHOT${day ? ` FROM ${day}` : ''} (${state.seedSensors.length} STATIONS)`;
  }

  function updateStatusBadge(mode, text) {
    if (!el.statusBadge || !el.statusText) return;
    el.statusBadge.className = `status-badge ${mode}`;
    el.statusText.textContent = text;
  }

  // Filter application
  function applyFilters() {
    const q = (state.searchQuery || '').trim().toLowerCase();
    const d = state.activeDomain;

    state.filteredSensors = state.activeSensors.filter(s => {
      // Domain filter
      if (d !== 'all' && s.domain !== d) return false;

      // Text query
      if (q) {
        const name = (s.name || '').toLowerCase();
        const id = (s.id || '').toLowerCase();
        const country = (s.country || '').toLowerCase();
        const water = (s.water || '').toLowerCase();
        const source = (s.source || '').toLowerCase();
        const match = name.includes(q) || id.includes(q) || country.includes(q) || water.includes(q) || source.includes(q);
        if (!match) return false;
      }
      return true;
    });

    updateCounts();
    renderMapMarkers();
    renderNearestList();

    // If currently selected sensor is no longer in filtered list, select first available
    if (state.selectedSensorId) {
      const stillExists = state.filteredSensors.some(s => s.id === state.selectedSensorId);
      if (!stillExists) {
        if (state.filteredSensors.length > 0) {
          selectSensor(nearestSensorId());
        } else {
          renderEmptyDetailCard();
        }
      } else {
        renderDetailCard(getSensorById(state.selectedSensorId));
      }
    } else if (state.filteredSensors.length > 0) {
      selectSensor(nearestSensorId());
    } else {
      renderEmptyDetailCard();
    }
  }

  function updateCounts() {
    const total = state.activeSensors.length;
    let air = 0, river = 0, rad = 0;
    for (const s of state.activeSensors) {
      if (s.domain === 'air') air++;
      else if (s.domain === 'river') river++;
      else if (s.domain === 'radiation') rad++;
    }

    if (el.statTotal) el.statTotal.textContent = total;
    if (el.chipAllCount) el.chipAllCount.textContent = `(${total})`;
    if (el.chipAirCount) el.chipAirCount.textContent = `(${air})`;
    if (el.chipRiverCount) el.chipRiverCount.textContent = `(${river})`;
    if (el.chipRadCount) el.chipRadCount.textContent = `(${rad})`;
  }

  function getSensorById(id) {
    return state.activeSensors.find(s => s.id === id);
  }

  function selectSensor(id) {
    state.selectedSensorId = id;
    const sensor = getSensorById(id);
    if (!sensor) return;

    // Update markers selection styling
    if (el.mapMarkersGroup) {
      const markers = el.mapMarkersGroup.querySelectorAll('.map-sensor-marker');
      markers.forEach(m => {
        m.classList.toggle('selected', m.getAttribute('data-id') === id);
      });
    }

    sizeMarkers();

    // Update nearest list active class
    if (el.nearestList) {
      const items = el.nearestList.querySelectorAll('.nearest-item');
      items.forEach(it => {
        if (it.getAttribute('data-id') === id) {
          it.classList.add('active');
        } else {
          it.classList.remove('active');
        }
      });
    }

    renderDetailCard(sensor);
  }

  // SVG Map Rendering
  function buildMapBackground() {
    if (!el.mapSvg) return;

    // Graticules
    const graticules = document.getElementById('graticulesGroup');
    if (graticules && graticules.children.length === 0) {
      let lines = '';
      // Latitudes every 30 deg (y = 30, 60, 90, 120, 150)
      for (let lat = -60; lat <= 60; lat += 30) {
        const y = projY(lat);
        const isEquator = lat === 0;
        lines += `<line x1="0" y1="${y}" x2="360" y2="${y}" stroke="${isEquator ? '#223249' : '#111928'}" stroke-width="${isEquator ? 1.2 : 0.6}" vector-effect="non-scaling-stroke" stroke-dasharray="${isEquator ? 'none' : '2,3'}" />`;
      }
      // Longitudes every 30 deg (x = 30 to 330)
      for (let lng = -150; lng <= 150; lng += 30) {
        const x = projX(lng);
        const isPrime = lng === 0;
        lines += `<line x1="${x}" y1="0" x2="${x}" y2="180" stroke="${isPrime ? '#223249' : '#111928'}" stroke-width="${isPrime ? 1.2 : 0.6}" vector-effect="non-scaling-stroke" stroke-dasharray="${isPrime ? 'none' : '2,3'}" />`;
      }
      graticules.innerHTML = lines;
    }

    // Land outlines (Natural Earth, public domain)
    const land = document.getElementById('continentsPath');
    if (land) {
      fetch('land.json')
        .then((resp) => (resp.ok ? resp.json() : Promise.reject(new Error(`HTTP ${resp.status}`))))
        .then((data) => land.setAttribute('d', data.d))
        .catch((err) => console.error('Failed to load land.json:', err));
    }
  }

  // Map view: size, clamp, zoom
  function mapBox() {
    return el.mapSvg.getBoundingClientRect();
  }

  function applyView() {
    const box = mapBox();
    if (!box.width || !box.height) return;
    const ratio = box.height / box.width;
    view.w = Math.max(MIN_VIEW_W, Math.min(view.w, WORLD_W, WORLD_H / ratio));
    const h = view.w * ratio;
    view.x = Math.max(0, Math.min(WORLD_W - view.w, view.x));
    view.y = Math.max(0, Math.min(WORLD_H - h, view.y));
    el.mapSvg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${h}`);
    sizeMarkers();
    updateTargetPin();
  }

  // Screen position (client pixels) to map degrees, valid for every zoom level
  function clientToMap(clientX, clientY) {
    const box = mapBox();
    const unit = view.w / box.width;
    return { x: view.x + (clientX - box.left) * unit, y: view.y + (clientY - box.top) * unit };
  }

  function zoomAt(clientX, clientY, factor) {
    const box = mapBox();
    const before = clientToMap(clientX, clientY);
    const maxW = Math.min(WORLD_W, WORLD_H * box.width / box.height);
    view.w = Math.max(MIN_VIEW_W, Math.min(maxW, view.w / factor));
    const unit = view.w / box.width;
    view.x = before.x - (clientX - box.left) * unit;
    view.y = before.y - (clientY - box.top) * unit;
    markPreset(null);
    applyView();
  }

  function zoomCenter(factor) {
    const box = mapBox();
    zoomAt(box.left + box.width / 2, box.top + box.height / 2, factor);
  }

  // Markers keep the same size on screen at every zoom level
  function sizeMarkers() {
    if (!el.mapMarkersGroup) return;
    const unit = view.w / (mapBox().width || WORLD_W);
    el.mapMarkersGroup.querySelectorAll('.map-sensor-marker').forEach((m) => {
      const selected = m.classList.contains('selected');
      m.setAttribute('r', (selected ? 7 : 4.2) * unit);
      m.setAttribute('stroke-width', (selected ? 2.2 : 1) * unit);
      m.setAttribute('stroke', selected ? '#ffffff' : '#07090e');
    });
  }

  // Closest marker within reach of a pointer or fingertip
  function markerNear(clientX, clientY, reachPx) {
    const at = clientToMap(clientX, clientY);
    const reach = reachPx * view.w / mapBox().width;
    let best = null;
    let bestDist = reach;
    for (const s of state.filteredSensors) {
      const dist = Math.hypot(projX(s.lng) - at.x, projY(s.lat) - at.y);
      if (dist <= bestDist) { best = s; bestDist = dist; }
    }
    return best;
  }

  function setTarget(lat, lng) {
    state.targetCoords = { lat: Number(lat.toFixed(4)), lng: Number(lng.toFixed(4)) };
    if (el.coordLat) el.coordLat.value = state.targetCoords.lat;
    if (el.coordLng) el.coordLng.value = state.targetCoords.lng;
    updateTargetPin();
    renderNearestList();
    if (state.selectedSensorId) renderDetailCard(getSensorById(state.selectedSensorId));
    if (state.mode === 'live') syncLive();
  }

  function renderMapMarkers() {
    if (!el.mapMarkersGroup) return;

    let html = '';
    for (const s of state.filteredSensors) {
      if (typeof s.lat !== 'number' || typeof s.lng !== 'number') continue;
      const x = projX(s.lng).toFixed(2);
      const y = projY(s.lat).toFixed(2);
      const color = getSensorColor(s);
      const isSelected = s.id === state.selectedSensorId;

      html += `<circle class="map-sensor-marker ${isSelected ? 'selected' : ''}" data-id="${escapeHTML(s.id)}" cx="${x}" cy="${y}" fill="${color}" cursor="pointer" />`;
    }

    el.mapMarkersGroup.innerHTML = html;
    sizeMarkers();
    updateTargetPin();
  }

  function updateTargetPin() {
    if (!el.targetPinGroup) return;
    const { lat, lng } = state.targetCoords;
    if (typeof lat !== 'number' || typeof lng !== 'number') {
      el.targetPinGroup.innerHTML = '';
      return;
    }
    const x = projX(lng);
    const y = projY(lat);

    // Crosshair target reticle
    el.targetPinGroup.innerHTML = `
      <g transform="translate(${x}, ${y}) scale(${view.w / (mapBox().width || WORLD_W) * 2.6})" pointer-events="none">
        <circle r="4" fill="none" stroke="#f43f5e" stroke-width="0.7" opacity="0.9" />
        <line x1="-7" y1="0" x2="7" y2="0" stroke="#f43f5e" stroke-width="0.5" />
        <line x1="0" y1="-7" x2="0" y2="7" stroke="#f43f5e" stroke-width="0.5" />
      </g>
    `;
  }

  // Nearest Sensor Calculations
  function renderNearestList() {
    if (!el.nearestList) return;
    const { lat, lng } = state.targetCoords;

    if (state.filteredSensors.length === 0) {
      el.nearestList.innerHTML = '<div style="padding:12px;color:#64748b;font-size:11px;">No sensors match the current filter.</div>';
      return;
    }

    // Calculate distances
    const listWithDist = state.filteredSensors.map(s => {
      const dist = haversineDistanceKm(lat, lng, s.lat, s.lng);
      return { sensor: s, dist };
    });

    listWithDist.sort((a, b) => a.dist - b.dist);
    const topNearest = listWithDist.slice(0, 8);

    let html = '';
    for (const item of topNearest) {
      const s = item.sensor;
      const distStr = item.dist < 10 ? item.dist.toFixed(1) : Math.round(item.dist);
      const isSelected = s.id === state.selectedSensorId;
      const color = getSensorColor(s);

      // Key reading display
      let metricStr = '';
      if (s.domain === 'air') {
        const aqi = s.aqi ?? computeAQI(s.readings).aqi;
        metricStr = aqi != null ? `AQI ${aqi}` : `${show(s.readings?.pm25)} µg PM2.5`;
      } else if (s.domain === 'river') {
        metricStr = s.readings?.levelCm != null ? `${s.readings.levelCm} cm` : `${show(s.readings?.dischargeM3s)} m³/s`;
      } else if (s.domain === 'radiation') {
        metricStr = `${show(s.readings?.doseUsvH)} µSv/h`;
      }

      html += `
        <div class="nearest-item ${isSelected ? 'active' : ''}" role="button" tabindex="0" data-id="${escapeHTML(s.id)}">
          <div class="nearest-dist">${distStr} km</div>
          <div class="nearest-info">
            <div class="nearest-title">${escapeHTML(s.name)}</div>
            <div class="nearest-meta">
              <span style="color:${color};font-weight:700;">● ${s.domain.toUpperCase()}</span>
              <span>${escapeHTML(s.country || '')}</span>
              <span style="color:#cbd5e1;">${metricStr}</span>
            </div>
          </div>
        </div>
      `;
    }

    el.nearestList.innerHTML = html;
  }

  // Detail Card Renderer
  function renderDetailCard(s) {
    if (!el.detailContainer) return;
    if (!s) {
      renderEmptyDetailCard();
      return;
    }

    const { lat, lng } = state.targetCoords;
    const dist = (typeof s.lat === 'number' && typeof s.lng === 'number')
      ? haversineDistanceKm(lat, lng, s.lat, s.lng).toFixed(1)
      : null;

    let readingsHtml = '';

    if (s.domain === 'air') {
      const aqiInfo = s.aqi != null ? { aqi: s.aqi, category: s.aqiCategory || aqiLevel(s.aqi).name, color: getAirMarkerColor(s) } : computeAQI(s.readings);
      readingsHtml = `
        <div class="aqi-banner" style="border-left: 4px solid ${aqiInfo.color}">
          <div>
            <div style="font-size:10px;text-transform:uppercase;color:#94a3b8;font-weight:700;">US EPA AQI formula, current reading</div>
            <div class="aqi-score-box">
              <div class="aqi-score" style="color:${aqiInfo.color}">${aqiInfo.aqi ?? '–'}</div>
              <div class="aqi-badge" style="background:${aqiInfo.color}22;color:${aqiInfo.color};border:1px solid ${aqiInfo.color}55">${escapeHTML(aqiInfo.category)}</div>
            </div>
          </div>
          <div style="text-align:right;font-size:11px;color:#94a3b8;">
            ${s.aqiDominant ? `Dominant: <strong style="color:#fff">${escapeHTML(s.aqiDominant.toUpperCase())}</strong>` : ''}
            <div>${s.stationType ? `Type: <span style="color:#cbd5e1">${escapeHTML(s.stationType)}</span>` : ''}</div>
          </div>
        </div>

        <div class="telemetry-grid">
          <div class="telemetry-tile">
            <span class="tile-label">PM2.5</span>
            <span class="tile-value">${show(s.readings?.pm25)}</span>
            <span class="tile-unit">µg/m³ fine particles</span>
          </div>
          <div class="telemetry-tile">
            <span class="tile-label">PM10</span>
            <span class="tile-value">${show(s.readings?.pm10)}</span>
            <span class="tile-unit">µg/m³ coarse dust</span>
          </div>
          <div class="telemetry-tile">
            <span class="tile-label">NO2</span>
            <span class="tile-value">${show(s.readings?.no2)}</span>
            <span class="tile-unit">µg/m³ nitrogen dioxide</span>
          </div>
          <div class="telemetry-tile">
            <span class="tile-label">O3 (Ozone)</span>
            <span class="tile-value">${show(s.readings?.o3)}</span>
            <span class="tile-unit">µg/m³ ground ozone</span>
          </div>
        </div>
      `;
    } else if (s.domain === 'river') {
      const levelCm = s.readings?.levelCm;
      const discharge = s.readings?.dischargeM3s;
      readingsHtml = `
        <div class="telemetry-grid">
          <div class="telemetry-tile" style="border-left: 3px solid #38bdf8;">
            <span class="tile-label">Water Level (W)</span>
            <span class="tile-value" style="color:#38bdf8">${show(levelCm)} <span style="font-size:12px;font-weight:400;color:#94a3b8">cm</span></span>
            <span class="tile-unit">${levelCm != null ? (levelCm / 100).toFixed(2) + ' meters' : 'Station measurement'}</span>
          </div>
          <div class="telemetry-tile" style="border-left: 3px solid #0284c7;">
            <span class="tile-label">Discharge (Q)</span>
            <span class="tile-value">${show(discharge)} <span style="font-size:12px;font-weight:400;color:#94a3b8">m³/s</span></span>
            <span class="tile-unit">Volume flow rate</span>
          </div>
          <div class="telemetry-tile">
            <span class="tile-label">Water Body</span>
            <span class="tile-value" style="font-size:14px">${escapeHTML(s.water || 'River')}</span>
            <span class="tile-unit">${s.riverKm !== null && s.riverKm !== undefined ? 'River km: ' + s.riverKm : 'Basin'}</span>
          </div>
        </div>
      `;
    } else if (s.domain === 'radiation') {
      const dose = s.readings?.doseUsvH;
      const isTypical = dose != null && dose >= 0.05 && dose <= 0.20;
      readingsHtml = `
        <div class="radiation-status-card">
          <div class="radiation-status-header">
            <span class="radiation-headline">Ambient Gamma Dose Rate (ODL)</span>
            <span style="font-size:10px;font-weight:700;padding:2px 6px;border-radius:3px;background:${isTypical ? '#065f46' : '#92400e'};color:#fff">
              ${isTypical ? 'WITHIN TYPICAL RANGE' : 'OUTSIDE TYPICAL RANGE'}
            </span>
          </div>
          <div style="display:flex;align-items:baseline;gap:8px;margin:4px 0;">
            <span style="font-size:32px;font-weight:800;color:#f59e0b">${show(dose)}</span>
            <span style="font-size:14px;color:#cbd5e1;font-weight:600">µSv/h</span>
          </div>
          <div class="radiation-desc">
            Natural background in Germany is typically 0.05 – 0.20 µSv/h, depending on the ground and the altitude. Rain can raise a reading for a few hours. A value outside this range is not an alarm: the official assessment is on odlinfo.bfs.de.
          </div>
        </div>
      `;
    }

    el.detailContainer.innerHTML = `
      <div class="detail-header">
        <div class="detail-topline">
          <span class="badge-domain ${s.domain}">● ${s.domain.toUpperCase()}</span>
          <span style="font-size:11px;color:#64748b;font-weight:600">${dist ? dist + ' km from target' : ''}</span>
        </div>
        <h2 class="station-name">${escapeHTML(s.name)}</h2>
        <div class="station-meta-tags" style="margin-top: 6px;">
          <span class="meta-tag"><strong>ID:</strong> ${escapeHTML(s.id)}</span>
          <span class="meta-tag"><strong>LAT:</strong> ${s.lat.toFixed(4)}</span>
          <span class="meta-tag"><strong>LNG:</strong> ${s.lng.toFixed(4)}</span>
          <span class="meta-tag"><strong>COUNTRY:</strong> ${escapeHTML(s.country || '–')}</span>
          ${s.measuredAt ? `<span class="meta-tag"><strong>MEASURED:</strong> ${escapeHTML(formatTimestamp(s.measuredAt))}</span>` : ''}
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:10px;">
        ${readingsHtml}
      </div>

      <div class="detail-footer-links">
        <div>
          <span style="color:#64748b">Source:</span> <strong style="color:#cbd5e1">${escapeHTML(s.source)}</strong>
          <span style="color:#475569;margin:0 4px">•</span>
          <span style="color:#64748b">License:</span> <strong style="color:#cbd5e1">${escapeHTML(s.license)}</strong>
        </div>
        <div>
          ${s.officialUrl ? `<a href="${escapeHTML(s.officialUrl)}" target="_blank" rel="noopener noreferrer" class="official-link">Official Portal ↗</a>` : ''}
        </div>
      </div>
    `;
  }

  function renderEmptyDetailCard() {
    if (!el.detailContainer) return;
    el.detailContainer.innerHTML = `
      <div style="padding:24px;text-align:center;color:#64748b;font-size:12px;">
        <div style="font-size:24px;margin-bottom:8px;">📡</div>
        <div style="font-weight:600;color:#94a3b8;margin-bottom:4px;">No Station Selected</div>
        <div>Select any sensor dot on the radar map or click an entry in the nearest list.</div>
      </div>
    `;
  }

  // Snippets Generator
  const SNIPPETS = {
    node: `// Node.js ESM - Install: npm install github:Shadojus/open-env-sensors
import { createEnvSensors, sensorsNear, computeAqi } from '@shadojus/open-env-sensors';

const nearest = await sensorsNear(52.5200, 13.4050, {
  domain: 'air',
  radiusKm: 50,
  limit: 5
});
console.log(nearest, computeAqi(12.4, 28.0, 19.0, 44.0));`,

    cli: `# Terminal CLI - zero install with npx
npx github:Shadojus/open-env-sensors near 52.52 13.405 --limit 5
npx github:Shadojus/open-env-sensors near 50.937 6.963 --domain river --live
npx github:Shadojus/open-env-sensors aqi --pm25 14.2 --pm10 28.0`,

    rest: `# REST API Endpoint (open-env-sensors serve --port 8787)
curl -s "http://localhost:8787/v1/sensors/near?lat=52.52&lng=13.405&limit=5"
curl -s "http://localhost:8787/v1/air/near?lat=52.52&lng=13.405"
curl -s "http://localhost:8787/v1/rivers/near?lat=50.937&lng=6.963"
curl -s "http://localhost:8787/v1/radiation/near?lat=52.52&lng=13.405"`,

    mcp: `// Model Context Protocol (MCP) stdio 2024-11-05 configuration:
{
  "mcpServers": {
    "open-env-sensors": {
      "command": "npx",
      "args": ["-y", "github:Shadojus/open-env-sensors", "--mcp"]
    }
  }
}`,

    python: `# Python >=3.9 stdlib package (shadojus-env-sensors)
from shadojus_env_sensors import compute_aqi, sensors_near, EnvSensorsClient

print(compute_aqi(pm25=14.0, pm10=30.0))
for s in sensors_near(52.52, 13.405, domain="air", radius_km=50, limit=5):
    print(s["id"], s["distanceKm"], s["readings"])`
  };

  function updateSnippetCode(tab) {
    state.activeSnippetTab = tab;
    if (el.snippetCode && SNIPPETS[tab]) {
      el.snippetCode.textContent = SNIPPETS[tab];
    }
    el.snippetTabs.forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
    });
  }

  // Event Listeners & Interactions
  function bindEvents() {
    // Pegelonline Live / Reset Buttons
    if (el.btnSyncLive) {
      el.btnSyncLive.addEventListener('click', () => syncLive());
    }
    if (el.btnResetSeed) {
      el.btnResetSeed.addEventListener('click', () => resetToSeedSnapshot());
    }

    // Domain Filter Chips
    el.filterChips.forEach(chip => {
      chip.addEventListener('click', () => {
        const domain = chip.getAttribute('data-domain');
        state.activeDomain = domain;
        el.filterChips.forEach(c => c.classList.toggle('active', c === chip));
        applyFilters();
      });
    });

    // Search Query Input
    if (el.searchInput) {
      el.searchInput.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        applyFilters();
      });
    }

    // Nearest Coordinate Inputs
    const updateTargetFromInputs = () => {
      const lat = parseFloat(el.coordLat.value);
      const lng = parseFloat(el.coordLng.value);
      if (!isNaN(lat) && !isNaN(lng)) {
        setTarget(Math.max(-90, Math.min(90, lat)), Math.max(-180, Math.min(180, lng)));
      }
    };

    [el.coordLat, el.coordLng].forEach((input) => {
      if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') updateTargetFromInputs(); });
    });
    if (el.btnFindNearest) el.btnFindNearest.addEventListener('click', updateTargetFromInputs);

    // HTML5 Geolocation API
    if (el.btnGps) {
      el.btnGps.addEventListener('click', () => {
        if (!navigator.geolocation) {
          el.btnGps.textContent = 'GPS NOT SUPPORTED';
          return;
        }
        el.btnGps.textContent = 'LOCATING...';
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            el.btnGps.textContent = '📍 MY GPS';
            el.coordLat.value = pos.coords.latitude.toFixed(4);
            el.coordLng.value = pos.coords.longitude.toFixed(4);
            updateTargetFromInputs();
          },
          (err) => {
            el.btnGps.textContent = err.code === 1 ? 'GPS NOT ALLOWED' : 'NO GPS POSITION';
            setTimeout(() => { el.btnGps.textContent = '📍 MY GPS'; }, 4000);
          },
          { timeout: 8000 }
        );
      });
    }

    if (el.mapSvg) bindMapEvents();

    // Nearest List item click
    if (el.nearestList) {
      el.nearestList.addEventListener('click', (e) => {
        const item = e.target.closest('.nearest-item');
        if (item) {
          const id = item.getAttribute('data-id');
          selectSensor(id);
        }
      });
    }

    if (el.nearestList) {
      el.nearestList.addEventListener('keydown', (e) => {
        const item = e.target.closest('.nearest-item');
        if (!item || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        selectSensor(item.getAttribute('data-id'));
      });
    }

    // Map Preset Buttons
    if (el.btnPresetWorld) {
      el.btnPresetWorld.addEventListener('click', () => setMapPreset('world', 0, 0, 360));
    }
    if (el.btnPresetEurope) {
      el.btnPresetEurope.addEventListener('click', () => setMapPreset('europe', 163, 18, 62));
    }
    if (el.btnPresetUS) {
      el.btnPresetUS.addEventListener('click', () => setMapPreset('us', 48, 32, 82));
    }

    // Snippet Tab switching
    el.snippetTabs.forEach(tabBtn => {
      tabBtn.addEventListener('click', () => {
        const tab = tabBtn.getAttribute('data-tab');
        updateSnippetCode(tab);
      });
    });

    // Snippet Copy button
    if (el.btnCopySnippet) {
      el.btnCopySnippet.addEventListener('click', async () => {
        const code = el.snippetCode ? el.snippetCode.textContent : '';
        if (!code) return;
        try {
          await navigator.clipboard.writeText(code);
          el.btnCopySnippet.textContent = 'COPIED ✓';
          el.btnCopySnippet.classList.add('copied');
          setTimeout(() => {
            el.btnCopySnippet.textContent = 'COPY';
            el.btnCopySnippet.classList.remove('copied');
          }, 2000);
        } catch {
          // Fallback
          const ta = document.createElement('textarea');
          ta.value = code;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
          el.btnCopySnippet.textContent = 'COPIED ✓';
          setTimeout(() => { el.btnCopySnippet.textContent = 'COPY'; }, 2000);
        }
      });
    }
  }

  // Mouse, touch and keyboard control. A vertical swipe with one finger and the plain mouse
  // wheel keep scrolling the page until the map has been clicked.
  function bindMapEvents() {
    const pointers = new Map();
    let gesture = null;     // { x, y, moved } of the finger or mouse that drags
    let pinch = null;       // { dist, x, y }
    let wheelArmed = false;
    let hintTimer = 0;

    const hint = (text) => {
      if (!el.mapHint) return;
      el.mapHint.textContent = text;
      el.mapHint.classList.add('visible');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => el.mapHint.classList.remove('visible'), 1500);
    };
    const hideTooltip = () => { if (el.mapTooltip) el.mapTooltip.style.display = 'none'; };
    const readPinch = () => {
      const [a, b] = [...pointers.values()];
      return { dist: Math.hypot(b.x - a.x, b.y - a.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    };
    const pan = (dx, dy) => {
      const unit = view.w / mapBox().width;
      view.x -= dx * unit;
      view.y -= dy * unit;
      markPreset(null);
      applyView();
    };

    el.mapSvg.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { el.mapSvg.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      if (pointers.size === 1) gesture = { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false };
      if (pointers.size === 2) { pinch = readPinch(); gesture = null; }
      hideTooltip();
    });

    el.mapSvg.addEventListener('pointermove', (e) => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size === 2) {
        const now = readPinch();
        pan(now.x - pinch.x, now.y - pinch.y);
        if (pinch.dist > 0 && now.dist > 0) zoomAt(now.x, now.y, now.dist / pinch.dist);
        pinch = now;
        return;
      }
      if (gesture && pointers.has(e.pointerId)) {
        if (!gesture.moved && Math.hypot(e.clientX - gesture.startX, e.clientY - gesture.startY) < 5) return;
        gesture.moved = true;
        pan(e.clientX - gesture.x, e.clientY - gesture.y);
        gesture.x = e.clientX;
        gesture.y = e.clientY;
        return;
      }
      showHover(e.clientX, e.clientY);
    });

    const release = (e) => {
      if (!pointers.delete(e.pointerId)) return;
      if (pointers.size === 1) {
        // One finger stays after a pinch: continue from where that finger is
        const [rest] = pointers.values();
        pinch = null;
        gesture = { x: rest.x, y: rest.y, startX: rest.x, startY: rest.y, moved: true };
        return;
      }
      if (pointers.size > 1) { pinch = readPinch(); return; }
      const wasTap = e.type === 'pointerup' && gesture && !gesture.moved;
      gesture = null;
      pinch = null;
      if (e.type === 'pointercancel') {
        if (e.pointerType === 'touch') hint('Use two fingers to move and zoom the map');
        return;
      }
      if (!wasTap) return;
      wheelArmed = true;
      const near = markerNear(e.clientX, e.clientY, e.pointerType === 'touch' ? 20 : 10);
      if (near) {
        selectSensor(near.id);
        return;
      }
      const at = clientToMap(e.clientX, e.clientY);
      setTarget(unprojLat(at.y), unprojLng(at.x));
    };
    el.mapSvg.addEventListener('pointerup', release);
    el.mapSvg.addEventListener('pointercancel', release);

    el.mapSvg.addEventListener('touchmove', (e) => {
      if (e.touches.length > 1 && e.cancelable) e.preventDefault();
    }, { passive: false });

    el.mapSvg.addEventListener('wheel', (e) => {
      if (!wheelArmed && !e.ctrlKey && !e.metaKey) {
        hint('Click the map to zoom with the wheel');
        return;
      }
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * 0.0025));
    }, { passive: false });

    el.mapSvg.addEventListener('pointerleave', () => {
      hideTooltip();
      if (pointers.size === 0) wheelArmed = false;
    });

    el.mapSvg.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const box = mapBox();
      const step = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if (step) pan(step[0] * box.width * 0.15, step[1] * box.height * 0.15);
      else if (e.key === '+' || e.key === '=') zoomCenter(1.6);
      else if (e.key === '-') zoomCenter(1 / 1.6);
      else return;
      e.preventDefault();
    });

    if (el.btnZoomIn) el.btnZoomIn.addEventListener('click', () => zoomCenter(1.8));
    if (el.btnZoomOut) el.btnZoomOut.addEventListener('click', () => zoomCenter(1 / 1.8));
    window.addEventListener('resize', applyView);
  }

  function showHover(clientX, clientY) {
    const at = clientToMap(clientX, clientY);
    if (el.crosshairCoords) el.crosshairCoords.textContent = formatLatLng(unprojLat(at.y), unprojLng(at.x));
    if (!el.mapTooltip) return;
    const sensor = markerNear(clientX, clientY, 10);
    if (!sensor) {
      el.mapTooltip.style.display = 'none';
      return;
    }
    let metricText = '';
    if (sensor.domain === 'air') metricText = `AQI: ${sensor.aqi ?? computeAQI(sensor.readings).aqi ?? '–'}`;
    else if (sensor.domain === 'river') metricText = sensor.readings?.levelCm != null ? `W: ${sensor.readings.levelCm} cm` : `Q: ${sensor.readings?.dischargeM3s ?? '–'} m³/s`;
    else if (sensor.domain === 'radiation') metricText = `${sensor.readings?.doseUsvH ?? '–'} µSv/h`;

    const box = mapBox();
    const x = clientX - box.left;
    const y = clientY - box.top;
    el.mapTooltip.innerHTML = `
      <div style="font-weight:700;color:#fff">${escapeHTML(sensor.name)}</div>
      <div style="font-size:10px;color:#94a3b8">${escapeHTML(sensor.domain.toUpperCase())} • ${escapeHTML(sensor.country || '')}</div>
      <div style="color:#38bdf8;font-weight:600;margin-top:2px">${escapeHTML(metricText)}</div>
    `;
    el.mapTooltip.style.display = 'block';
    // Keep the tooltip inside the map box
    const half = el.mapTooltip.offsetWidth / 2 + 4;
    el.mapTooltip.style.left = `${Math.max(half, Math.min(box.width - half, x))}px`;
    el.mapTooltip.style.top = `${y}px`;
    el.mapTooltip.style.transform = y < el.mapTooltip.offsetHeight + 16 ? 'translate(-50%, 16px)' : 'translate(-50%, -120%)';
  }

  function markPreset(name) {
    state.activePreset = name;
    [el.btnPresetWorld, el.btnPresetEurope, el.btnPresetUS].forEach((btn) => {
      if (btn) btn.classList.toggle('active', btn.getAttribute('data-preset') === name);
    });
  }

  function setMapPreset(name, x, y, w) {
    view.x = x;
    view.y = y;
    view.w = w;
    markPreset(name);
    applyView();
  }

  // Utilities
  function show(value) {
    return value === null || value === undefined || value === '' ? '–' : escapeHTML(String(value));
  }

  function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatTimestamp(isoStr) {
    try {
      const d = new Date(isoStr);
      return d.toISOString().replace('T', ' ').substring(0, 19) + ' UTC';
    } catch {
      return isoStr;
    }
  }

  // Initialization
  document.addEventListener('DOMContentLoaded', () => {
    initDOMElements();
    buildMapBackground();
    bindEvents();
    // The stored snapshot and two of the three live sources are in Germany: start there
    setMapPreset('europe', 163, 18, 62);
    updateSnippetCode('node');
    loadSeedData();
  });

})();
