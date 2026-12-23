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

  // Pre-computed simplified continent SVG paths for equirectangular viewBox="0 0 360 180"
  // Projection: x = lng + 180, y = 90 - lat
  const CONTINENTS_PATH = [
    // North America
    'M 12 25 L 18 30 L 44 36 L 56 42 L 57 52 L 63 58 L 75 70 L 83 72 L 99 65 L 100 59 L 105 55 L 114 46 L 120 44 L 116 40 L 124 37 L 119 32 L 112 32 L 105 28 L 98 25 L 93 20 L 85 20 L 65 21 L 50 21 L 39 21 L 15 19 Z',
    // Greenland
    'M 128 30 L 138 30 L 150 25 L 160 20 L 162 12 L 150 7 L 125 7 L 120 12 L 130 18 Z',
    // South America
    'M 103 82 L 108 79 L 119 80 L 128 85 L 136 92 L 145 96 L 144 101 L 142 105 L 132 118 L 127 123 L 122 128 L 115 133 L 114 143 L 109 145 L 105 140 L 106 132 L 109 120 L 105 105 L 100 95 L 100 88 Z',
    // Africa
    'M 174 54 L 179 54 L 190 53 L 191 58 L 195 59 L 205 58 L 212 59 L 214 62 L 216 68 L 223 78 L 231 78 L 225 88 L 220 95 L 218 102 L 215 114 L 212 118 L 208 123 L 198 124 L 195 118 L 192 106 L 192 95 L 189 85 L 180 85 L 172 85 L 167 82 L 163 75 L 164 69 L 167 62 L 171 58 Z',
    // Europe & Asia
    'M 216 68 L 225 64 L 230 62 L 235 65 L 240 65 L 242 62 L 248 66 L 250 70 L 258 82 L 262 76 L 268 68 L 272 70 L 278 74 L 283 80 L 288 77 L 285 70 L 288 68 L 298 66 L 302 60 L 300 52 L 306 50 L 310 48 L 315 44 L 321 40 L 323 32 L 335 34 L 340 34 L 342 30 L 350 26 L 359 24 L 359 22 L 355 20 L 320 17 L 290 15 L 265 17 L 240 20 L 230 22 L 220 25 L 212 20 L 208 19 L 200 20 L 195 26 L 190 32 L 188 36 L 181 37 L 176 42 L 172 46 L 171 48 L 171 53 L 174 54 L 180 52 L 185 47 L 192 46 L 194 49 L 195 49 L 198 50 L 204 52 L 208 49 L 215 48 L 220 47 L 222 48 L 220 53 L 215 54 L 215 58 Z',
    // Scandinavia
    'M 185 31 L 190 32 L 194 34 L 198 31 L 204 25 L 208 20 L 204 19 L 198 22 L 193 25 L 185 28 Z',
    // UK & Ireland
    'M 170 38 L 174 40 L 180 39 L 182 37 L 179 32 L 175 32 L 174 35 Z',
    // Australia
    'M 294 112 L 298 123 L 304 124 L 315 122 L 318 125 L 324 128 L 330 127 L 333 118 L 331 113 L 326 108 L 322 101 L 316 102 L 310 104 L 303 106 Z',
    // Japan
    'M 310 58 L 313 56 L 317 55 L 321 50 L 322 46 L 325 47 L 320 54 L 315 56 Z'
  ].join(' ');

  // US EPA AQI Calculator (for PM2.5 / PM10 / O3 / NO2)
  const EPA_BREAKPOINTS_PM25 = [
    { cLow: 0.0,   cHigh: 9.0,   iLow: 0,   iHigh: 50,  cat: 'Good',          color: '#10b981' },
    { cLow: 9.1,   cHigh: 35.4,  iLow: 51,  iHigh: 100, cat: 'Moderate',      color: '#eab308' },
    { cLow: 35.5,  cHigh: 55.4,  iLow: 101, iHigh: 150, cat: 'USG',           color: '#f97316' },
    { cLow: 55.5,  cHigh: 125.4, iLow: 151, iHigh: 200, cat: 'Unhealthy',     color: '#ef4444' },
    { cLow: 125.5, cHigh: 225.4, iLow: 201, iHigh: 300, cat: 'Very Unhealthy',color: '#a855f7' },
    { cLow: 225.5, cHigh: 500.4, iLow: 301, iHigh: 500, cat: 'Hazardous',     color: '#7e22ce' }
  ];

  function computeAQI(readings) {
    if (!readings) return { aqi: null, category: 'Unknown', color: '#06b6d4' };
    const pm25 = readings.pm25;
    if (typeof pm25 === 'number' && !isNaN(pm25)) {
      for (const bp of EPA_BREAKPOINTS_PM25) {
        if (pm25 >= bp.cLow && pm25 <= bp.cHigh) {
          const aqi = Math.round(((bp.iHigh - bp.iLow) / (bp.cHigh - bp.cLow)) * (pm25 - bp.cLow) + bp.iLow);
          return { aqi, category: bp.cat, color: bp.color };
        }
      }
      if (pm25 > 500.4) {
        return { aqi: 500, category: 'Hazardous', color: '#7e22ce' };
      }
    }
    return { aqi: null, category: 'Unrated', color: '#06b6d4' };
  }

  function getAirMarkerColor(sensor) {
    if (sensor.aqi !== undefined && sensor.aqi !== null) {
      if (sensor.aqi <= 50) return '#10b981';
      if (sensor.aqi <= 100) return '#eab308';
      if (sensor.aqi <= 150) return '#f97316';
      if (sensor.aqi <= 200) return '#ef4444';
      if (sensor.aqi <= 300) return '#a855f7';
      return '#7e22ce';
    }
    const computed = computeAQI(sensor.readings);
    return computed.color || '#06b6d4';
  }

  function getSensorColor(sensor) {
    if (sensor.domain === 'air') return getAirMarkerColor(sensor);
    if (sensor.domain === 'river') return '#38bdf8';
    if (sensor.domain === 'radiation') return '#f59e0b';
    return '#94a3b8';
  }

  // Haversine distance in km
  function haversineDistanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371; // km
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

  // Normalization for WSV Pegelonline REST API stations
  function normalizePegelonlineStation(st) {
    if (typeof st.latitude !== 'number' || typeof st.longitude !== 'number') return null;
    const readings = {};
    let measuredAt = null;
    if (Array.isArray(st.timeseries)) {
      for (const ts of st.timeseries) {
        if (ts.shortname === 'W' && ts.currentMeasurement && typeof ts.currentMeasurement.value === 'number') {
          readings.levelCm = ts.currentMeasurement.value;
          if (!measuredAt) measuredAt = ts.currentMeasurement.timestamp;
        } else if (ts.shortname === 'Q' && ts.currentMeasurement && typeof ts.currentMeasurement.value === 'number') {
          readings.dischargeM3s = ts.currentMeasurement.value;
          if (!measuredAt) measuredAt = ts.currentMeasurement.timestamp;
        }
      }
    }

    // Keep stations with water level or discharge
    if (readings.levelCm === undefined && readings.dischargeM3s === undefined) {
      return null;
    }

    const slug = (st.shortname || st.uuid || 'station').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    return {
      id: `pegelonline-wsv:${slug}`,
      upstreamId: st.uuid,
      domain: 'river',
      name: st.longname || st.shortname,
      water: st.water?.longname || st.water?.shortname || '',
      lat: st.latitude,
      lng: st.longitude,
      country: 'DE',
      source: 'pegelonline-wsv',
      license: 'DL-DE->Zero-2.0',
      officialUrl: 'https://www.pegelonline.wsv.de/',
      riverKm: typeof st.km === 'number' ? st.km : null,
      measuredAt: measuredAt || new Date().toISOString(),
      readings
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
      state.activeSensors = [...state.seedSensors];
      state.mode = 'seed';
      updateStatusBadge('seed', `SEED SNAPSHOT (${state.seedSensors.length} STATIONS)`);
      applyFilters();
      if (state.filteredSensors.length > 0) {
        selectSensor(state.filteredSensors[0].id);
      }
    } catch (err) {
      console.error('Failed to load seed.json:', err);
      updateStatusBadge('seed', 'SEED LOAD ERROR');
    }
  }

  // Toggle / Fetch Pegelonline Live Data
  async function syncPegelonlineLive() {
    if (!el.btnSyncLive) return;
    el.btnSyncLive.disabled = true;
    updateStatusBadge('seed', 'SYNCING PEGELONLINE...');

    const { lat = 50.94, lng = 6.96 } = state.targetCoords || {};
    const PEGELONLINE_URL = `https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?latitude=${lat}&longitude=${lng}&radius=100&includeTimeseries=true&includeCurrentMeasurement=true`;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 12000);

      const resp = await fetch(PEGELONLINE_URL, {
        headers: { 'Accept': 'application/json' },
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!resp.ok) throw new Error(`WSV HTTP ${resp.status}`);
      const rawStations = await resp.json();

      if (!Array.isArray(rawStations) || rawStations.length === 0) {
        throw new Error('Empty response from WSV Pegelonline');
      }

      const liveRiverSensors = [];
      for (const st of rawStations) {
        const norm = normalizePegelonlineStation(st);
        if (norm) liveRiverSensors.push(norm);
      }

      if (liveRiverSensors.length === 0) {
        throw new Error('No valid river station coordinates normalized');
      }

      // Merge: retain Air and Radiation sensors from seed, replace River domain with live stations
      const nonRiverSensors = state.seedSensors.filter(s => s.domain !== 'river');
      state.activeSensors = [...nonRiverSensors, ...liveRiverSensors];
      state.mode = 'live';

      updateStatusBadge('live', `LIVE PEGELONLINE (${liveRiverSensors.length} ACTIVE)`);
      if (el.btnResetSeed) el.btnResetSeed.style.display = 'inline-flex';
      applyFilters();
    } catch (err) {
      console.warn('Pegelonline CORS/Network fallback to seed:', err);
      alert(`Pegelonline live sync failed (${err.message}). Using seed snapshot.`);
      resetToSeedSnapshot();
    } finally {
      el.btnSyncLive.disabled = false;
    }
  }

  function resetToSeedSnapshot() {
    state.activeSensors = [...state.seedSensors];
    state.mode = 'seed';
    updateStatusBadge('seed', `SEED SNAPSHOT (${state.seedSensors.length} STATIONS)`);
    if (el.btnResetSeed) el.btnResetSeed.style.display = 'none';
    applyFilters();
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
          selectSensor(state.filteredSensors[0].id);
        } else {
          renderEmptyDetailCard();
        }
      } else {
        renderDetailCard(getSensorById(state.selectedSensorId));
      }
    } else if (state.filteredSensors.length > 0) {
      selectSensor(state.filteredSensors[0].id);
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
        if (m.getAttribute('data-id') === id) {
          m.classList.add('selected');
          m.setAttribute('r', '3.5');
          m.setAttribute('stroke-width', '1.2');
          m.setAttribute('stroke', '#ffffff');
        } else {
          m.classList.remove('selected');
          m.setAttribute('r', '1.7');
          m.setAttribute('stroke-width', '0.4');
          m.setAttribute('stroke', '#07090e');
        }
      });
    }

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
        lines += `<line x1="0" y1="${y}" x2="360" y2="${y}" stroke="${isEquator ? '#223249' : '#111928'}" stroke-width="${isEquator ? 0.6 : 0.3}" stroke-dasharray="${isEquator ? 'none' : '2,3'}" />`;
      }
      // Longitudes every 30 deg (x = 30 to 330)
      for (let lng = -150; lng <= 150; lng += 30) {
        const x = projX(lng);
        const isPrime = lng === 0;
        lines += `<line x1="${x}" y1="0" x2="${x}" y2="180" stroke="${isPrime ? '#223249' : '#111928'}" stroke-width="${isPrime ? 0.6 : 0.3}" stroke-dasharray="${isPrime ? 'none' : '2,3'}" />`;
      }
      graticules.innerHTML = lines;
    }

    // Continents
    const continentsEl = document.getElementById('continentsPath');
    if (continentsEl && !continentsEl.getAttribute('d')) {
      continentsEl.setAttribute('d', CONTINENTS_PATH);
    }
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
      const r = isSelected ? 3.5 : 1.7;
      const sw = isSelected ? 1.2 : 0.4;
      const stroke = isSelected ? '#ffffff' : '#07090e';

      html += `<circle class="map-sensor-marker ${isSelected ? 'selected' : ''}" data-id="${escapeHTML(s.id)}" cx="${x}" cy="${y}" r="${r}" fill="${color}" stroke="${stroke}" stroke-width="${sw}" cursor="pointer" />`;
    }

    el.mapMarkersGroup.innerHTML = html;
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
      <g transform="translate(${x}, ${y})" pointer-events="none">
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
        metricStr = aqi ? `AQI ${aqi}` : `${s.readings?.pm25 ?? '–'} µg PM2.5`;
      } else if (s.domain === 'river') {
        metricStr = s.readings?.levelCm !== undefined ? `${s.readings.levelCm} cm` : (s.water || 'River');
      } else if (s.domain === 'radiation') {
        metricStr = `${s.readings?.doseUsvH ?? '–'} µSv/h`;
      }

      html += `
        <div class="nearest-item ${isSelected ? 'active' : ''}" data-id="${escapeHTML(s.id)}">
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
      const aqiInfo = s.aqi !== undefined ? { aqi: s.aqi, category: s.aqiCategory || 'Moderate', color: getAirMarkerColor(s) } : computeAQI(s.readings);
      readingsHtml = `
        <div class="aqi-banner" style="border-left: 4px solid ${aqiInfo.color}">
          <div>
            <div style="font-size:10px;text-transform:uppercase;color:#94a3b8;font-weight:700;">US EPA Air Quality Index</div>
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
            <span class="tile-value">${s.readings?.pm25 !== undefined ? s.readings.pm25 : '–'}</span>
            <span class="tile-unit">µg/m³ fine particles</span>
          </div>
          <div class="telemetry-tile">
            <span class="tile-label">PM10</span>
            <span class="tile-value">${s.readings?.pm10 !== undefined ? s.readings.pm10 : '–'}</span>
            <span class="tile-unit">µg/m³ coarse dust</span>
          </div>
          <div class="telemetry-tile">
            <span class="tile-label">NO2</span>
            <span class="tile-value">${s.readings?.no2 !== undefined ? s.readings.no2 : '–'}</span>
            <span class="tile-unit">µg/m³ nitrogen dioxide</span>
          </div>
          <div class="telemetry-tile">
            <span class="tile-label">O3 (Ozone)</span>
            <span class="tile-value">${s.readings?.o3 !== undefined ? s.readings.o3 : '–'}</span>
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
            <span class="tile-value" style="color:#38bdf8">${levelCm !== undefined ? levelCm : '–'} <span style="font-size:12px;font-weight:400;color:#94a3b8">cm</span></span>
            <span class="tile-unit">${levelCm !== undefined ? (levelCm / 100).toFixed(2) + ' meters' : 'Station measurement'}</span>
          </div>
          <div class="telemetry-tile" style="border-left: 3px solid #0284c7;">
            <span class="tile-label">Discharge (Q)</span>
            <span class="tile-value">${discharge !== undefined ? discharge : '–'} <span style="font-size:12px;font-weight:400;color:#94a3b8">m³/s</span></span>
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
      const isNormal = dose !== undefined && dose < 0.20;
      readingsHtml = `
        <div class="radiation-status-card">
          <div class="radiation-status-header">
            <span class="radiation-headline">Ambient Gamma Dose Rate (ODL)</span>
            <span style="font-size:10px;font-weight:700;padding:2px 6px;border-radius:3px;background:${isNormal ? '#065f46' : '#991b1b'};color:#fff">
              ${isNormal ? 'NORMAL BACKGROUND' : 'ELEVATED / INSPECT'}
            </span>
          </div>
          <div style="display:flex;align-items:baseline;gap:8px;margin:4px 0;">
            <span style="font-size:32px;font-weight:800;color:#f59e0b">${dose !== undefined ? dose : '–'}</span>
            <span style="font-size:14px;color:#cbd5e1;font-weight:600">µSv/h</span>
          </div>
          <div class="radiation-desc">
            Natural environmental gamma background in Central Europe typically registers 0.05 – 0.20 µSv/h (microsieverts per hour).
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
      el.btnSyncLive.addEventListener('click', () => syncPegelonlineLive());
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
        state.targetCoords = {
          lat: Math.max(-90, Math.min(90, lat)),
          lng: Math.max(-180, Math.min(180, lng))
        };
        updateTargetPin();
        renderNearestList();
        if (state.selectedSensorId) {
          renderDetailCard(getSensorById(state.selectedSensorId));
        }
      }
    };

    if (el.coordLat) el.coordLat.addEventListener('change', updateTargetFromInputs);
    if (el.coordLng) el.coordLng.addEventListener('change', updateTargetFromInputs);
    if (el.btnFindNearest) el.btnFindNearest.addEventListener('click', updateTargetFromInputs);

    // HTML5 Geolocation API
    if (el.btnGps) {
      el.btnGps.addEventListener('click', () => {
        if (!navigator.geolocation) {
          alert('Geolocation is not supported by your browser.');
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
            el.btnGps.textContent = '📍 MY GPS';
            alert(`GPS Error: ${err.message}. Using manual coordinates.`);
          },
          { timeout: 8000 }
        );
      });
    }

    // Map Click & Hover
    if (el.mapSvg) {
      // Click on Map
      el.mapSvg.addEventListener('click', (e) => {
        const marker = e.target.closest('.map-sensor-marker');
        if (marker) {
          const id = marker.getAttribute('data-id');
          selectSensor(id);
          return;
        }

        // Click on land/ocean -> set target coordinates
        const rect = el.mapSvg.getBoundingClientRect();
        // Convert screen pixel click to SVG viewBox coordinates
        const svgX = ((e.clientX - rect.left) / rect.width) * 360;
        const svgY = ((e.clientY - rect.top) / rect.height) * 180;

        const lng = unprojLng(svgX);
        const lat = unprojLat(svgY);

        state.targetCoords = {
          lat: parseFloat(lat.toFixed(4)),
          lng: parseFloat(lng.toFixed(4))
        };

        if (el.coordLat) el.coordLat.value = state.targetCoords.lat;
        if (el.coordLng) el.coordLng.value = state.targetCoords.lng;

        updateTargetPin();
        renderNearestList();
      });

      // Mouse Move for Tooltip and Reticle Coords
      el.mapSvg.addEventListener('mousemove', (e) => {
        const rect = el.mapSvg.getBoundingClientRect();
        const svgX = ((e.clientX - rect.left) / rect.width) * 360;
        const svgY = ((e.clientY - rect.top) / rect.height) * 180;
        const lng = unprojLng(svgX).toFixed(2);
        const lat = unprojLat(svgY).toFixed(2);

        if (el.crosshairCoords) {
          el.crosshairCoords.textContent = `${lat}°N, ${lng}°E`;
        }

        const marker = e.target.closest('.map-sensor-marker');
        if (marker && el.mapTooltip) {
          const id = marker.getAttribute('data-id');
          const sensor = getSensorById(id);
          if (sensor) {
            let metricText = '';
            if (sensor.domain === 'air') metricText = `AQI: ${sensor.aqi ?? '–'}`;
            else if (sensor.domain === 'river') metricText = sensor.readings?.levelCm ? `W: ${sensor.readings.levelCm} cm` : 'River';
            else if (sensor.domain === 'radiation') metricText = `${sensor.readings?.doseUsvH ?? '–'} µSv/h`;

            el.mapTooltip.style.display = 'block';
            el.mapTooltip.style.left = `${e.clientX - rect.left}px`;
            el.mapTooltip.style.top = `${e.clientY - rect.top}px`;
            el.mapTooltip.innerHTML = `
              <div style="font-weight:700;color:#fff">${escapeHTML(sensor.name)}</div>
              <div style="font-size:10px;color:#94a3b8">${sensor.domain.toUpperCase()} • ${escapeHTML(sensor.country || '')}</div>
              <div style="color:#38bdf8;font-weight:600;margin-top:2px">${metricText}</div>
            `;
          }
        } else if (el.mapTooltip) {
          el.mapTooltip.style.display = 'none';
        }
      });

      el.mapSvg.addEventListener('mouseleave', () => {
        if (el.mapTooltip) el.mapTooltip.style.display = 'none';
      });
    }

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

    // Map Preset Buttons
    if (el.btnPresetWorld) {
      el.btnPresetWorld.addEventListener('click', () => setMapPreset('world', '0 0 360 180'));
    }
    if (el.btnPresetEurope) {
      el.btnPresetEurope.addEventListener('click', () => setMapPreset('europe', '160 15 70 55'));
    }
    if (el.btnPresetUS) {
      el.btnPresetUS.addEventListener('click', () => setMapPreset('us', '50 35 75 45'));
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

  function setMapPreset(name, viewBox) {
    state.activePreset = name;
    if (el.mapSvg) {
      el.mapSvg.setAttribute('viewBox', viewBox);
    }
    [el.btnPresetWorld, el.btnPresetEurope, el.btnPresetUS].forEach(btn => {
      if (btn) btn.classList.toggle('active', btn.getAttribute('data-preset') === name);
    });
  }

  // Utilities
  function escapeHTML(str) {
    if (!str) return '';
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
    updateSnippetCode('node');
    loadSeedData();
  });

})();
