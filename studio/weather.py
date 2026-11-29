"""Collect hourly gridded precipitation as interval-ending rain for stage joins."""

import csv
import json
import math
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode

from pydantic import BaseModel, Field, model_validator

from . import storage
from .library import commit, inspect_files
from .sources import fetch

WAWA_NODES = {
    "HQ": {"lat": 14.064146, "lon": 121.0762477, "base": 36.0, "decay": 0.986, "gain": 1.15, "rain_scale": 1.00, "temp_bias": 0.0},
    "C1": {"lat": 14.064824, "lon": 121.0746520, "base": 55.0, "decay": 0.992, "gain": 0.95, "rain_scale": 0.97, "temp_bias": 0.3},
    "C2": {"lat": 14.065254, "lon": 121.0755380, "base": 42.0, "decay": 0.985, "gain": 1.35, "rain_scale": 1.02, "temp_bias": 0.1},
    "C3": {"lat": 14.066543, "lon": 121.0768670, "base": 30.0, "decay": 0.975, "gain": 1.80, "rain_scale": 1.06, "temp_bias": -0.3},
    "C4": {"lat": 14.063535, "lon": 121.0742090, "base": 46.0, "decay": 0.990, "gain": 1.40, "rain_scale": 0.98, "temp_bias": 0.2},
}

EXTRA_SOURCES = [
    dict(
        id="era5",
        name="ERA5 precipitation",
        provider="Open-Meteo · ECMWF",
        url="https://open-meteo.com/en/docs/historical-weather-api",
        kind="Hourly gridded reanalysis",
        area="Selected coordinates",
        group="additional",
        action="Collect",
    ),
    dict(
        id="power",
        name="POWER precipitation",
        provider="NASA POWER",
        url="https://power.larc.nasa.gov/docs/services/api/temporal/hourly/",
        kind="Hourly corrected precipitation",
        area="Selected coordinates",
        group="additional",
        action="Collect",
    ),
]


class WeatherQuery(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    start: date
    end: date

    @model_validator(mode="after")
    def dates(self):
        if (
            not 0 <= (self.end - self.start).days <= 365
            or self.end > datetime.now(timezone.utc).date()
        ):
            raise ValueError("Choose 1–366 historical UTC dates in chronological order")
        return self


def collect_weather(key, q):
    point = dict(latitude=q.latitude, longitude=q.longitude)
    if key == "era5":
        url = "https://archive-api.open-meteo.com/v1/archive?" + urlencode(
            dict(
                **point,
                start_date=q.start,
                end_date=q.end,
                hourly="precipitation",
                models="era5",
                timezone="GMT",
            )
        )
    elif key == "power":
        url = "https://power.larc.nasa.gov/api/temporal/hourly/point?" + urlencode(
            dict(
                **point,
                start=q.start.strftime("%Y%m%d"),
                end=q.end.strftime("%Y%m%d"),
                parameters="PRECTOTCORR",
                community="AG",
                format="JSON",
                **{"time-standard": "UTC"},
            )
        )
    else:
        raise ValueError("Unknown weather provider")
    with fetch(url) as response:
        payload = json.load(response)
    if key == "era5":
        if (
            payload["hourly_units"]["precipitation"] != "mm"
            or payload["utc_offset_seconds"] != 0
        ):
            raise ValueError("Unexpected ERA5 units or time zone")
        hourly = payload["hourly"]
        rows = [
            (datetime.fromisoformat(t), v)
            for t, v in zip(hourly["time"], hourly["precipitation"], strict=True)
        ]
    else:
        if (
            payload["parameters"]["PRECTOTCORR"]["units"] != "mm/hour"
            or payload["header"]["time_standard"] != "UTC"
        ):
            raise ValueError("Unexpected POWER units or time zone")
        fill = payload["header"]["fill_value"]
        # POWER labels the start of each 1-hour average. Stage joins use its end.
        rows = [
            (
                datetime.strptime(t, "%Y%m%d%H") + timedelta(hours=1),
                None if v == fill else v,
            )
            for t, v in sorted(
                payload["properties"]["parameter"]["PRECTOTCORR"].items()
            )
        ]
    if not any(v is not None and math.isfinite(v) and v >= 0 for _, v in rows):
        raise ValueError(
            "The provider returned no usable precipitation for these dates"
        )
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / f"{key}-{q.latitude}-{q.longitude}-{q.start}-{q.end}.csv"
        with path.open("w", newline="", encoding="utf8") as f:
            writer = csv.writer(f)
            writer.writerow(["timestamp", "rain_mm", "requested_lat", "requested_lon"])
            for t, v in rows:
                writer.writerow(
                    [
                        t.replace(tzinfo=timezone.utc).isoformat(),
                        v if v is not None and math.isfinite(v) and v >= 0 else "",
                        q.latitude,
                        q.longitude,
                    ]
                )
        return inspect_files(path.parent, url, provenance="gridded estimate")


class ApparatusPullRequest(BaseModel):
    days: int = Field(default=60, ge=14, le=180)


def _clean_series(values: list, default: float) -> list[float]:
    out = []
    last = default
    for v in values:
        if v is not None and math.isfinite(float(v)):
            last = float(v)
        out.append(last)
    return out


def _fetch_wawa_era5_hourly(start: date, end: date) -> tuple[str, dict]:
    url = "https://archive-api.open-meteo.com/v1/archive?" + urlencode(
        dict(
            latitude=14.064146,
            longitude=121.0762477,
            start_date=start.isoformat(),
            end_date=end.isoformat(),
            hourly="precipitation,temperature_2m,relative_humidity_2m,surface_pressure",
            models="era5",
            timezone="Asia/Manila",
        )
    )
    with fetch(url) as response:
        return url, json.load(response)


def collect_wawa_apparatus(days: int = 60) -> dict:
    """Pull historical Open-Meteo ERA5 weather for Barangay Wawa and synthesize coupled 10-min stage proxies."""
    end = datetime.now(timezone.utc).date() - timedelta(days=3)
    start = end - timedelta(days=days - 1)
    url, payload = _fetch_wawa_era5_hourly(start, end)
    hourly = payload.get("hourly") or {}
    times = hourly.get("time") or []
    if len(times) < 24:
        raise ValueError("Open-Meteo returned insufficient hourly observations for Barangay Wawa")

    precip = _clean_series(hourly.get("precipitation") or [], 0.0)
    temp_h = _clean_series(hourly.get("temperature_2m") or [], 27.5)
    rh_h = _clean_series(hourly.get("relative_humidity_2m") or [], 78.0)
    pres_h = _clean_series(hourly.get("surface_pressure") or [], 1009.0)

    step_times: list[str] = []
    step_rain: list[float] = []
    step_temp: list[float] = []
    step_rh: list[float] = []
    step_pres: list[float] = []

    sub_weights = (0.85, 0.95, 1.10, 1.15, 1.05, 0.90)  # mean = 1.0, smooths discrete hour jumps
    n_hours = len(times)
    for i in range(n_hours):
        t0 = datetime.fromisoformat(times[i]).replace(tzinfo=None, second=0, microsecond=0)
        j = min(i + 1, n_hours - 1)
        p_hr = max(0.0, precip[i])
        for s in range(6):
            frac = s / 6.0
            ts = t0 + timedelta(minutes=10 * s)
            step_times.append(ts.strftime("%Y-%m-%dT%H:%M:%S"))
            step_rain.append((p_hr / 6.0) * sub_weights[s])
            step_temp.append(temp_h[i] + frac * (temp_h[j] - temp_h[i]))
            step_rh.append(max(20.0, min(100.0, rh_h[i] + frac * (rh_h[j] - rh_h[i]))))
            step_pres.append(pres_h[i] + frac * (pres_h[j] - pres_h[i]))

    n_steps = len(step_times)
    stages: dict[str, list[float]] = {nid: [WAWA_NODES[nid]["base"]] * n_steps for nid in WAWA_NODES}
    rains: dict[str, list[float]] = {
        nid: [round(step_rain[k] * WAWA_NODES[nid]["rain_scale"], 3) for k in range(n_steps)]
        for nid in WAWA_NODES
    }

    # Deterministic coupled rainfall-runoff proxy anchored from HQ (Brgy Hall) -> C1, C2 (-> C3), C4
    for nid in ("C3", "C2", "C1", "HQ", "C4"):
        p = WAWA_NODES[nid]
        lvl = p["base"]
        out = [lvl] * n_steps
        for k in range(n_steps):
            prev_k = max(0, k - 1)
            upstream_drive = 0.0
            if nid == "C2":
                upstream_drive = 0.012 * max(0.0, stages["C3"][prev_k] - WAWA_NODES["C3"]["base"])
            elif nid == "HQ":
                upstream_drive = 0.008 * max(0.0, stages["C2"][prev_k] - WAWA_NODES["C2"]["base"])
            elif nid == "C4":
                upstream_drive = 0.008 * max(0.0, stages["HQ"][prev_k] - WAWA_NODES["HQ"]["base"]) + 0.006 * max(
                    0.0, stages["C1"][prev_k] - WAWA_NODES["C1"]["base"]
                )
            lvl = max(
                p["base"] * 0.85,
                min(
                    360.0,
                    p["base"] + p["decay"] * (lvl - p["base"]) + p["gain"] * rains[nid][k] + upstream_drive,
                ),
            )
            out[k] = round(lvl, 2)
        stages[nid] = out

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / f"wawa-apparatus-era5-{start.isoformat()}-{end.isoformat()}.csv"
        with path.open("w", newline="", encoding="utf8") as f:
            writer = csv.writer(f)
            writer.writerow(
                ["timestamp", "site_id", "qa_flag", "stage_cm", "rain_mm", "temp_c", "rh_pct", "pressure_hpa", "lat", "lon"]
            )
            for k in range(n_steps):
                for nid in ("HQ", "C1", "C2", "C3", "C4"):
                    p = WAWA_NODES[nid]
                    writer.writerow(
                        [
                            step_times[k],
                            nid,
                            "VALID",
                            stages[nid][k],
                            rains[nid][k],
                            round(step_temp[k] + p["temp_bias"], 2),
                            round(step_rh[k], 1),
                            round(step_pres[k], 2),
                            p["lat"],
                            p["lon"],
                        ]
                    )
        records = inspect_files(path.parent, url, provenance="era5_stage_proxy")
        note = (
            f"Barangay Hall of Wawa (HQ) + nodes C1–C4 Open-Meteo ERA5 weather (rain_mm, temp_c, rh_pct, pressure_hpa) + "
            f"hydrology-proxy stage_cm ({days} d · 10-min HQ, C1–C4). Practice dataset — not field ultrasonic logs."
        )
        return _commit_wawa_record(records[0], note)


class DecadeFloodPullRequest(BaseModel):
    years: int = Field(default=10, ge=1, le=20)


def _commit_wawa_record(rec: dict, note: str) -> dict:
    rec["note"] = note
    storage.save(storage.ROOT / "staged" / rec["id"] / "info.json", rec)
    committed = commit(rec["id"])
    committed["note"] = note
    storage.save(storage.ROOT / "datasets" / committed["id"] / "info.json", committed)
    return committed


def _fetch_wawa_glofas_daily(start: date, end: date) -> tuple[str, dict]:
    url = "https://flood-api.open-meteo.com/v1/flood?" + urlencode(
        dict(
            latitude=14.064146,
            longitude=121.0762477,
            daily="river_discharge",
            start_date=start.isoformat(),
            end_date=end.isoformat(),
        )
    )
    with fetch(url) as response:
        return url, json.load(response)


def collect_wawa_decade_flood(years: int = 10) -> dict:
    """Pull a multi-year (default 10-year) hourly ERA5 weather + GloFAS flood stage proxy across HQ & C1–C4."""
    end = datetime.now(timezone.utc).date() - timedelta(days=3)
    start = date(end.year - years, end.month, min(end.day, 28))
    era5_url, era5_payload = _fetch_wawa_era5_hourly(start, end)
    glofas_url, glofas_payload = _fetch_wawa_glofas_daily(start, end)

    hourly = era5_payload.get("hourly") or {}
    times = hourly.get("time") or []
    if len(times) < 24 * 30:
        raise ValueError("Open-Meteo ERA5 returned insufficient hourly rows for decade pull")

    precip = _clean_series(hourly.get("precipitation") or [], 0.0)
    temp_h = _clean_series(hourly.get("temperature_2m") or [], 27.5)
    rh_h = _clean_series(hourly.get("relative_humidity_2m") or [], 78.0)
    pres_h = _clean_series(hourly.get("surface_pressure") or [], 1009.0)

    daily = glofas_payload.get("daily") or {}
    q_times = daily.get("time") or []
    q_vals = _clean_series(daily.get("river_discharge") or [], 0.5)
    if not q_times:
        raise ValueError("Open-Meteo GloFAS flood API returned no daily discharge records")
    q_by_day = {date.fromisoformat(d): max(0.0, q) for d, q in zip(q_times, q_vals, strict=True)}
    default_q = float(sum(q_vals) / len(q_vals))

    station_order = ("HQ", "C1", "C2", "C3", "C4")
    flash_state = {nid: 0.0 for nid in station_order}
    rows_out = []
    seen_ts = set()
    for i, t_str in enumerate(times):
        t = datetime.fromisoformat(t_str).replace(tzinfo=None, second=0, microsecond=0)
        if t in seen_ts:
            continue
        seen_ts.add(t)
        ts_str = t.strftime("%Y-%m-%dT%H:%M:%S")
        d0 = t.date()
        d1 = d0 + timedelta(days=1)
        q0 = q_by_day.get(d0, default_q)
        q1 = q_by_day.get(d1, q0)
        q_interp = q0 + (t.hour / 24.0) * (q1 - q0)
        base_discharge_stage = 38.0 * (max(0.0, q_interp) ** 0.45)
        rain_base = max(0.0, precip[i])
        rh_base = rh_h[i]
        pres_base = pres_h[i]
        temp_base = temp_h[i]

        for nid in station_order:
            node = WAWA_NODES[nid]
            rain_mm = rain_base * node["rain_scale"]
            flash_state[nid] = 0.88 * flash_state[nid] + node["gain"] * 0.9 * rain_mm
            stage_cm = round(min(420.0, node["base"] * 0.85 + base_discharge_stage + flash_state[nid]), 2)
            rows_out.append(
                [
                    ts_str,
                    nid,
                    "VALID",
                    stage_cm,
                    round(rain_mm, 3),
                    round(temp_base + node["temp_bias"], 2),
                    round(max(20.0, min(100.0, rh_base)), 1),
                    round(pres_base, 2),
                    node["lat"],
                    node["lon"],
                ]
            )

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / f"wawa-flood-decade-era5-glofas-{start.isoformat()}-{end.isoformat()}.csv"
        with path.open("w", newline="", encoding="utf8") as f:
            writer = csv.writer(f)
            writer.writerow(
                ["timestamp", "site_id", "qa_flag", "stage_cm", "rain_mm", "temp_c", "rh_pct", "pressure_hpa", "lat", "lon"]
            )
            writer.writerows(rows_out)
        records = inspect_files(path.parent, f"{era5_url} & {glofas_url}", provenance="era5_glofas_flood_proxy")
        note = (
            f"Barangay Hall of Wawa HQ + nodes C1–C4 {years}-year flood dataset ({start.isoformat()} to {end.isoformat()}, {len(rows_out):,} hourly rows): "
            f"Open-Meteo ERA5 rainfall rate (rain_mm), pressure (pressure_hpa), temperature (temp_c) & humidity (rh_pct) "
            f"paired with GloFAS flood stage proxy (stage_cm). Practice/benchmark dataset — not field ultrasonic logs."
        )
        return _commit_wawa_record(records[0], note)
