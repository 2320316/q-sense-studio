import copy
import csv
import math
import os
import platform
import time

import numpy as np
import torch
from torch.func import functional_call

from .diagnostics import snapshot
from .experiment import horizon_labels, prepare, shape_info
from .qt_model import Forecast, QuantumWeights, SoftmaxWeights, generated_parameters
from .quantum_trace import record
from .storage import read, save


def flood_forecast_stats(
    mu_cm: float,
    sigma_cm: float,
    cal_sigma_cm: float,
    val_nse: float | None,
    stage_iqr: float,
    flood_threshold_cm: float,
    base_stage_cm: float,
) -> dict:
    """Compute calibrated Flood Probability % and Confidence Meter % for a predicted stage."""
    eff_sigma = max(0.5, float(sigma_cm), float(cal_sigma_cm))
    z = (float(mu_cm) - float(flood_threshold_cm)) / eff_sigma
    p_exceed = 0.5 * (1.0 + math.erf(z / math.sqrt(2.0)))
    span = max(1.0, float(flood_threshold_cm) - float(base_stage_cm))
    sev = max(0.0, min(1.0, (float(mu_cm) - float(base_stage_cm)) / span))
    flood_prob = p_exceed if mu_cm >= flood_threshold_cm else max(p_exceed, 0.45 * (sev ** 2))
    flood_pct = round(max(0.0, min(100.0, 100.0 * flood_prob)), 1)

    sharpness = max(0.0, 1.0 - (1.96 * eff_sigma) / max(10.0, 2.5 * float(stage_iqr)))
    skill = max(0.0, min(1.0, float(val_nse) if val_nse is not None else 0.5))
    confidence_pct = round(max(5.0, min(99.0, 100.0 * (0.55 * sharpness + 0.45 * skill))), 1)
    alert = "CRITICAL" if flood_pct >= 70.0 else ("ADVISORY" if flood_pct >= 35.0 else "NORMAL")
    return {"flood_pct": flood_pct, "confidence_pct": confidence_pct, "alert": alert}


def metrics(y, p):
    diff = y - p
    denom = np.square(y - y.mean()).sum()
    return dict(
        mae=float(abs(diff).mean()),
        rmse=float(np.sqrt(np.mean(diff**2))),
        nse=float(1 - np.square(diff).sum() / denom) if denom else None,
    )


def atomic_weights(file, value):
    tmp = file.with_suffix(".tmp")
    torch.save(value, tmp)
    os.replace(tmp, file)


def tensors(prepared, device):
    raw = prepared["raw"]
    x, y, _ = raw[0]
    xm = x.mean(axis=(0, 1))
    xs = x.std(axis=(0, 1))
    xs[xs < 1e-8] = 1
    ym, ys = float(y.mean()), float(y.std()) or 1.0
    batches = [
        (
            torch.tensor((a - xm) / xs, dtype=torch.float32, device=device),
            torch.tensor((b - ym) / ys, dtype=torch.float32, device=device),
        )
        for a, b, _ in raw
    ]
    return batches, dict(
        feature_mean=xm.tolist(), feature_std=xs.tolist(), target_mean=ym, target_std=ys
    )


def baselines(c, p):
    x, y, idx = p["raw"][0]
    test, _, ids = p["raw"][-1]
    multi = bool(p.get("horizons"))
    p_idx = p.get("primary_idx", 0)
    y_fit = y[:, p_idx] if multi else y
    pred = {"persistence": p["origin"][-1]}
    if c.mode == "rainfall":
        seasons = p["ticks"][idx] % 36
        avg = [
            y_fit[seasons == i].mean() if (seasons == i).any() else y_fit.mean()
            for i in range(36)
        ]
        pred["seasonal_mean"] = np.take(avg, p["ticks"][ids + (p["horizon"] if multi else 0)] % 36)
    else:
        origin = ids if multi else (ids - p["horizon"])
        train_labels = (idx + p["horizon"]) if multi else idx
        test_labels = (ids + p["horizon"]) if multi else ids

        # Regression on lagged observations; all fit statistics use training windows.
        def design(a, label_ids):
            lagged = a.reshape(len(a), -1)
            if "stage_cm" not in p["names"]:
                end = label_ids[:, None] - p["horizon"]
                stage = p["feature_stage"][end - np.arange(c.lookback - 1, -1, -1)]
                lagged = np.column_stack((stage, lagged))
            return np.column_stack([np.ones(len(a)), lagged])

        train_design = design(x, train_labels)
        fit_rows = np.isfinite(train_design).all(axis=1)
        if not fit_rows.any():
            raise ValueError("ARX requires valid training stage history")
        coef = np.linalg.lstsq(train_design[fit_rows], y_fit[fit_rows], rcond=1e-8)[0]
        pred["arx"] = design(test, test_labels) @ coef
        lag = min(c.lookback - 1, 6 if c.mode == "local" else 1)
        old = p["y"][origin - lag]
        pred["rate_of_rise"] = (
            pred["persistence"] + (pred["persistence"] - old) * p["horizon"] / lag
        )
    return pred


class Halt(Exception):
    pass


def train_arm(c, p, arm, seed, dest, notify, halt, initial=None):
    torch.manual_seed(seed)
    shuffle = torch.Generator().manual_seed(seed)
    batches, scale = tensors(p, c.device)
    (x, y), (vx, vy), _ = batches
    multi = bool(p.get("horizons"))
    hs = p.get("horizons") or [p["horizon"]]
    h_labels = p.get("horizon_labels") or horizon_labels(c.mode, hs)
    p_idx = p.get("primary_idx", 0)
    n_h = len(hs)
    outputs = 2 * n_h if multi else 1
    size = shape_info(c, len(p["names"]), outputs=outputs)

    h = size["compact_hidden"] if arm == "compact" else c.hidden
    target = Forecast(x.shape[-1], h, outputs=outputs).to(c.device)
    generated = arm in ("qt", "softmax")
    if generated:
        target.requires_grad_(False)
        cls = QuantumWeights if arm == "qt" else SoftmaxWeights
        model = cls(size["weights"], c.depth, c.width).to(c.device)
    else:
        model = target
    head_offset = {}
    if initial:
        initial_state = torch.load(initial, map_location=c.device, weights_only=True)
        if generated:
            # Preserve the pretrained generator's encoder (matching shapes) and reset its generated head.
            cur_state = model.state_dict()
            compatible = {
                k: v
                for k, v in initial_state.items()
                if k in cur_state and cur_state[k].shape == v.shape
            }
            if len(compatible) == len(cur_state):
                model.load_state_dict(compatible)
            else:
                # Only transfer learned weights/biases when output/qubit count changes, keeping fresh circuit buffers.
                learned = {k: v for k, v in compatible.items() if k.startswith("mapper.") or k in ("angles", "logits")}
                model.load_state_dict(learned, strict=False)
            weights = generated_parameters(target, model)
            head_offset = {
                k: (v - weights[k]).detach()
                for k, v in target.named_parameters()
                if k.startswith("head.")
            }
        else:
            target.lstm.load_state_dict(
                {k[5:]: v for k, v in initial_state.items() if k.startswith("lstm.")}
            )

    def parameters():
        weights = generated_parameters(target, model)
        for k, v in head_offset.items():
            weights[k] = weights[k] + v
        return weights

    def predict(batch):
        if generated:
            return functional_call(target, parameters(), (batch,))
        return target(batch)

    optimizer = getattr(torch.optim, c.optimizer)(model.parameters(), lr=c.lr)
    scheduler = (
        torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, c.epochs), eta_min=c.lr * 0.1)
        if multi
        else None
    )
    ck = dest / "checkpoint.pt"
    start, best, best_epoch, best_state = 1, float("inf"), 0, None
    history = []
    if ck.exists():
        state = torch.load(ck, map_location="cpu", weights_only=True)
        model.load_state_dict(state["model"])
        optimizer.load_state_dict(state["optimizer"])
        if scheduler and state.get("scheduler"):
            scheduler.load_state_dict(state["scheduler"])
        shuffle.set_state(state["shuffle"])
        torch.set_rng_state(state["rng"])
        start, best, best_epoch, best_state, history = [
            state[k] for k in ("next", "best", "epoch", "best_state", "history")
        ]
    for epoch in range(start, c.epochs + 1):
        if c.patience and epoch - 1 - best_epoch >= c.patience:
            break
        halt()
        total = 0.0
        for indices in torch.randperm(len(x), generator=shuffle).split(c.batch):
            optimizer.zero_grad()
            out = predict(x[indices])
            yb = y[indices]
            if multi:
                mu = out[:, :n_h]
                log_var = torch.clamp(out[:, n_h:], -4.0, 3.0)
                err = yb - mu
                loss = 0.65 * torch.nn.functional.huber_loss(mu, yb, delta=1.0) + 0.35 * (
                    0.5 * (log_var + err.square() / torch.exp(log_var)).mean()
                )
            else:
                loss = torch.nn.functional.mse_loss(out, yb)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            total += loss.item() * len(indices)
        if scheduler:
            scheduler.step()
        with torch.no_grad():
            val_out = torch.cat([predict(chunk) for chunk in vx.split(512)])
            val_mu = val_out[:, :n_h] if multi else val_out
            score = (val_mu - vy).abs().mean().item()
        if not np.isfinite(score):
            raise ValueError(
                "Non-finite validation error; check input scale and learning rate"
            )
        if score < best:
            best, best_epoch, best_state = (
                score,
                epoch,
                copy.deepcopy(model.state_dict()),
            )
        history.append(
            dict(
                epoch=epoch, loss=total / len(x), validation=score * scale["target_std"]
            )
        )
        with torch.no_grad():
            weights = parameters() if generated else dict(target.named_parameters())
            diagnostics = snapshot(weights, x[0], p["names"], model, arm, epoch)
            save(dest / "diagnostics.json", diagnostics)
            if arm == "qt":
                record(
                    dest,
                    dict(
                        epoch=epoch,
                        validation=history[-1]["validation"],
                        loss=history[-1]["loss"],
                        **diagnostics["quantum"],
                    ),
                )
        atomic_weights(
            ck,
            dict(
                next=epoch + 1,
                model=model.state_dict(),
                optimizer=optimizer.state_dict(),
                scheduler=scheduler.state_dict() if scheduler else None,
                shuffle=shuffle.get_state(),
                rng=torch.get_rng_state(),
                best=best,
                epoch=best_epoch,
                best_state=best_state,
                history=history,
            ),
        )
        notify(history, best_epoch)
        halt()
    model.load_state_dict(best_state)
    atomic_weights(dest / "trained.pt", model.state_dict())
    with torch.no_grad():
        reference = predict(vx[:8]).cpu()
        if generated:
            target.load_state_dict(parameters())
        target.cpu()

        circuit = None
        if generated:
            probs = model.probabilities().cpu()
            values, indices = probs.topk(min(12, len(probs)))
            circuit = dict(
                qubits=size["qubits"],
                depth=c.depth,
                states=indices.tolist(),
                probabilities=values.tolist(),
                angles=model.angles.cpu().tolist() if arm == "qt" else [],
            )

        restored_probe = Forecast(len(p["names"]), h, outputs=outputs).eval()
        restored_probe.load_state_dict(target.state_dict())
        val_pred_raw = torch.cat([restored_probe(chunk.cpu()) for chunk in vx.split(512)])
        val_true_cm = (vy.cpu().numpy() * scale["target_std"] + scale["target_mean"]).reshape(-1, n_h)
        val_pred_cm = (
            (val_pred_raw[:, :n_h] if multi else val_pred_raw[:, None]).numpy() * scale["target_std"]
            + scale["target_mean"]
        )
        train_y_flat = p["raw"][0][1].reshape(-1)
        flood_thresh = (
            float(c.flood_threshold_cm)
            if c.flood_threshold_cm is not None
            else round(float(np.percentile(train_y_flat, 90)), 1)
        )
        base_stage = round(float(np.percentile(train_y_flat, 20)), 1)
        stage_iqr = max(5.0, float(np.percentile(train_y_flat, 75) - np.percentile(train_y_flat, 25)))

        val_nse_list, val_mae_list, cal_sigma_list = [], [], []
        for idx_h in range(n_h):
            m_val = metrics(val_true_cm[:, idx_h], val_pred_cm[:, idx_h])
            val_nse_list.append(m_val["nse"])
            val_mae_list.append(m_val["mae"])
            cal_sigma_list.append(round(float(m_val["rmse"]), 3))

        test_x_t, test_y_t = batches[-1]
        test_raw = torch.cat([restored_probe(t.cpu()) for t in test_x_t.split(512)])
        test_mu_cm = (
            (test_raw[:, :n_h] if multi else test_raw[:, None]).numpy() * scale["target_std"]
            + scale["target_mean"]
        )
        if multi:
            test_lv = torch.clamp(test_raw[:, n_h:], -4.0, 3.0)
            test_sig_cm = (torch.exp(0.5 * test_lv).numpy() * scale["target_std"])
        else:
            test_sig_cm = np.full_like(test_mu_cm, cal_sigma_list[0])
        test_true_cm = (test_y_t.cpu().numpy() * scale["target_std"] + scale["target_mean"]).reshape(-1, n_h)

        horizon_metrics = []
        for idx_h in range(n_h):
            m_test = metrics(test_true_cm[:, idx_h], test_mu_cm[:, idx_h])
            sample_stats = [
                flood_forecast_stats(
                    float(test_mu_cm[j, idx_h]),
                    float(test_sig_cm[j, idx_h]),
                    cal_sigma_list[idx_h],
                    val_nse_list[idx_h],
                    stage_iqr,
                    flood_thresh,
                    base_stage,
                )
                for j in np.linspace(0, len(test_mu_cm) - 1, min(200, len(test_mu_cm)), dtype=int)
            ]
            horizon_metrics.append(
                {
                    "step": hs[idx_h],
                    "label": h_labels[idx_h],
                    "mae": round(float(m_test["mae"]), 3),
                    "rmse": round(float(m_test["rmse"]), 3),
                    "nse": round(float(m_test["nse"]), 4) if m_test["nse"] is not None else None,
                    "val_mae": round(float(val_mae_list[idx_h]), 3),
                    "cal_sigma_cm": cal_sigma_list[idx_h],
                    "mean_flood_pct": round(float(np.mean([s["flood_pct"] for s in sample_stats])), 1),
                    "mean_confidence_pct": round(float(np.mean([s["confidence_pct"] for s in sample_stats])), 1),
                }
            )

        bundle = dict(
            features=p["names"],
            hidden=h,
            outputs=outputs,
            scale=scale,
            state_dict=target.state_dict(),
            circuit=circuit,
            mode=c.mode,
            site=c.site,
            horizon_steps=p["horizon"],
            horizons=hs,
            horizon_labels=h_labels,
            primary_idx=p_idx,
            lookback=c.lookback,
            unit="mm" if c.mode == "rainfall" else "cm",
            flood_threshold_cm=flood_thresh,
            base_stage_cm=base_stage,
            stage_iqr=stage_iqr,
            cal_sigma=cal_sigma_list,
            val_nse=val_nse_list,
            val_mae=val_mae_list,
            horizon_metrics=horizon_metrics,
        )
        atomic_weights(dest / "inference.pt", bundle)
        restored = Forecast(len(p["names"]), h, outputs=outputs).eval()
        restored.load_state_dict(
            torch.load(dest / "inference.pt", weights_only=True)["state_dict"]
        )
        torch.testing.assert_close(
            restored(vx[:8].cpu()), reference, atol=2e-4, rtol=2e-4
        )
        sample = vx[:1].cpu()
        restored(sample)
        clock = time.perf_counter()
        for _ in range(30):
            restored(sample)
        latency = (time.perf_counter() - clock) * 1000 / 30
        preds = test_mu_cm[:, p_idx].astype(float)
    if arm == "classical":
        save(
            dest / "validation_history.json",
            [
                {"epoch": row["epoch"], "validation": row["validation"]}
                for row in history
            ],
        )
    details = dict(
        best_epoch=best_epoch,
        trainable=sum(t.numel() for t in model.parameters() if t.requires_grad),
        exported=sum(t.numel() for t in restored.parameters()),
        bytes=(dest / "inference.pt").stat().st_size,
        latency_ms=latency,
        benchmark_device="CPU " + platform.machine(),
        circuit=circuit,
        flood_threshold_cm=flood_thresh,
        horizon_metrics=horizon_metrics,
    )
    return preds, details


def run(root, c, plan, notify, halt):
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(c.device == "cpu")
    for number, (fold, seed, arm, init) in enumerate(plan["specs"]):
        job = root / f"job-{number:03}"
        job.mkdir(exist_ok=True)
        if (job / "result.json").exists():
            continue
        halt()
        p = prepare(c, fold)

        def progress(history, best, phase="fit"):
            source = job if phase == "fit" else warm
            notify(
                dict(
                    job=number,
                    fold=fold,
                    seed=seed,
                    arm=arm,
                    init=init,
                    phase=phase,
                    history=history,
                    diagnostics=read(source / "diagnostics.json"),
                    best_epoch=best,
                )
            )

        initial = None
        if init == "transfer":
            warm = root / f"warm-{seed}-{arm}"
            warm.mkdir(exist_ok=True)
            if not (warm / "done.json").exists():
                w = prepare(c, warm=True)
                train_arm(
                    c,
                    w,
                    arm,
                    seed,
                    warm,
                    lambda a, b: progress(a, b, "hourly pretraining"),
                    halt,
                )
                save(
                    warm / "done.json",
                    dict(features=w["available"], source=c.warm_dataset),
                )
            initial = warm / "trained.pt"
        prediction, details = train_arm(c, p, arm, seed, job, progress, halt, initial)
        forecast = baselines(c, p)
        forecast[arm] = prediction
        _, raw_actual, raw_ids = p["raw"][-1]
        multi = bool(p.get("horizons"))
        p_idx = p.get("primary_idx", 0)
        actual = raw_actual[:, p_idx] if multi else raw_actual
        ids = (raw_ids + p["horizon"]) if multi else raw_ids
        with (job / "forecast.csv").open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(
                ["timestamp", "observed", "origin_stage", "origin_6h_ago", *forecast]
            )
            for j, i in enumerate(ids):
                past = i - 36
                prior = (
                    p["y"][past]
                    if c.mode == "local"
                    and past >= 0
                    and p["ticks"][i] - p["ticks"][past] == 36
                    else float("nan")
                )
                writer.writerow(
                    [
                        p["dates"][i].isoformat(),
                        actual[j],
                        p["origin"][-1][j],
                        prior,
                        *[v[j] for v in forecast.values()],
                    ]
                )
        summary = {}
        for k, v in forecast.items():
            valid = np.isfinite(v)
            summary[k] = metrics(actual[valid], v[valid]) if valid.any() else None
        save(
            job / "result.json",
            dict(
                job=number,
                arm=arm,
                fold=fold,
                seed=seed,
                init=init,
                metrics=summary,
                **details,
            ),
        )
