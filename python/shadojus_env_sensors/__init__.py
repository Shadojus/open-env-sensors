"""Client, AQI and stored snapshot of open-env-sensors (Python standard library only)."""
from .client import (
    ALLOWED_HOSTS,
    DOMAINS,
    EnvSensorsClient,
    EnvSensorsError,
    aqi_category,
    compute_aqi,
    haversine_km,
    is_allowed_url,
    load_seed,
    load_sources,
    sensors_near,
    sub_index,
)

__all__ = [
    "ALLOWED_HOSTS",
    "DOMAINS",
    "EnvSensorsClient",
    "EnvSensorsError",
    "aqi_category",
    "compute_aqi",
    "haversine_km",
    "is_allowed_url",
    "load_seed",
    "load_sources",
    "sensors_near",
    "sub_index",
]

__version__ = "1.0.0"
