"""Build causal per-site feature sequences. NaNs and timestamp gaps mask windows."""

import csv
import math
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np


def dekad(date):
    if date.day not in (1, 11, 21):
        raise ValueError(f"Unexpected dekad date {date}")
    return 36 * date.year + 3 * (date.month - 1) + (date.day - 1) // 10


def rainfall(path):
    with Path(path).open(encoding="utf-8-sig") as f:
        rows = sorted(
            (
                r
                for r in csv.DictReader(f)
                if r.get("PCODE", "PH04010") == "PH04010" and r["version"] == "final"
            ),
            key=lambda r: r["date"],
        )
    dates = [datetime.fromisoformat(r["date"]) for r in rows]
    ticks = np.array([dekad(d) for d in dates])
    rain = np.array([float(r["rfh"]) for r in rows])
    if not np.isfinite(rain).all() or (rain < 0).any():
        raise ValueError("Invalid final rainfall")
    angle = (ticks % 36) * (2 * math.pi / 36)
    return (
        dates,
        ticks,
        np.column_stack((rain, np.sin(angle), np.cos(angle))),
        ["rain_mm", "season_sin", "season_cos"],
    )


def _fast_rolling_rain(ticks: np.ndarray, rain_vals: np.ndarray, width_steps: int) -> np.ndarray:
    """Compute exact width_steps backward rolling sum only when ticks are contiguous, else NaN."""
    n = len(rain_vals)
    out = np.full(n, np.nan, dtype=float)
    if width_steps <= 0 or n < width_steps:
        return out
    csum = np.empty(n + 1, dtype=float)
    csum[0] = 0.0
    valid = np.isfinite(rain_vals)
    clean_rain = np.where(valid, rain_vals, 0.0)
    np.cumsum(clean_rain, out=csum[1:])
    nan_csum = np.empty(n + 1, dtype=int)
    nan_csum[0] = 0
    np.cumsum(~valid, out=nan_csum[1:])
    idx = np.arange(width_steps - 1, n)
    prev = idx - (width_steps - 1)
    contiguous = (ticks[idx] - ticks[prev]) == (width_steps - 1)
    no_nans = (nan_csum[idx + 1] - nan_csum[prev]) == 0
    ok = contiguous & no_nans
    valid_idx = idx[ok]
    valid_prev = prev[ok]
    out[valid_idx] = csum[valid_idx + 1] - csum[valid_prev]
    return out


def _read_stage_series(path, mode, include_weather=False):
    minutes = 60 if mode == "hourly" else 10
    base = ["stage_cm", "rain_mm"]
    if mode == "local":
        base += ["temp_c", "rh_pct", "pressure_hpa"]
    series = {}
    with Path(path).open(encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        fieldnames = reader.fieldnames or []
        required = {"timestamp", "site_id", "qa_flag", *base}
        missing = required.difference(fieldnames)
        if missing:
            raise ValueError(f"Missing columns {sorted(missing)}")
        if mode == "hourly" and include_weather:
            base += [c for c in ("temp_c", "rh_pct", "pressure_hpa") if c in fieldnames]
        for r in reader:
            t = datetime.fromisoformat(r["timestamp"])
            if t.tzinfo or t.second or t.microsecond or t.minute % minutes:
                raise ValueError(f"Expected aligned Manila local time, received {t}")
            key = (r["site_id"], t)
            if key in series:
                raise ValueError(f"Duplicate site/time {key}")
            ok = r["qa_flag"] in ("VALID", "INTERPOLATED")
            values = [float(r[k]) if ok and r[k].strip() else np.nan for k in base]
            series[key] = (values, r["qa_flag"] == "VALID")
    return minutes, base, series


def _station_arrays(station_id, minutes, base, series, include_weather=False, mode="local", all_stations=None):
    dates = sorted(t for station, t in series if station == station_id)
    if not dates:
        raise ValueError(f"No rows for site {station_id}")
    step = timedelta(minutes=minutes)
    ticks = np.array([(t - dates[0]) // step for t in dates])
    values = np.array([series[station_id, t][0] for t in dates])
    targets = np.array(
        [series[station_id, t][0][0] if series[station_id, t][1] else np.nan for t in dates]
    )
    features = list(values.T)
    names = list(base)

    if mode == "local" or (mode == "hourly" and include_weather):
        steps_per_hour = 60 // minutes
        roll_hours = (1, 6, 24) if mode == "local" else (6, 24)
        for hours in roll_hours:
            features.append(_fast_rolling_rain(ticks, values[:, 1], hours * steps_per_hour))
            names.append(f"rain_{hours}h_mm")
        rise = np.full(len(dates), np.nan, dtype=float)
        if len(dates) > 1:
            contiguous = (ticks[1:] - ticks[:-1]) == 1
            rise[1:] = np.where(contiguous, (values[1:, 0] - values[:-1, 0]) * steps_per_hour, np.nan)
        features.append(rise)
        names.append("rise_cm_per_hour")

    if all_stations is not None:
        for sid in all_stations:
            features.append(np.full(len(dates), 1.0 if sid == station_id else 0.0, dtype=float))
            names.append(f"site_{sid}")
    elif mode == "local":
        nanrow = ([np.nan] * len(base), False)
        links = {"C2": [("C3", 0), ("C3", 1)], "C4": [("C2", 0), ("C1", 0)]}
        for upstream, col in links.get(station_id, []):
            features.append(np.array([series.get((upstream, t - step), nanrow)[0][col] for t in dates]))
            names.append(f"{upstream}_lag1_{base[col]}")
    return dates, ticks, np.column_stack(features), names, targets


def stage(path, mode, site, include_weather=False):
    # Local files use a common Manila civil time and an interval-ending timestamp.
    minutes, base, series = _read_stage_series(path, mode, include_weather=include_weather)
    return _station_arrays(
        site,
        minutes,
        base,
        series,
        include_weather=include_weather,
        mode=mode,
        all_stations=None,
    )


def stage_all(path, mode, include_weather=False):
    """Build causal feature arrays for EVERY station in the file using a unified feature schema."""
    minutes, base, series = _read_stage_series(path, mode, include_weather=include_weather)
    stations = sorted({station for station, _ in series})
    if not stations:
        raise ValueError("No stations found in dataset")
    bundles = []
    for sid in stations:
        dates, ticks, x, names, targets = _station_arrays(
            sid,
            minutes,
            base,
            series,
            include_weather=include_weather,
            mode=mode,
            all_stations=stations,
        )
        if not len(ticks) or (np.diff(ticks) <= 0).any():
            continue
        bundles.append((sid, dates, ticks, x, names, targets))
    if not bundles:
        raise ValueError("No valid ordered station series found in dataset")
    return stations, bundles


def windows(ticks, features, targets, lookback, horizon, start, end):
    xs, ys, ids = [], [], []
    for label in range(start + lookback + horizon - 1, end):
        origin = label - horizon
        first = origin - lookback + 1
        x = features[first : origin + 1]
        if ticks[label] - ticks[first] != label - first:
            continue
        if np.isfinite(x).all() and np.isfinite(targets[label]):
            xs.append(x)
            ys.append(targets[label])
            ids.append(label)
    if not xs:
        raise ValueError(
            "No complete windows in a split. Check dates, coverage, QA and upstream features."
        )
    return np.array(xs), np.array(ys), np.array(ids)


def multi_horizon_windows(ticks, features, targets, lookback, horizons, start, end):
    xs, ys, ids = [], [], []
    max_h = max(horizons)
    limit = end - max_h
    for origin in range(start + lookback - 1, limit):
        first = origin - lookback + 1
        last = origin + max_h
        if ticks[last] - ticks[first] != last - first:
            continue
        x = features[first : origin + 1]
        y_vec = [targets[origin + h] for h in horizons]
        if np.isfinite(x).all() and np.isfinite(y_vec).all():
            xs.append(x)
            ys.append(y_vec)
            ids.append(origin)
    if not xs:
        raise ValueError(
            "No complete multi-horizon windows in a split. Check date range, lookback, and max lead horizon."
        )
    return np.array(xs), np.array(ys), np.array(ids)
