"""Post-training flood scenario testing & 3D map projection inference."""

from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import torch

from .engine import flood_forecast_stats
from .experiment import Experiment, horizon_labels, prepare
from .qt_model import Forecast


def _apply_what_if(window: np.ndarray, features: list[str], req: dict) -> tuple[np.ndarray, bool]:
    w = window.copy()
    rain_scale = float(req.get("rain_scale", 1.0) or 1.0)
    pres_off = float(req.get("pressure_offset_hpa", 0.0) or 0.0)
    temp_off = float(req.get("temp_offset_c", 0.0) or 0.0)
    rh_off = float(req.get("rh_offset_pct", 0.0) or 0.0)
    stage_off = float(req.get("stage_offset_cm", 0.0) or 0.0)

    modified = (
        abs(rain_scale - 1.0) > 1e-6
        or abs(pres_off) > 1e-6
        or abs(temp_off) > 1e-6
        or abs(rh_off) > 1e-6
        or abs(stage_off) > 1e-6
    )

    for j, col in enumerate(features):
        if col in ("rain_mm", "rain_1h_mm", "rain_6h_mm", "rain_24h_mm") or col.endswith("_rain_mm"):
            w[:, j] = np.clip(w[:, j] * rain_scale, 0.0, 5000.0)
        elif col == "pressure_hpa":
            w[:, j] = np.clip(w[:, j] + pres_off, 850.0, 1080.0)
        elif col == "temp_c":
            w[:, j] = np.clip(w[:, j] + temp_off, -10.0, 55.0)
        elif col == "rh_pct":
            w[:, j] = np.clip(w[:, j] + rh_off, 5.0, 100.0)
        elif col == "stage_cm" or col.endswith("_stage_cm"):
            w[:, j] = np.clip(w[:, j] + stage_off, 0.0, 600.0)
    return w, modified


def run_scenario(run_root: Path, cfg_dict: dict, req: dict[str, Any]) -> dict:
    job_idx = int(req.get("job", 0) or 0)
    bundle_path = run_root / f"job-{job_idx:03}" / "inference.pt"
    if not bundle_path.exists():
        raise ValueError("Trained QT-LSTM inference.pt bundle not found for this run")

    bundle = torch.load(bundle_path, map_location="cpu", weights_only=True)
    c = Experiment(**cfg_dict)
    p = prepare(c)
    raw = p["raw"]
    dates = p["dates"]
    y_all = p["y"]
    features = list(bundle["features"])
    step_minutes = 60 if c.mode == "hourly" else (14400 if c.mode == "rainfall" else 10)

    # Collect candidate windows across test split (or validation+test)
    test_x, test_y, test_ids = raw[-1]
    val_x, val_y, val_ids = raw[1]
    station_rows = p.get("station_rows") or [[c.site] * len(raw[0][2]), [c.site] * len(val_ids), [c.site] * len(test_ids)]
    test_stations = station_rows[-1]
    val_stations = station_rows[1]
    stations_available = list(p.get("stations") or sorted(set(test_stations)))
    focus_site = (req.get("site") or ("HQ" if "HQ" in stations_available else stations_available[0])).strip()
    if focus_site not in stations_available:
        focus_site = stations_available[0]

    multi = bool(p.get("horizons"))
    hs = list(bundle.get("horizons") or [p["horizon"]])
    h_labels = list(bundle.get("horizon_labels") or horizon_labels(c.mode, hs))
    outputs = int(bundle.get("outputs", 1))
    n_h = len(hs)

    # Locate origin index in test_ids filtered to focus_site (or all if single station)
    origin_ts = (req.get("origin_timestamp") or "").strip()
    preset = (req.get("preset") or "peak_flood").strip()

    def _origin_idx_of(idx_val: int) -> int:
        return int(idx_val) if multi else int(idx_val - p["horizon"])

    focus_mask = [i for i, st in enumerate(test_stations) if st == focus_site] or list(range(len(test_ids)))
    peak_scores = np.max(test_y, axis=1) if multi else test_y
    peak_pos = focus_mask[int(np.argmax(peak_scores[focus_mask]))]
    latest_pos = focus_mask[-1]
    sorted_focus = sorted(focus_mask, key=lambda idx: float(peak_scores[idx]))
    mod_pos = sorted_focus[int(0.75 * max(0, len(sorted_focus) - 1))]

    chosen_x = test_x[peak_pos]
    chosen_origin = _origin_idx_of(test_ids[peak_pos])

    if origin_ts:
        all_candidates = [
            (test_x[k], _origin_idx_of(test_ids[k]))
            for k in focus_mask
        ] + [
            (val_x[k], _origin_idx_of(val_ids[k]))
            for k, st in enumerate(val_stations)
            if st == focus_site
        ]
        if not all_candidates:
            all_candidates = [(test_x[k], _origin_idx_of(test_ids[k])) for k in range(len(test_ids))]
        target_dt = datetime.fromisoformat(str(origin_ts).replace("Z", "+00:00")).replace(tzinfo=None)
        match = min(
            all_candidates,
            key=lambda item: abs((dates[item[1]].replace(tzinfo=None) - target_dt).total_seconds()),
        )
        chosen_x, chosen_origin = match
    elif preset == "latest":
        chosen_x = test_x[latest_pos]
        chosen_origin = _origin_idx_of(test_ids[latest_pos])
    elif preset == "moderate_storm":
        chosen_x = test_x[mod_pos]
        chosen_origin = _origin_idx_of(test_ids[mod_pos])

    scale = bundle["scale"]
    xm = np.asarray(scale["feature_mean"], dtype=np.float32)
    xs = np.asarray(scale["feature_std"], dtype=np.float32)
    ym = float(scale["target_mean"])
    ys = float(scale["target_std"])

    model = Forecast(len(features), int(bundle["hidden"]), outputs=outputs).eval()
    model.load_state_dict(bundle["state_dict"])

    def _infer_window(win_arr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        x_norm = torch.tensor(((win_arr - xm) / xs)[None, ...], dtype=torch.float32)
        with torch.no_grad():
            raw_out = model(x_norm)[0]
        if outputs > 1 and n_h * 2 == outputs:
            mu_v = (raw_out[:n_h].numpy() * ys) + ym
            sig_v = np.exp(0.5 * np.clip(raw_out[n_h:].numpy(), -4.0, 3.0)) * ys
        else:
            val_scalar = float(raw_out.item()) * ys + ym
            mu_v = np.array([val_scalar] * n_h, dtype=float)
            cal0 = (bundle.get("cal_sigma") or [max(1.0, ys * 0.1)])[0]
            sig_v = np.array([cal0] * n_h, dtype=float)
        return mu_v, sig_v

    window, modified = _apply_what_if(chosen_x, features, req)
    mu_vec, sig_vec = _infer_window(window)

    flood_thresh = float(bundle.get("flood_threshold_cm", float(np.percentile(y_all[np.isfinite(y_all)], 90))))
    base_stage = float(bundle.get("base_stage_cm", float(np.percentile(y_all[np.isfinite(y_all)], 20))))
    stage_iqr = float(bundle.get("stage_iqr", 15.0))
    cal_sigmas = list(bundle.get("cal_sigma") or [1.5] * n_h)
    val_nses = list(bundle.get("val_nse") or [0.85] * n_h)

    origin_dt = dates[chosen_origin]

    # Evaluate sibling stations at the exact same timestamp (for multi-station ALL runs)
    station_forecasts: dict[str, dict[str, Any]] = {}
    col_idx = {col: idx for idx, col in enumerate(features)}
    if len(stations_available) > 1:
        origin_epoch = origin_dt.timestamp()
        all_indexed = [
            (test_stations[k], test_x[k], _origin_idx_of(test_ids[k]))
            for k in range(len(test_ids))
        ] + [
            (val_stations[k], val_x[k], _origin_idx_of(val_ids[k]))
            for k in range(len(val_ids))
        ]
        for st_id in stations_available:
            st_cands = [item for item in all_indexed if item[0] == st_id]
            if not st_cands:
                continue
            _, st_win_raw, st_orig = min(st_cands, key=lambda it: abs(dates[it[2]].timestamp() - origin_epoch))
            st_win, _ = _apply_what_if(st_win_raw, features, req)
            st_mu, st_sig = _infer_window(st_win)
            st_stats = [
                flood_forecast_stats(
                    float(max(0.0, st_mu[k])),
                    float(st_sig[k]),
                    float(cal_sigmas[k] if k < len(cal_sigmas) else cal_sigmas[-1]),
                    val_nses[k] if k < len(val_nses) else val_nses[-1],
                    stage_iqr,
                    flood_thresh,
                    base_stage,
                )
                for k in range(n_h)
            ]
            st_origin_cm = round(float(st_win[-1, col_idx["stage_cm"]]), 2) if "stage_cm" in col_idx else base_stage
            station_forecasts[st_id] = {
                "site": st_id,
                "origin_stage_cm": st_origin_cm,
                "peak_flood_pct": max(s["flood_pct"] for s in st_stats),
                "horizon_flood_pcts": [s["flood_pct"] for s in st_stats],
                "horizon_stages_cm": [round(float(max(0.0, st_mu[k])), 2) for k in range(n_h)],
                "horizon_confidences": [s["confidence_pct"] for s in st_stats],
            }
    predictions = []
    errors = []
    for k in range(n_h):
        step = int(hs[k])
        target_idx = chosen_origin + step
        target_dt = origin_dt + timedelta(minutes=step * step_minutes)
        same_series = 0 <= target_idx < len(y_all) and dates[target_idx] == target_dt
        obs = (
            round(float(y_all[target_idx]), 2)
            if (not modified and same_series and np.isfinite(y_all[target_idx]))
            else None
        )
        pred_cm = round(float(max(0.0, mu_vec[k])), 2)
        stats = flood_forecast_stats(
            pred_cm,
            float(sig_vec[k]),
            float(cal_sigmas[k] if k < len(cal_sigmas) else cal_sigmas[-1]),
            val_nses[k] if k < len(val_nses) else val_nses[-1],
            stage_iqr,
            flood_thresh,
            base_stage,
        )
        err_cm = round(abs(pred_cm - obs), 2) if obs is not None else None
        if err_cm is not None:
            errors.append(err_cm)
        predictions.append(
            {
                "step": step,
                "label": h_labels[k],
                "target_timestamp": target_dt.strftime("%Y-%m-%dT%H:%M:%S"),
                "predicted_stage_cm": pred_cm,
                "observed_stage_cm": obs,
                "error_cm": err_cm,
                "station_flood_pcts": {
                    st_id: sf["horizon_flood_pcts"][k]
                    for st_id, sf in station_forecasts.items()
                } if station_forecasts else {},
                **stats,
            }
        )

    # Build timeline frames (lookback history + multi-horizon forecast) for 3D map animation
    last_rain = float(window[-1, col_idx["rain_mm"]]) if "rain_mm" in col_idx else 0.0
    last_temp = float(window[-1, col_idx["temp_c"]]) if "temp_c" in col_idx else 28.0
    last_rh = float(window[-1, col_idx["rh_pct"]]) if "rh_pct" in col_idx else 80.0
    last_pres = float(window[-1, col_idx["pressure_hpa"]]) if "pressure_hpa" in col_idx else 1009.0

    timeline = []
    lb_len = len(window)
    for t_i in range(lb_len):
        dt = dates[chosen_origin - (lb_len - 1 - t_i)]
        st_v = float(window[t_i, col_idx["stage_cm"]]) if "stage_cm" in col_idx else base_stage
        rn_v = float(window[t_i, col_idx["rain_mm"]]) if "rain_mm" in col_idx else 0.0
        obs_stats = flood_forecast_stats(st_v, 0.5, 0.5, 0.99, stage_iqr, flood_thresh, base_stage)
        timeline.append(
            {
                "timestamp": dt.strftime("%Y-%m-%dT%H:%M:%S"),
                "is_forecast": False,
                "lead_label": f"-{(lb_len - 1 - t_i) * step_minutes}m" if t_i < lb_len - 1 else "Origin (T₀)",
                "stage_cm": round(st_v, 2),
                "observed_stage_cm": round(st_v, 2) if not modified else None,
                "rain_mm": round(rn_v, 3),
                "temp_c": round(float(window[t_i, col_idx["temp_c"]]), 2) if "temp_c" in col_idx else last_temp,
                "rh_pct": round(float(window[t_i, col_idx["rh_pct"]]), 1) if "rh_pct" in col_idx else last_rh,
                "pressure_hpa": round(float(window[t_i, col_idx["pressure_hpa"]]), 2) if "pressure_hpa" in col_idx else last_pres,
                "flood_pct": obs_stats["flood_pct"],
                "confidence_pct": 100.0 if not modified else None,
            }
        )

    for pr in predictions:
        timeline.append(
            {
                "timestamp": pr["target_timestamp"],
                "is_forecast": True,
                "lead_label": pr["label"],
                "stage_cm": pr["predicted_stage_cm"],
                "observed_stage_cm": pr["observed_stage_cm"],
                "rain_mm": round(last_rain, 3),
                "temp_c": round(last_temp, 2),
                "rh_pct": round(last_rh, 1),
                "pressure_hpa": round(last_pres, 2),
                "flood_pct": pr["flood_pct"],
                "confidence_pct": pr["confidence_pct"],
                "station_flood_pcts": pr.get("station_flood_pcts") or {},
            }
        )

    origin_stage = float(window[-1, col_idx["stage_cm"]]) if "stage_cm" in col_idx else base_stage
    scenario_mae = round(float(np.mean(errors)), 2) if errors else None
    verified_ok = bool(scenario_mae is not None and scenario_mae <= max(4.0, 0.35 * stage_iqr))

    return {
        "focus_site": focus_site,
        "stations": stations_available,
        "station_forecasts": station_forecasts,
        "origin_timestamp": origin_dt.strftime("%Y-%m-%dT%H:%M:%S"),
        "origin_stage_cm": round(origin_stage, 2),
        "flood_threshold_cm": round(flood_thresh, 2),
        "base_stage_cm": round(base_stage, 2),
        "what_if_modified": modified,
        "scenario_mae_cm": scenario_mae,
        "verified_accurate": verified_ok if scenario_mae is not None else None,
        "available_presets": {
            "peak_flood": dates[_origin_idx_of(test_ids[peak_pos])].strftime("%Y-%m-%dT%H:%M:%S"),
            "moderate_storm": dates[_origin_idx_of(test_ids[mod_pos])].strftime("%Y-%m-%dT%H:%M:%S"),
            "latest": dates[_origin_idx_of(test_ids[latest_pos])].strftime("%Y-%m-%dT%H:%M:%S"),
        },
        "predictions": predictions,
        "timeline": timeline,
    }
