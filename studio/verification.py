"""Replay an exported model on its original test fold and stress it on repeated blocks."""

import csv
from pathlib import Path

import numpy as np
import torch
from pydantic import BaseModel, Field

from .experiment import Experiment, prepare
from .library import data
from .qt_model import Forecast
from .storage import digest, now, read, save


class TrialSettings(BaseModel):
    rounds: int = Field(default=20, ge=1, le=100)
    max_mae: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    outage_steps: int = Field(default=3, ge=1, le=144)
    noise_std: float = Field(default=0.25, gt=0, le=5, allow_inf_nan=False)
    seed: int = Field(default=42, ge=0, le=2**32 - 1)


@torch.inference_mode()
def verify(job: Path, settings: TrialSettings):
    root = job.parent
    result = read(job / "result.json")
    config = Experiment(**read(root / "config.json"))
    plan = read(root / "plan.json")
    if digest(data(config.dataset)[0]) != plan["source_sha256"]:
        raise ValueError("Dataset checksum differs from the training manifest")
    p = prepare(config, result["fold"])
    raw, truth, ids = p["raw"][-1]
    bundle = torch.load(job / "inference.pt", map_location="cpu", weights_only=True)
    if bundle["features"] != p["names"] or bundle["lookback"] != config.lookback:
        raise ValueError("Exported model input schema differs from the test fold")
    outputs = int(bundle.get("outputs", 1))
    multi = bool(p.get("horizons")) or outputs > 1
    p_idx = int(bundle.get("primary_idx", p.get("primary_idx", 0)))
    model = Forecast(len(p["names"]), bundle["hidden"], outputs=outputs).eval()
    model.load_state_dict(bundle["state_dict"])
    scale = bundle["scale"]
    x = torch.tensor(
        (raw - scale["feature_mean"]) / scale["feature_std"], dtype=torch.float32
    )

    def predict(values):
        preds = torch.cat([model(b) for b in values.split(128)]).numpy().astype(float)
        if preds.ndim == 2:
            preds = preds[:, p_idx]
        return preds * scale["target_std"] + scale["target_mean"]

    clean = predict(x)
    if getattr(truth, "ndim", 1) == 2:
        truth = truth[:, p_idx]
    target_ids = (ids + p["horizon"]) if multi else ids
    with (job / "forecast.csv").open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    if [r["timestamp"] for r in rows] != [p["dates"][i].isoformat() for i in target_ids]:
        raise ValueError("Archived forecast timestamps differ from the test fold")
    replay = bool(
        np.allclose(
            clean, [float(r[result["arm"]]) for r in rows], atol=2e-4, rtol=2e-4
        )
    )
    labels_match = bool(
        np.allclose(truth, [float(r["observed"]) for r in rows], atol=1e-8, rtol=1e-8)
    )
    baseline = p["origin"][-1]
    block = min(32, len(x))
    rng = np.random.default_rng(settings.seed)
    noise_rng = np.random.default_rng(np.random.SeedSequence(settings.seed).spawn(1)[0])
    outage_steps = min(settings.outage_steps, x.shape[1])

    def mae(values, actual):
        if not np.isfinite(values).all():
            return None
        return float(np.abs(values - actual).mean())

    rounds = []
    for _ in range(settings.rounds):
        start = int(rng.integers(len(x) - block + 1))
        section = slice(start, start + block)
        batch = x[section]
        # Simulate late delivery by carrying the entire previous feature vector forward.
        stale = batch.clone()
        stale[:, -1] = stale[:, -2]
        # A missing reading is imputed with the exported training mean (zero after scaling).
        outage = batch.clone()
        outage[:, -outage_steps:] = 0
        noise = noise_rng.normal(0, settings.noise_std, size=batch.shape).astype(
            np.float32
        )
        actual = truth[section]
        scores = {
            "clean": mae(clean[section], actual),
            "delay": mae(predict(stale), actual),
            "outage": mae(predict(outage), actual),
            "noise": mae(predict(batch + torch.from_numpy(noise)), actual),
        }
        repeated = predict(batch)
        stable = bool(np.allclose(repeated, clean[section], atol=2e-4, rtol=2e-4))
        rounds.append(
            {
                "start": rows[start]["timestamp"],
                "end": rows[start + block - 1]["timestamp"],
                "repeatable": stable,
                "finite": all(value is not None for value in scores.values()),
                "clean_mae": scores["clean"],
                "stale_mae": scores["delay"],
                "scenario_mae": scores,
            }
        )
    valid = np.isfinite(clean).all()
    comparable = np.isfinite(baseline)

    scenarios = {}
    for key in rounds[0]["scenario_mae"]:
        scores = [r["scenario_mae"][key] for r in rounds]
        complete = all(value is not None for value in scores)
        scenarios[key] = {
            "mean_mae": float(np.mean(scores)) if complete else None,
            "worst_mae": max(scores) if complete else None,
            "finite_rounds": sum(value is not None for value in scores),
            "within_limit": sum(
                value is not None and value <= settings.max_mae for value in scores
            )
            if settings.max_mae is not None
            else None,
        }

    report = {
        "created": now(),
        "model_sha256": digest(job / "inference.pt"),
        "source_sha256": plan["source_sha256"],
        "job": result["job"],
        "fold": result["fold"],
        "arm": result["arm"],
        "seed": settings.seed,
        "count": len(truth),
        "unit": bundle["unit"],
        "exported_matches": replay,
        "labels_match": labels_match,
        "passed": bool(
            valid
            and replay
            and labels_match
            and all(r["repeatable"] and r["finite"] for r in rounds)
        ),
        "mae": mae(clean, truth) if valid else None,
        "paired_count": int(comparable.sum()),
        "paired_mae": mae(clean[comparable], truth[comparable])
        if valid and comparable.any()
        else None,
        "baseline_mae": mae(baseline[comparable], truth[comparable])
        if comparable.any()
        else None,
        "max_mae": settings.max_mae,
        "within_limit": sum(
            r["stale_mae"] is not None and r["stale_mae"] <= settings.max_mae
            for r in rounds
        )
        if settings.max_mae is not None
        else None,
        "scenarios": scenarios,
        "outage_steps": outage_steps,
        "noise_std": settings.noise_std,
        "block": block,
        "rounds": rounds,
    }
    report["stress_passed"] = report["passed"] and (
        settings.max_mae is None
        or all(s["within_limit"] == len(rounds) for s in scenarios.values())
    )
    save(job / "verification.json", report)
    return report
