import itertools
from datetime import datetime
from typing import Literal

import numpy as np
from pydantic import BaseModel, Field, model_validator

from .forecast_data import multi_horizon_windows, rainfall, stage, stage_all, windows
from .library import data

ARMS = ("qt", "classical", "compact", "softmax")


class Event(BaseModel):
    name: str
    start: datetime
    end: datetime


class Experiment(BaseModel):
    name: str = Field(default="Batangas rainfall pilot", min_length=1, max_length=120)
    dataset: str
    mode: Literal["rainfall", "hourly", "local"] = "rainfall"
    site: str = "PH04010"
    features: list[str] = []
    arms: list[Literal["qt", "classical", "compact", "softmax"]] = ["qt"]
    lookback: int = Field(default=12, ge=2, le=144)
    horizon: Literal[1, 3, 6] = 1
    horizons: list[int] = []
    flood_threshold_cm: float | None = None
    hidden: int = Field(default=16, ge=2, le=128)
    depth: int = Field(default=2, ge=1, le=8)
    width: int = Field(default=24, ge=2, le=128)
    epochs: int = Field(default=40, ge=1, le=2000)
    batch: int = Field(default=64, ge=1, le=2048)
    lr: float = Field(default=0.003, gt=0, le=1)
    optimizer: Literal["Adam", "AdamW", "SGD"] = "Adam"
    patience: int = Field(default=0, ge=0)
    seeds: list[int] = [42]
    device: Literal["cpu", "mps", "cuda"] = "cpu"
    val_start: str = ""
    test_start: str = ""
    folds: int = Field(default=1, ge=1, le=10)
    events: list[Event] = []
    threshold: float | None = None
    warm_dataset: str = ""
    warm_site: str = ""

    @model_validator(mode="after")
    def check(self):
        if (
            not self.arms
            or not self.seeds
            or len(self.seeds) > 20
            or len(set(self.seeds)) != len(self.seeds)
            or len(set(self.arms)) != len(self.arms)
        ):
            raise ValueError("Choose distinct arms and one to twenty distinct seeds")
        if bool(self.val_start) != bool(self.test_start):
            raise ValueError("Set both validation and test dates, or leave both blank")
        if self.horizons:
            clean_h = sorted({int(h) for h in self.horizons})
            if len(clean_h) != len(self.horizons) or len(clean_h) > 8:
                raise ValueError("Choose 1 to 8 distinct forecast horizon steps")
            if any(h < 1 or h > 168 * 6 for h in clean_h):
                raise ValueError("Each horizon step must be between 1 and 1,008 steps")
            self.horizons = clean_h
        if self.mode == "local" and self.site not in ("ALL", "HQ", "C1", "C2", "C3", "C4"):
            raise ValueError("Local telemetry sites are ALL, HQ, C1, C2, C3 or C4")
        if self.warm_dataset and (self.mode != "local" or not self.warm_site):
            raise ValueError("Transfer requires local mode and an hourly gauge ID")
        ordered = sorted(self.events, key=lambda e: e.start)
        if (
            any(e.end < e.start for e in ordered)
            or any(b.start <= a.end for a, b in zip(ordered, ordered[1:]))
            or len({e.name for e in ordered}) != len(ordered)
        ):
            raise ValueError(
                "Verified events need unique names and non-overlapping intervals"
            )
        return self


def source(c, warm=False):
    key = c.warm_dataset if warm else c.dataset
    path, info = data(key)
    if c.mode == "rainfall":
        if info["kind"] != "rainfall":
            raise ValueError("Rainfall pilot needs Batangas dekadal rainfall")
        dates, ticks, x, names = rainfall(path)
        y = x[:, 0]
    else:
        if info["kind"] != "stage":
            raise ValueError(
                "Import or map measured stage, interval rainfall, site, timestamp and QA columns first"
            )
        if info.get("provenance") == "synthetic" and not warm:
            raise ValueError("Synthetic stage is for historical warm starts only")
        site_arg = c.warm_site if warm else c.site
        if site_arg == "ALL" and not warm:
            _, bundles = stage_all(path, c.mode, include_weather=(c.mode == "hourly"))
            names = bundles[0][4]
            all_dates, all_ticks, all_x, all_y = [], [], [], []
            tick_offset = 0
            for _, dates_st, ticks_st, x_st, _, y_st in bundles:
                all_dates.extend(dates_st)
                shifted = ticks_st + tick_offset
                all_ticks.append(shifted)
                all_x.append(x_st)
                all_y.append(y_st)
                tick_offset = int(shifted[-1]) + 10000
            dates = all_dates
            ticks = np.concatenate(all_ticks, axis=0)
            x = np.vstack(all_x)
            y = np.concatenate(all_y, axis=0)
        else:
            dates, ticks, x, names, y = stage(
                path,
                "hourly" if warm else c.mode,
                site_arg,
                include_weather=(not warm and c.mode == "hourly"),
            )
    if not len(ticks) or (np.diff(ticks) <= 0).any():
        raise ValueError("No distinct ordered observations for this site")
    return dates, ticks, x, names, y


def partition(c, dates):
    n = len(dates)
    idx = lambda s: int(np.searchsorted(dates, datetime.fromisoformat(s)))
    val = idx(c.val_start) if c.val_start else int(0.55 * n if c.folds > 1 else 0.7 * n)
    test = (
        idx(c.test_start) if c.test_start else int(0.7 * n if c.folds > 1 else 0.85 * n)
    )

    def boundary(i):
        for e in c.events:
            if i < n and e.start < dates[i] <= e.end:
                return int(np.searchsorted(dates, e.start))
        return i

    edges = [boundary(i) for i in np.linspace(test, n, c.folds + 1, dtype=int)]
    # Keep temporally ordered test blocks and distribute complete verified
    # storms across them whenever enough events occur in the held-out period.
    eligible = (
        sorted(
            [e for e in c.events if dates[edges[0]] <= e.start <= dates[-1]],
            key=lambda e: e.start,
        )
        if 0 <= edges[0] < n
        else []
    )
    if c.folds > 1 and len(eligible) >= c.folds:
        for i in range(1, c.folds):
            cut = (i * len(eligible)) // c.folds
            left = int(np.searchsorted(dates, eligible[cut - 1].end, side="right"))
            right = int(np.searchsorted(dates, eligible[cut].start))
            edges[i] = min(right, max(edges[i], left))
    folds = []
    for i in range(c.folds):
        a = boundary(val) if i == 0 else edges[i - 1]
        bounds = (0, a, edges[i], edges[i + 1])
        if min(np.diff(bounds)) <= 0:
            raise ValueError("Chosen split dates or storm blocks produce an empty fold")
        folds.append(bounds)
    return folds


def horizon_labels(mode, horizons):
    step_min = 60 if mode == "hourly" else (14400 if mode == "rainfall" else 10)
    out = []
    for h in horizons:
        total_min = h * step_min
        if mode == "rainfall":
            out.append(f"+{h} dekad")
        elif total_min % 1440 == 0 and total_min >= 2880:
            days = total_min // 1440
            out.append(f"+{days}d")
        elif total_min % 60 == 0:
            hrs = total_min // 60
            out.append(f"+{hrs}h")
        else:
            out.append(f"+{total_min}m")
    return out


def shape_info(c, inputs, outputs=None):
    outputs = (2 * len(c.horizons) if c.horizons else 1) if outputs is None else int(outputs)

    def count(h):
        return 4 * h * (inputs + h + 2) + outputs * (h + 1)

    weights = count(c.hidden)
    qubits = (weights - 1).bit_length()
    budget = c.depth * qubits + c.width * (qubits + 3) + 1
    compact = min(range(1, c.hidden + 1), key=lambda h: abs(count(h) - budget))
    return dict(
        weights=weights,
        outputs=outputs,
        qubits=qubits,
        qt_trainable=budget,
        compact_hidden=compact,
        compact_trainable=count(compact),
        compact_difference=count(compact) - budget,
    )


def _prepare_all_stations(c, fold=0):
    path, info = data(c.dataset)
    if info["kind"] != "stage":
        raise ValueError(
            "Import or map measured stage, interval rainfall, site, timestamp and QA columns first"
        )
    if info.get("provenance") == "synthetic":
        raise ValueError("Synthetic stage is for historical warm starts only")
    stations, bundles = stage_all(path, c.mode, include_weather=(c.mode == "hourly"))
    available = bundles[0][4]
    names = c.features or available
    if len(set(names)) != len(names):
        raise ValueError("Duplicate features")
    if not set(names) <= set(available):
        raise ValueError("Unknown feature. Available: " + ", ".join(available))
    col_indices = [available.index(k) for k in names]

    warmup = 143 if c.mode == "local" else 0
    multi = bool(c.horizons)
    hs = sorted(c.horizons) if multi else []
    primary_idx = min(len(hs) - 1, 1 if len(hs) > 1 else 0) if multi else 0
    horizon = (
        hs[primary_idx]
        if multi
        else (c.horizon * (6 if c.mode == "local" else 1) if c.mode != "rainfall" else 1)
    )
    h_labels = horizon_labels(c.mode, hs) if multi else []

    split_xs, split_ys, split_ids, split_stations = ([], [], []), ([], [], []), ([], [], []), ([], [], [])
    all_dates, all_ticks, all_x, all_y = [], [], [], []
    row_offset = 0
    tick_offset = 0
    first_bounds_iso = None

    for sid, dates_st, ticks_st, x_st, avail_st, y_st in bundles:
        if avail_st != available:
            idx_map = [avail_st.index(k) for k in names]
            xx_st = x_st[:, idx_map]
        else:
            xx_st = x_st[:, col_indices]
        bounds_st = partition(c, dates_st)[fold]
        if first_bounds_iso is None:
            first_bounds_iso = [
                dates_st[i].isoformat() if i < len(dates_st) else dates_st[-1].isoformat()
                for i in bounds_st
            ]
        for s_idx, (a, b) in enumerate(zip(bounds_st, bounds_st[1:])):
            if multi:
                xs_s, ys_s, ids_s = multi_horizon_windows(ticks_st, xx_st, y_st, c.lookback, hs, a + warmup, b)
            else:
                xs_s, ys_s, ids_s = windows(ticks_st, xx_st, y_st, c.lookback, horizon, a + warmup, b)
            split_xs[s_idx].append(xs_s)
            split_ys[s_idx].append(ys_s)
            split_ids[s_idx].append(ids_s + row_offset)
            split_stations[s_idx].extend([sid] * len(ids_s))
        all_dates.extend(dates_st)
        shifted_ticks = ticks_st + tick_offset
        all_ticks.append(shifted_ticks)
        all_x.append(x_st)
        all_y.append(y_st)
        row_offset += len(dates_st)
        tick_offset = int(shifted_ticks[-1]) + 10000

    x_cat = np.vstack(all_x)
    raw = [
        (np.concatenate(split_xs[i], axis=0), np.concatenate(split_ys[i], axis=0), np.concatenate(split_ids[i], axis=0))
        for i in range(3)
    ]
    origin = [
        x_cat[ids, 0] if multi else x_cat[ids - horizon, 0]
        for _, _, ids in raw
    ]
    return dict(
        raw=raw,
        feature_stage=x_cat[:, 0],
        dates=all_dates,
        names=names,
        ticks=np.concatenate(all_ticks, axis=0),
        y=np.concatenate(all_y, axis=0),
        horizon=horizon,
        horizons=hs,
        horizon_labels=h_labels,
        primary_idx=primary_idx,
        origin=origin,
        available=available,
        stations=stations,
        station_rows=split_stations,
        bounds=first_bounds_iso or [],
    )


def prepare(c, fold=0, warm=False):
    if c.site == "ALL" and c.mode != "rainfall" and not warm:
        return _prepare_all_stations(c, fold=fold)
    dates, ticks, x, available, y = source(c, warm)
    names = c.features or (source(c)[3] if warm else available)
    if len(set(names)) != len(names):
        raise ValueError("Duplicate features")
    if not warm and not set(names) <= set(available):
        raise ValueError("Unknown feature. Available: " + ", ".join(available))
    if warm and not set(names).intersection(available):
        raise ValueError("Transfer requires at least one shared hourly feature")
    xx = np.column_stack(
        [
            x[:, available.index(k)] if k in available else np.zeros(len(x))
            for k in names
        ]
    )
    if warm:
        stop = np.searchsorted(dates, source(c)[0][0])
        dates, ticks, xx, y = dates[:stop], ticks[:stop], xx[:stop], y[:stop]
        bounds = (0, int(stop * 0.7), int(stop * 0.85), stop)
    else:
        bounds = partition(c, dates)[fold]
    warmup = 143 if c.mode == "local" and not warm else 0
    if c.horizons and not warm:
        hs = sorted(c.horizons)
        raw = [
            multi_horizon_windows(ticks, xx, y, c.lookback, hs, a + warmup, b)
            for a, b in zip(bounds, bounds[1:])
        ]
        primary_idx = min(len(hs) - 1, 1 if len(hs) > 1 else 0)
        horizon = hs[primary_idx]
        origin = [x[ids, 0] for _, _, ids in raw]
        h_labels = horizon_labels(c.mode, hs)
    else:
        hs = []
        primary_idx = 0
        horizon = (
            (c.horizon * (6 if c.mode == "local" and not warm else 1))
            if c.mode != "rainfall"
            else 1
        )
        raw = [
            windows(ticks, xx, y, c.lookback, horizon, a + warmup, b)
            for a, b in zip(bounds, bounds[1:])
        ]
        # Baselines use measured history even if the model omits stage from its predictors.
        origin = [x[ids - horizon, 0] for _, _, ids in raw]
        h_labels = []
    feature_stage = x[:, 0]
    return dict(
        raw=raw,
        feature_stage=feature_stage,
        dates=dates,
        names=names,
        ticks=ticks,
        y=y,
        horizon=horizon,
        horizons=hs,
        horizon_labels=h_labels,
        primary_idx=primary_idx,
        origin=origin,
        available=available,
        stations=[c.site],
        station_rows=[[c.site] * len(ids) for _, _, ids in raw],
        bounds=[
            dates[i].isoformat() if i < len(dates) else dates[-1].isoformat()
            for i in bounds
        ],
    )


def preview(c):
    p = prepare(c)
    folds = []
    for i in range(c.folds):
        seq = prepare(c, i) if i else p
        folds.append(
            dict(boundaries=seq["bounds"], windows=[len(y) for _, y, _ in seq["raw"]])
        )
    init = ["scratch", "transfer"] if c.warm_dataset else ["scratch"]
    if c.warm_dataset:
        prepare(c, warm=True)
    specs = list(itertools.product(range(c.folds), c.seeds, c.arms, init))
    return dict(
        folds=folds,
        features=p["names"],
        available=p["available"],
        horizons=p.get("horizons", []),
        horizon_labels=p.get("horizon_labels", []),
        jobs=len(specs),
        specs=specs,
        **shape_info(c, len(p["names"])),
    )
