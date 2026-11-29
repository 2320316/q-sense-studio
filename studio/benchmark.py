"""CPU edge capacity, memory, and latency profiler for exported classical QT-LSTM / LSTM models."""

from __future__ import annotations

import io
import os
import platform
import time
import tracemalloc
from typing import List

import numpy as np
import torch
from pydantic import BaseModel, Field

from .qt_model import Forecast


class EdgeBenchmarkRequest(BaseModel):
    features: int = Field(default=8, ge=1, le=64)
    hidden_sizes: List[int] = Field(default=[16, 32, 64], min_length=1, max_length=6)
    lookbacks: List[int] = Field(default=[12, 36, 72], min_length=1, max_length=6)
    depth: int = Field(default=2, ge=1, le=8)
    width: int = Field(default=24, ge=2, le=128)
    runs: int = Field(default=25, ge=5, le=200)


def _lstm_param_count(features: int, hidden: int) -> int:
    return 4 * hidden * (features + hidden + 2) + hidden + 1


def run_edge_benchmark(req: EdgeBenchmarkRequest) -> dict:
    results = []
    for hidden in req.hidden_sizes:
        if not 2 <= hidden <= 128:
            raise ValueError("Hidden sizes must be between 2 and 128")
        model = Forecast(req.features, hidden).cpu().eval()
        exported = sum(p.numel() for p in model.parameters())
        qubits = max(1, (exported - 1).bit_length())
        qt_trainable = req.depth * qubits + req.width * (qubits + 3) + 1
        compression_pct = round(100.0 * (1.0 - qt_trainable / exported), 2)
        compact_hidden = min(
            range(1, hidden + 1),
            key=lambda h: abs(_lstm_param_count(req.features, h) - qt_trainable),
        )

        buf = io.BytesIO()
        torch.save(model.state_dict(), buf)
        size_kib = round(len(buf.getvalue()) / 1024.0, 2)

        for lookback in req.lookbacks:
            if not 2 <= lookback <= 144:
                raise ValueError("Lookbacks must be between 2 and 144")
            sample = torch.randn(1, lookback, req.features, dtype=torch.float32)
            with torch.no_grad():
                for _ in range(5):
                    _ = model(sample)
                tracemalloc.start()
                timings_ms = []
                for _ in range(req.runs):
                    t0 = time.perf_counter()
                    _ = model(sample)
                    timings_ms.append((time.perf_counter() - t0) * 1000.0)
                _, peak_bytes = tracemalloc.get_traced_memory()
                tracemalloc.stop()

            arr = np.asarray(timings_ms, dtype=float)
            results.append(
                {
                    "hidden": hidden,
                    "lookback": lookback,
                    "features": req.features,
                    "exported_weights": exported,
                    "qubits": qubits,
                    "qt_trainable": qt_trainable,
                    "compression_pct": compression_pct,
                    "compact_hidden": compact_hidden,
                    "compact_params": _lstm_param_count(req.features, compact_hidden),
                    "pt_size_kib": size_kib,
                    "peak_ram_kib": round(peak_bytes / 1024.0, 2),
                    "mean_ms": round(float(arr.mean()), 4),
                    "p95_ms": round(float(np.percentile(arr, 95)), 4),
                }
            )

    return {
        "host": {
            "platform": platform.platform(),
            "machine": platform.machine(),
            "cpu_count": os.cpu_count() or 1,
            "torch_version": torch.__version__,
            "device": "cpu",
            "runs_per_cell": req.runs,
        },
        "rows": results,
    }
