# `@shadojus/open-env-sensors`

**Live Tool:** <https://open-env-sensors.shadojus.com> (part of [shadojus.com/open](https://shadojus.com/open)). The live tool also shows model values (Copernicus CAMS and GloFAS via Open-Meteo) and Safecast readings, which are not part of this package.

Air quality, river levels and ambient gamma dose rate from four official and community sources, in one format. Zero runtime dependencies: a Node ESM/TypeScript SDK with a `node:sqlite` store, an OpenAPI 3.1 REST server, a CLI, an MCP server (`2024-11-05`, stdio) and a Python stdlib client.

- **Air quality (`air`)**: `pm25` and `pm10` in `µg/m³` from Sensor.Community, plus the **US EPA AQI** formula (`0–500`, category, dominant pollutant) applied to the reading.
- **River levels (`river`)**: water level `levelCm` (`cm`) and discharge `dischargeM3s` (`m³/s`) from WSV Pegelonline (`W` / `Q`) and USGS (converted from `ft` and `ft³/s`).
- **Ambient gamma radiation (`radiation`)**: 1-hour dose rate `doseUsvH` (`µSv/h`) from BfS ODL-Info.

## What the numbers are

- **Stored snapshot.** Without `live`, every surface answers from a snapshot bundled with the package: 107 real readings captured on 2026-11-28 around Berlin, Hamburg, Cologne/Düsseldorf, Munich (radiation only) and Washington, DC. It is there so that the tools work offline and in tests. It is not current data: read `measuredAt`.
- **Live.** With `live`, the sources that cover the point are asked at that moment. If a source fails and no live station was found, the answer is the snapshot again, marked `fallback: true`, with the failed source in `errors`. If the sources answer and there is no station in reach, the list is empty.
- **Coverage.** Sensor.Community is worldwide where volunteers run sensors. Pegelonline and ODL-Info cover Germany, USGS the United States. Elsewhere there are no river or radiation readings.
- **US river levels.** They come from the USGS Water Data API, which replaces the WaterServices API that USGS switches off on 2027-02-22. No key is needed. Without one USGS allows 50 requests per hour and IP address, and a lookup takes one or two. Above that the source is reported in `errors`.
- **Reach of a live lookup.** Each source is asked for a limited area around the point, whatever `radiusKm` says: air 25 km, Pegelonline 100 km, USGS about 20 km, ODL-Info 100 km.
- **AQI.** The official index is defined on averages (PM over 24 hours). Here the formula is applied to a single reading of an uncalibrated low-cost sensor, so the value is an indication, not an official AQI. `no2` and `o3` are part of the format and of `computeAqi`, but none of the four sources delivers them: they are `null` in station data.
- **Radiation.** Natural background in Germany is roughly 0.05–0.20 µSv/h. This package reports the value and does not assess it; the official assessment is on [odlinfo.bfs.de](https://odlinfo.bfs.de/).

## Data Sources & Attribution

| Source ID | Domain | Area | Spatially Bounded Live Endpoint | License | Attribution |
| --- | --- | --- | --- | --- | --- |
| `sensor-community` | `air` | worldwide | `https://data.sensor.community/airrohr/v1/filter/area={lat},{lng},{radiusKm}` | ODbL / Open Data | Sensor.Community contributors |
| `pegelonline-wsv` | `river` | Germany | `https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?latitude={lat}&longitude={lng}&radius={radiusKm}&includeTimeseries=true&includeCurrentMeasurement=true` | DL-DE->Zero-2.0 | Wasserstraßen- und Schifffahrtsverwaltung des Bundes (WSV) |
| `usgs-water` | `river` | United States | `https://api.waterdata.usgs.gov/ogcapi/v1/collections/latest-continuous/items?f=json&limit=1000&bbox={west},{south},{east},{north}&time=PT36H&filter-lang=cql-text&filter=parameter_code%20IN%20('00065','00060')` | Public Domain | U.S. Geological Survey |
| `bfs-odl` | `radiation` | Germany | `https://www.imis.bfs.de/ogc/opendata/ows?service=WFS&version=1.0.0&request=GetFeature&typeName=opendata:odlinfo_odl_1h_latest&outputFormat=application/json&maxFeatures=400&BBOX={west},{south},{east},{north}` | DL-DE->BY-2.0 | Bundesamt für Strahlenschutz (BfS) |

The same list, with units and notes, is in [`data/SOURCES.json`](data/SOURCES.json) and behind `GET /v1/sources`. Only these hosts are ever contacted, over HTTPS.

The explorer in `docs/` starts with the stored snapshot. **Load live data** asks Sensor.Community (25 km), WSV Pegelonline and BfS ODL-Info (50 km) directly from the browser around the chosen point. USGS is not queried there. Its land outlines come from [Natural Earth](https://www.naturalearthdata.com/) (public domain).

## Quickstart

### Node.js ESM (`>=22.5.0`, zero dependencies)

```js
import { createEnvSensors, sensorsNear, getSensor, computeAqi } from '@shadojus/open-env-sensors';

const aqi = computeAqi(12.4, 28.0, 19.0, 44.0);
// -> { aqi: 57, category: 'Moderate', dominant: 'pm25', subIndices: { pm25: 57, pm10: 26, no2: 9, o3: 20 } }

const nearCologne = await sensorsNear(50.94, 6.96, { radiusKm: 40, limit: 10, live: true });
// -> array of stations, nearest first, with nearCologne.isLive, .fallback and .errors

const store = createEnvSensors({ dbPath: ':memory:' }); // the stored snapshot in SQLite
const rhine = store.getSensor('pegelonline-wsv:koeln');
```

### CLI

Install from this repository. The package is not published on npm or PyPI.

```bash
npx github:Shadojus/open-env-sensors near 50.94 6.96 --domain air --live
npx github:Shadojus/open-env-sensors near 50.94,6.96 --domain river --live
npx github:Shadojus/open-env-sensors aqi --pm25 15.2 --pm10 34.0
npx github:Shadojus/open-env-sensors serve --port 8787
npx github:Shadojus/open-env-sensors --mcp
```

Without `--live`, `near` searches the stored snapshot. With `--live`, a note on stderr says if a source failed or the snapshot was used instead.

### REST API (`src/server.mjs`)

- `GET /health`
- `GET /openapi.json` (OpenAPI 3.1.0)
- `GET /v1/sources`
- `GET /v1/sensors?domain=air&country=DE&limit=50`
- `GET /v1/sensors/near?lat=50.94&lng=6.96&radiusKm=50&live=true`
- `GET /v1/air/near?lat=50.94&lng=6.96&radiusKm=50`
- `GET /v1/rivers/near?lat=50.937&lng=6.963&radiusKm=50`
- `GET /v1/radiation/near?lat=50.94&lng=6.96&radiusKm=50`
- `GET /v1/sensors/:id`

`near` routes take `lat`, `lng`, `radiusKm` (default 100), `limit` (default 25, at most 500), `source` and `live`. They answer `{ count, isLive, fallback, errors, sensors }`. `/v1/sensors` and `/v1/sensors/:id` read the stored snapshot.

Includes CORS, SHA-256 ETag (`304 Not Modified`), and IPv6 `/64`-aware rate limiting (`429 Too Many Requests`). Live lookups have a lower limit of their own. The server listens on `127.0.0.1` by default; behind a reverse proxy all clients share one limit, so set limits at the proxy too.

### MCP Server (`2024-11-05` JSON-RPC 2.0 over stdio)

Tools exposed by `open-env-sensors --mcp`:
- `find_env_sensors_near`
- `query_air_quality`
- `query_river_levels`
- `query_ambient_radiation`
- `list_env_sources`

The four query tools take `lat`, `lng`, `radiusKm`, `limit`, `source` and `live`, and answer like the REST `near` routes.

```json
{ "mcpServers": { "open-env-sensors": { "command": "npx", "args": ["-y", "github:Shadojus/open-env-sensors", "--mcp"] } } }
```

### Python Package (`shadojus-env-sensors`, Python `>=3.9` stdlib)

```python
from shadojus_env_sensors import compute_aqi, sensors_near, EnvSensorsClient

print(compute_aqi(pm25=14.0, pm10=30.0))                         # same result as the Node SDK
print(sensors_near(52.52, 13.405, domain="air", radius_km=50))   # stored snapshot

client = EnvSensorsClient("http://localhost:8787")               # a running `open-env-sensors serve`
print(client.rivers_near(50.94, 6.96, radius_km=50, live=True))  # the server asks the sources
```

Install with `pip install "git+https://github.com/Shadojus/open-env-sensors#subdirectory=python"`. The Python package does not call the upstream sources itself: live readings go through a server.

## Development

```bash
npm test                                   # Node tests, no network needed
python -m unittest discover -s python/tests
npm run build:data                         # after changing data/seed.json or data/SOURCES.json
```

`build:data` rebuilds `data/sensors.sqlite` and `data/.manifest.json` and copies the snapshot to `docs/` and `python/`. The tests fail if these copies differ.

## Security

Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

## License

MIT
