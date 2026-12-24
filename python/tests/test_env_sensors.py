import io
import json
import os
import shutil
import sys
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True

_PYTHON_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(_PYTHON_DIR))

from shadojus_env_sensors import (
    ALLOWED_HOSTS,
    EnvSensorsClient,
    EnvSensorsError,
    cli,
    compute_aqi,
    haversine_km,
    is_allowed_url,
    load_seed,
    load_sources,
    sensors_near,
    sub_index,
)


def tearDownModule():
    for p in _PYTHON_DIR.rglob("__pycache__"):
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)


class FakeResp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def fake(data):
    return FakeResp(json.dumps(data).encode("utf-8"))


class TestEnvSensors(unittest.TestCase):
    def test_seed_and_sources(self):
        sensors = load_seed()
        self.assertGreaterEqual(len(sensors), 90)
        domains = {s["domain"] for s in sensors}
        self.assertEqual(domains, {"air", "river", "radiation"})
        sources = load_sources()
        self.assertEqual(len(sources["sources"]), 4)
        self.assertEqual(tuple(sources["allowedHosts"]), ALLOWED_HOSTS)

    def test_allowlist_guard(self):
        self.assertTrue(is_allowed_url("https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json"))
        self.assertTrue(is_allowed_url("https://data.sensor.community/airrohr/v1/filter/area=50.94,6.96,15"))
        self.assertFalse(is_allowed_url("http://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json"))
        self.assertFalse(is_allowed_url("https://evil.example/data.json"))
        self.assertFalse(is_allowed_url("https://user:pass@data.sensor.community/static/v2/data.json"))

    def test_compute_aqi(self):
        self.assertIsNone(compute_aqi())
        good = compute_aqi(pm25=9.0, pm10=20.0)
        self.assertEqual(good["aqi"], 50)
        self.assertEqual(good["category"], "Good")
        self.assertEqual(good["dominant"], "pm25")

        mod = compute_aqi(pm25=35.4)
        self.assertEqual(mod["aqi"], 100)
        self.assertEqual(mod["category"], "Moderate")

        haz = compute_aqi(pm25=400.0)
        self.assertEqual(haz["aqi"], 500)
        self.assertEqual(haz["category"], "Hazardous")

    def test_haversine_and_sensors_near(self):
        self.assertAlmostEqual(haversine_km(0, 0, 0, 1), 111.195, delta=0.1)
        near_berlin = sensors_near(52.52, 13.405, domain="air", radius_km=40, limit=5)
        self.assertGreaterEqual(len(near_berlin), 2)
        self.assertTrue(all(s["domain"] == "air" for s in near_berlin))
        self.assertLessEqual(near_berlin[0]["distanceKm"], near_berlin[1]["distanceKm"])
        with self.assertRaises(ValueError):
            sensors_near(99.0, 0.0)

    def test_client_endpoints_and_https_policy(self):
        with self.assertRaises(ValueError):
            EnvSensorsClient("http://example.com")
        EnvSensorsClient("https://example.com")

        c = EnvSensorsClient()
        with mock.patch("urllib.request.urlopen", side_effect=lambda *a, **k: fake({"ok": 1})) as u:
            c.sensors(domain="air", limit=5)
            c.sensors_near(52.52, 13.405, domain="air", radius_km=30, limit=5)
            c.air_near(52.52, 13.405)
            c.rivers_near(50.937, 6.963)
            c.radiation_near(52.52, 13.405)
            c.sensor("pegelonline-wsv:koeln")
            c.sources()

        urls = [call[0][0].full_url for call in u.call_args_list]
        self.assertIn("/v1/sensors?", urls[0])
        self.assertIn("/v1/sensors/near?", urls[1])
        self.assertIn("/v1/air/near?", urls[2])
        self.assertIn("/v1/rivers/near?", urls[3])
        self.assertIn("/v1/radiation/near?", urls[4])
        self.assertTrue(urls[5].endswith("/v1/sensors/pegelonline-wsv%3Akoeln"))
        self.assertTrue(urls[6].endswith("/v1/sources"))

    def test_port_guard_and_bad_responses(self):
        self.assertTrue(is_allowed_url("https://data.sensor.community:443/x"))
        self.assertFalse(is_allowed_url("https://data.sensor.community:8443/x"))
        c = EnvSensorsClient()
        with mock.patch("urllib.request.urlopen", return_value=FakeResp(b"<html>")):
            with self.assertRaises(EnvSensorsError):
                c.sources()
        with mock.patch("shadojus_env_sensors.client._MAX_BODY_BYTES", 4):
            with mock.patch("urllib.request.urlopen", return_value=FakeResp(b"[1,2,3]")):
                with self.assertRaises(EnvSensorsError):
                    c.sources()

    def test_same_rules_as_the_node_engine(self):
        # EPA truncation and bracket edges, rounded half up like the Node engine
        for value, want in ((9.0, 50), (9.09, 50), (9.1, 51), (12.4, 57), (35.49, 100), (35.5, 101), (225.5, 301), (325.4, 500)):
            self.assertEqual(sub_index("pm25", value), want, value)
        self.assertIsNone(sub_index("pm25", True))
        self.assertEqual(
            compute_aqi(12.4, 28.0, 19.0, 44.0),
            {"aqi": 57, "category": "Moderate", "dominant": "pm25", "subIndices": {"pm25": 57, "pm10": 26, "no2": 9, "o3": 20}},
        )
        # The snapshot only holds the four declared sources
        declared = {s["id"] for s in load_sources()["sources"]}
        self.assertEqual({s["source"] for s in load_seed()}, declared)
        only = sensors_near(52.52, 13.405, radius_km=60, limit=500, source="bfs-odl")
        self.assertTrue(only and all(s["source"] == "bfs-odl" for s in only))
        for bad in (None, "", True, "x"):
            with self.assertRaises(ValueError):
                sensors_near(bad, 13.4)

    def test_client_live_and_http_errors(self):
        c = EnvSensorsClient()
        with mock.patch("urllib.request.urlopen", side_effect=lambda *a, **k: fake({"ok": 1})) as u:
            c.rivers_near(50.94, 6.96, radius_km=50, live=True)
            c.sensors_near(50.94, 6.96, source="pegelonline-wsv", live=False)
            c.sensors(country="DE")
            c.health()
        urls = [call[0][0].full_url for call in u.call_args_list]
        self.assertIn("live=true", urls[0])
        self.assertIn("radiusKm=50", urls[0])
        self.assertIn("source=pegelonline-wsv", urls[1])
        self.assertIn("live=false", urls[1])
        self.assertIn("country=DE", urls[2])
        self.assertTrue(urls[3].endswith("/health"))
        err = urllib.error.HTTPError("http://localhost:8787/x", 429, "Too Many Requests", {}, None)
        with mock.patch("urllib.request.urlopen", side_effect=err):
            with self.assertRaises(EnvSensorsError) as caught:
                c.sources()
        self.assertEqual(caught.exception.status, 429)

    def test_cli(self):
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            self.assertEqual(cli.main(["near", "52.52", "13.405", "--domain", "air", "--limit", "2"]), 0)
            payload = json.loads(out.getvalue())
            self.assertEqual(payload["count"], 2)
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            self.assertEqual(cli.main(["near", "50.94,6.96", "--domain", "river", "--limit", "2"]), 0)
            payload = json.loads(out.getvalue())
            self.assertGreaterEqual(payload["count"], 1)
        with mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            self.assertEqual(cli.main(["aqi", "--pm25", "12.0"]), 0)
            self.assertGreater(json.loads(out.getvalue())["aqi"], 50)


if __name__ == "__main__":
    unittest.main()
