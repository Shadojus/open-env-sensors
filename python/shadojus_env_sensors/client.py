"""Stdlib-only client for an open-env-sensors server, plus AQI and the stored snapshot offline.

Live readings come from a server (`EnvSensorsClient`): this package never calls the upstream
sources itself. `ALLOWED_HOSTS` and `is_allowed_url` mirror the server's allowlist.
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional
from urllib.parse import quote, urlencode, urlparse
import urllib.error
import urllib.request

DOMAINS = ("air", "river", "radiation")
ALLOWED_HOSTS = (
    "data.sensor.community",
    "www.pegelonline.wsv.de",
    "waterservices.usgs.gov",
    "odlinfo.bfs.de",
    "www.imis.bfs.de",
)
_MAX_BODY_BYTES = 32 * 1024 * 1024
_LOCAL_HOSTS = ("localhost", "127.0.0.1", "::1")

# US EPA AQI (May 2024). Same tables and rounding as src/aqi.mjs: the concentration is
# truncated first (PM2.5 to 0.1, everything else to whole units), then interpolated.
# For a single sensor reading the result is an indication, not an official AQI.
_BREAKPOINTS = {
    "pm25": [(0, 9, 0, 50), (9.1, 35.4, 51, 100), (35.5, 55.4, 101, 150), (55.5, 125.4, 151, 200), (125.5, 225.4, 201, 300), (225.5, 325.4, 301, 500)],
    "pm10": [(0, 54, 0, 50), (55, 154, 51, 100), (155, 254, 101, 150), (255, 354, 151, 200), (355, 424, 201, 300), (425, 604, 301, 500)],
    "no2": [(0, 53, 0, 50), (54, 100, 51, 100), (101, 360, 101, 150), (361, 649, 151, 200), (650, 1249, 201, 300), (1250, 2049, 301, 500)],
    "o3": [(0, 54, 0, 50), (55, 70, 51, 100), (71, 85, 101, 150), (86, 105, 151, 200), (106, 200, 201, 300), (201, 604, 301, 500)],
}
_UG_PER_PPB = {"no2": 1.88, "o3": 1.96}
_DECIMALS = {"pm25": 1, "pm10": 0, "no2": 0, "o3": 0}


class EnvSensorsError(Exception):
    """Request to an open-env-sensors server failed. `status` is the HTTP status, if there was one."""

    def __init__(self, message: str, status: Optional[int] = None):
        super().__init__(message)
        self.status = status


def is_allowed_url(url: str) -> bool:
    try:
        u = urlparse(url)
        if u.scheme != "https":
            return False
        if u.username or u.password or u.port not in (None, 443):
            return False
        return (u.hostname or "").lower() in ALLOWED_HOSTS
    except Exception:
        return False


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0088
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def aqi_category(aqi: int) -> str:
    if aqi <= 50:
        return "Good"
    if aqi <= 100:
        return "Moderate"
    if aqi <= 150:
        return "Unhealthy for Sensitive Groups"
    if aqi <= 200:
        return "Unhealthy"
    if aqi <= 300:
        return "Very Unhealthy"
    return "Hazardous"


def sub_index(pollutant: str, ugm3: Optional[float]) -> Optional[int]:
    if pollutant not in _BREAKPOINTS:
        raise ValueError(f"Unknown pollutant: {pollutant}")
    if ugm3 is None or ugm3 == "" or isinstance(ugm3, bool):
        return None
    try:
        val = float(ugm3)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val < 0:
        return None
    scale = 10 ** _DECIMALS[pollutant]
    conc = math.floor((val / _UG_PER_PPB[pollutant] if pollutant in _UG_PER_PPB else val) * scale + 1e-9) / scale
    for lo, hi, ilo, ihi in _BREAKPOINTS[pollutant]:
        if conc <= hi:
            # Round half up like JavaScript's Math.round, not to the even number
            return int(math.floor(((ihi - ilo) / (hi - lo)) * (conc - lo) + ilo + 0.5))
    return 500


def compute_aqi(
    pm25: Optional[float] = None,
    pm10: Optional[float] = None,
    no2: Optional[float] = None,
    o3: Optional[float] = None,
) -> Optional[Dict[str, Any]]:
    sub_indices: Dict[str, int] = {}
    best_aqi: Optional[int] = None
    best_dom: Optional[str] = None
    for k, v in (("pm25", pm25), ("pm10", pm10), ("no2", no2), ("o3", o3)):
        s = sub_index(k, v)
        if s is None:
            continue
        sub_indices[k] = s
        if best_aqi is None or s > best_aqi:
            best_aqi = s
            best_dom = k
    if best_aqi is None:
        return None
    return {
        "aqi": best_aqi,
        "category": aqi_category(best_aqi),
        "dominant": best_dom,
        "subIndices": sub_indices,
    }


def _data_dir() -> Path:
    pkg_data = Path(__file__).resolve().parent / "data"
    if (pkg_data / "seed.json").is_file():
        return pkg_data
    return Path(__file__).resolve().parents[2] / "data"


def load_seed() -> List[Dict[str, Any]]:
    raw = json.loads((_data_dir() / "seed.json").read_text(encoding="utf-8"))
    return list(raw.get("sensors", []))


def load_sources() -> Dict[str, Any]:
    return json.loads((_data_dir() / "SOURCES.json").read_text(encoding="utf-8"))


def sensors_near(
    lat: float,
    lng: float,
    domain: Optional[str] = None,
    radius_km: float = 100.0,
    limit: int = 25,
    sensors: Optional[Iterable[Dict[str, Any]]] = None,
    source: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Stations of the stored snapshot (or of `sensors`) around a point, nearest first.

    The snapshot is not current data, see `measuredAt`. For live readings ask a server
    with `EnvSensorsClient(...).sensors_near(..., live=True)`.
    """
    if isinstance(lat, bool) or isinstance(lng, bool):
        raise ValueError("lat must be in [-90, 90] and lng in [-180, 180]")
    try:
        la = float(lat)
        ln = float(lng)
    except (TypeError, ValueError):
        raise ValueError("lat must be in [-90, 90] and lng in [-180, 180]") from None
    if not (-90.0 <= la <= 90.0 and -180.0 <= ln <= 180.0):
        raise ValueError("lat must be in [-90, 90] and lng in [-180, 180]")
    pool = load_seed() if sensors is None else list(sensors)
    matches: List[Dict[str, Any]] = []
    for s in pool:
        if domain and s.get("domain") != domain:
            continue
        if source and s.get("source") != source:
            continue
        dist = round(haversine_km(la, ln, float(s["lat"]), float(s["lng"])), 3)
        if dist <= radius_km:
            item = dict(s)
            item["distanceKm"] = dist
            matches.append(item)
    matches.sort(key=lambda x: (x["distanceKm"], x.get("id", "")))
    return matches[: max(1, min(500, int(limit)))]


class EnvSensorsClient:
    def __init__(self, base_url: str = "http://localhost:8787", timeout: float = 10.0):
        u = urlparse(base_url)
        if u.scheme == "https":
            pass
        elif u.scheme == "http" and u.hostname in _LOCAL_HOSTS:
            pass
        else:
            raise ValueError("base_url must be HTTPS or http://localhost")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def _get(self, path: str, params: Optional[Dict[str, Any]] = None) -> Any:
        url = self.base_url + path
        if params:
            q = {k: ("true" if v is True else "false" if v is False else v) for k, v in params.items() if v is not None}
            if q:
                url += "?" + urlencode(q)
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                body = r.read(_MAX_BODY_BYTES + 1)
            if len(body) > _MAX_BODY_BYTES:
                raise EnvSensorsError("response too large")
            return json.loads(body.decode("utf-8"))
        except urllib.error.HTTPError as ex:
            raise EnvSensorsError(f"HTTP {ex.code} for {path}", status=ex.code) from ex
        except urllib.error.URLError as ex:
            raise EnvSensorsError(str(ex)) from ex
        except ValueError as ex:
            raise EnvSensorsError("invalid JSON response") from ex

    def _near(self, path: str, lat: float, lng: float, **params: Any) -> Any:
        return self._get(path, {"lat": lat, "lng": lng, **params})

    def health(self) -> Any:
        return self._get("/health")

    def sensors(
        self,
        domain: Optional[str] = None,
        source: Optional[str] = None,
        limit: Optional[int] = None,
        country: Optional[str] = None,
    ) -> Any:
        return self._get("/v1/sensors", {"domain": domain, "source": source, "country": country, "limit": limit})

    def sensors_near(
        self,
        lat: float,
        lng: float,
        domain: Optional[str] = None,
        radius_km: Optional[float] = None,
        limit: Optional[int] = None,
        live: Optional[bool] = None,
        source: Optional[str] = None,
    ) -> Any:
        """Stations near a point. `live=True` makes the server ask the upstream sources now."""
        return self._near("/v1/sensors/near", lat, lng, domain=domain, radiusKm=radius_km, limit=limit, live=live, source=source)

    def air_near(self, lat: float, lng: float, radius_km: Optional[float] = None, limit: Optional[int] = None, live: Optional[bool] = None) -> Any:
        return self._near("/v1/air/near", lat, lng, radiusKm=radius_km, limit=limit, live=live)

    def rivers_near(self, lat: float, lng: float, radius_km: Optional[float] = None, limit: Optional[int] = None, live: Optional[bool] = None) -> Any:
        return self._near("/v1/rivers/near", lat, lng, radiusKm=radius_km, limit=limit, live=live)

    def radiation_near(self, lat: float, lng: float, radius_km: Optional[float] = None, limit: Optional[int] = None, live: Optional[bool] = None) -> Any:
        return self._near("/v1/radiation/near", lat, lng, radiusKm=radius_km, limit=limit, live=live)

    def sensor(self, sensor_id: str) -> Any:
        return self._get("/v1/sensors/" + quote(str(sensor_id), safe=""))

    def sources(self) -> Any:
        return self._get("/v1/sources")
