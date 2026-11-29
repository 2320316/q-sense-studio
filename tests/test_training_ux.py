"""Tests for QT-LSTM default focus, Barangay Wawa apparatus pull, and run deletion."""

from __future__ import annotations

import math
import os
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

_SANDBOX = tempfile.TemporaryDirectory(prefix="qsense-training-ux-")
os.environ.setdefault("QSENSE_HOME", _SANDBOX.name)

from studio import storage, weather, worker  # noqa: E402
from studio.experiment import Experiment  # noqa: E402
from studio.server import app  # noqa: E402

HEADERS = {"x-qsense": "studio"}


def _mock_era5_payload(start_date, end_date):
    total_hours = ((end_date - start_date).days + 1) * 24
    base = datetime(start_date.year, start_date.month, start_date.day, 0, 0)
    times, rain, temp, rh, pres = [], [], [], [], []
    for h in range(total_hours):
        t = base + timedelta(hours=h)
        times.append(t.strftime("%Y-%m-%dT%H:%M"))
        storm = 14.0 if (120 <= h <= 130 or 260 <= h <= 272) else (1.2 if h % 19 == 0 else 0.0)
        rain.append(storm)
        temp.append(26.5 + 3.2 * math.sin(2 * math.pi * (h % 24) / 24.0))
        rh.append(82.0 - 10.0 * math.sin(2 * math.pi * (h % 24) / 24.0))
        pres.append(1009.5 - 0.15 * storm)
    return (
        "https://archive-api.open-meteo.com/v1/archive?mock=era5",
        {
            "hourly": {
                "time": times,
                "precipitation": rain,
                "temperature_2m": temp,
                "relative_humidity_2m": rh,
                "surface_pressure": pres,
            }
        },
    )


class TrainingUxTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def setUp(self) -> None:
        for folder_name in ("datasets", "staged", "runs"):
            d = storage.ROOT / folder_name
            if d.exists():
                import shutil

                shutil.rmtree(d)

    def test_experiment_defaults_to_qt_only(self) -> None:
        cfg = Experiment(dataset="dummy")
        self.assertEqual(cfg.arms, ["qt"])

    def test_pull_wawa_apparatus_trains_qt_and_deletes_run(self) -> None:
        with patch.object(weather, "_fetch_wawa_era5_hourly", side_effect=_mock_era5_payload):
            res = self.client.post("/api/sources/wawa-apparatus/pull", json={"days": 14}, headers=HEADERS)
        self.assertEqual(res.status_code, 200)
        ds = res.json()
        self.assertEqual(ds["kind"], "stage")
        self.assertEqual(ds["provenance"], "era5_stage_proxy")
        self.assertEqual(ds["interval_minutes"], 10)
        self.assertEqual(ds["sites"], ["C1", "C2", "C3", "C4", "HQ"])
        for col in ("stage_cm", "rain_mm", "temp_c", "rh_pct", "pressure_hpa"):
            self.assertIn(col, ds["columns"])

        cfg = {
            "name": "QT-LSTM Wawa Test",
            "dataset": ds["id"],
            "mode": "local",
            "site": "C2",
            "arms": ["qt"],
            "lookback": 12,
            "horizon": 3,
            "hidden": 8,
            "depth": 2,
            "width": 12,
            "epochs": 1,
            "batch": 64,
            "lr": 0.005,
            "seeds": [42],
            "folds": 1,
        }
        prev = self.client.post("/api/preview", json=cfg, headers=HEADERS)
        self.assertEqual(prev.status_code, 200)
        self.assertEqual(prev.json()["jobs"], 1)

        enq = self.client.post("/api/runs", json=cfg, headers=HEADERS)
        self.assertEqual(enq.status_code, 200)
        run_id = enq.json()["id"]

        # Cannot delete while running
        state_path = storage.ROOT / "runs" / run_id / "state.json"
        st = storage.read(state_path)
        st["status"] = "running"
        storage.save(state_path, st)
        blocked = self.client.delete(f"/api/runs/{run_id}", headers=HEADERS)
        self.assertEqual(blocked.status_code, 422)
        self.assertIn("Pause or cancel", blocked.json()["detail"])

        # Restore queued status and run worker to completion
        st["status"] = "queued"
        storage.save(state_path, st)
        worker.execute(run_id)
        detail = self.client.get(f"/api/runs/{run_id}").json()
        self.assertEqual(detail["state"]["status"], "completed")
        self.assertEqual(len(detail["results"]), 1)
        self.assertEqual(detail["results"][0]["arm"], "qt")

        # Delete completed run succeeds and removes directory
        deleted = self.client.delete(f"/api/runs/{run_id}", headers=HEADERS)
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json(), {"deleted": run_id})
        self.assertFalse((storage.ROOT / "runs" / run_id).exists())

    def test_pull_decade_flood_and_train_hourly_5_sensors(self) -> None:
        def _mock_glofas(start_date, end_date):
            total_days = (end_date - start_date).days + 1
            times, q = [], []
            for d in range(total_days):
                dt = start_date + timedelta(days=d)
                times.append(dt.isoformat())
                q.append(2.5 + 1.8 * math.sin(d / 12.0))
            return (
                "https://flood-api.open-meteo.com/v1/flood?mock=glofas",
                {"daily": {"time": times, "river_discharge": q}},
            )

        with (
            patch.object(weather, "_fetch_wawa_era5_hourly", side_effect=_mock_era5_payload),
            patch.object(weather, "_fetch_wawa_glofas_daily", side_effect=_mock_glofas),
        ):
            res = self.client.post("/api/sources/wawa-decade-flood/pull", json={"years": 1}, headers=HEADERS)
        self.assertEqual(res.status_code, 200)
        ds = res.json()
        self.assertEqual(ds["kind"], "stage")
        self.assertEqual(ds["provenance"], "era5_glofas_flood_proxy")
        self.assertEqual(ds["interval_minutes"], 60)
        self.assertEqual(ds["sites"], ["C1", "C2", "C3", "C4", "HQ"])

        cfg = {
            "name": "QT-LSTM Decade Test",
            "dataset": ds["id"],
            "mode": "hourly",
            "site": "C2",
            "arms": ["qt"],
            "lookback": 12,
            "horizon": 3,
            "hidden": 8,
            "depth": 2,
            "width": 12,
            "epochs": 1,
            "batch": 64,
            "lr": 0.005,
            "seeds": [42],
            "folds": 1,
        }
        prev = self.client.post("/api/preview", json=cfg, headers=HEADERS)
        self.assertEqual(prev.status_code, 200)
        pbody = prev.json()
        for col in ("stage_cm", "rain_mm", "temp_c", "rh_pct", "pressure_hpa", "rain_6h_mm", "rain_24h_mm", "rise_cm_per_hour"):
            self.assertIn(col, pbody["features"])

        enq = self.client.post("/api/runs", json=cfg, headers=HEADERS)
        self.assertEqual(enq.status_code, 200)
        run_id = enq.json()["id"]
        worker.execute(run_id)
        detail = self.client.get(f"/api/runs/{run_id}").json()
        self.assertEqual(detail["state"]["status"], "completed")
        self.assertEqual(len(detail["results"]), 1)
        self.assertEqual(detail["results"][0]["arm"], "qt")


if __name__ == "__main__":
    unittest.main()
