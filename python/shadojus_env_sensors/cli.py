"""CLI for shadojus-env-sensors."""
from __future__ import annotations

import argparse
import json
import sys
from typing import List, Optional

from .client import compute_aqi, load_sources, sensors_near


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="open-env-sensors",
        description="AQI and the stored snapshot of open-env-sensors. The snapshot is not current data; "
        "live readings come from the Node CLI or a server.",
    )
    sub = parser.add_subparsers(dest="cmd")

    p_near = sub.add_parser("near")
    p_near.add_argument("coords", nargs="+", help="<lat> <lng> or <lat>,<lng>")
    p_near.add_argument("--domain", choices=["air", "river", "radiation"], default=None)
    p_near.add_argument("--source", default=None)
    p_near.add_argument("--radius", type=float, default=100.0)
    p_near.add_argument("--limit", type=int, default=25)

    p_aqi = sub.add_parser("aqi")
    p_aqi.add_argument("--pm25", type=float, default=None)
    p_aqi.add_argument("--pm10", type=float, default=None)
    p_aqi.add_argument("--no2", type=float, default=None)
    p_aqi.add_argument("--o3", type=float, default=None)

    sub.add_parser("sources")

    args = parser.parse_args(argv)
    if args.cmd == "near":
        try:
            if len(args.coords) == 1 and "," in args.coords[0]:
                lat_s, lng_s = args.coords[0].split(",", 1)
                lat, lng = float(lat_s), float(lng_s)
            elif len(args.coords) >= 2:
                lat, lng = float(args.coords[0]), float(args.coords[1])
            else:
                raise ValueError("expected <lat> <lng> or <lat>,<lng>")
        except ValueError as ex:
            sys.stderr.write(f"Invalid coordinates: {ex}\n")
            return 1
        try:
            res = sensors_near(lat, lng, domain=args.domain, source=args.source, radius_km=args.radius, limit=args.limit)
        except ValueError as ex:
            sys.stderr.write(f"Invalid coordinates: {ex}\n")
            return 1
        print(json.dumps({"count": len(res), "isLive": False, "fallback": False, "errors": [], "sensors": res}, indent=2))
        return 0
    if args.cmd == "aqi":
        out = compute_aqi(pm25=args.pm25, pm10=args.pm10, no2=args.no2, o3=args.o3)
        if out is None:
            sys.stderr.write("At least one pollutant (--pm25, --pm10, --no2, --o3) is required\n")
            return 1
        print(json.dumps(out, indent=2))
        return 0
    if args.cmd == "sources":
        print(json.dumps(load_sources(), indent=2))
        return 0
    parser.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
