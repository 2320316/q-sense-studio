"""Tests for 3D terrain, 5-parameter dataset merge, multi-horizon QT-LSTM, scenario projection, and qtlstm.pt export."""

from __future__ import annotations

import csv
import io
import math
import os
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import torch
from fastapi.testclient import TestClient
from PIL import Image

_SANDBOX = tempfile.TemporaryDirectory(prefix="qsense-flood-studio-")
os.environ.setdefault("QSENSE_HOME", _SANDBOX.name)

from studio import library, storage, terrain, worker  # noqa: E402
from studio.server import app  # noqa: E402

HEADERS = {"x-qsense": "studio"}


def _dummy_jpeg_bytes() -> bytes:
    img = Image.new("RGB", (256, 256), (30, 80, 60))
    buf = io.BytesIO()
    img.save(buf, format="JPEG")
    return buf.getvalue()


class FloodStudioTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def setUp(self) -> None:
        for folder_name in ("datasets", "staged", "runs", "terrain"):
            d = storage.ROOT / folder_name
            if d.exists():
                shutil.rmtree(d)

    def test_terrain_dem_and_satellite_texture_endpoints(self) -> None:
        with (
            patch.object(terrain, "_fetch_elevation_chunk", side_effect=lambda lats, lons: [12.5 + i * 0.2 for i in range(len(lats))]),
            patch.object(terrain, "_fetch_tile_bytes", return_value=_dummy_jpeg_bytes()),
        ):
            dem_res = self.client.get("/api/terrain/wawa?grid_size=24")
            self.assertEqual(dem_res.status_code, 200)
            dem = dem_res.json()
            self.assertEqual(dem["version"], "wawa_hq_z17")
            self.assertAlmostEqual(dem["center"]["lat"], 14.064146, places=5)
            self.assertAlmostEqual(dem["center"]["lon"], 121.0762477, places=5)
            self.assertEqual(dem["grid_size"], 24)
            self.assertEqual(len(dem["elevations"]), 24)
            for nid in ("HQ", "C1", "C2", "C3", "C4"):
                self.assertIn(nid, dem["nodes"])
                self.assertIn("elev_m", dem["nodes"][nid])
                self.assertIn("hop_distance_m", dem["nodes"][nid])
                if nid != "HQ":
                    self.assertLessEqual(dem["nodes"][nid]["hop_distance_m"], 250.0)
            self.assertIn(["HQ", "C1"], dem["links"])
            self.assertIn(["HQ", "C2"], dem["links"])
            self.assertFalse(dem["is_custom_nodes"])

            # Save manual node position inside bounds and confirm persistence
            custom_c1 = {"lat": 14.0645, "lon": 121.0749}
            put_res = self.client.put(
                "/api/terrain/wawa/nodes",
                json={"nodes": {**dem["nodes"], "C1": {**dem["nodes"]["C1"], **custom_c1}}},
                headers=HEADERS,
            )
            self.assertEqual(put_res.status_code, 200, put_res.text)
            self.assertTrue(put_res.json()["is_custom_nodes"])
            self.assertAlmostEqual(put_res.json()["nodes"]["C1"]["lat"], 14.0645, places=5)

            dem_after = self.client.get("/api/terrain/wawa?grid_size=24").json()
            self.assertTrue(dem_after["is_custom_nodes"])
            self.assertAlmostEqual(dem_after["nodes"]["C1"]["lat"], 14.0645, places=5)

            # Reject out-of-bounds coordinates
            bad_res = self.client.put(
                "/api/terrain/wawa/nodes",
                json={"nodes": {"C1": {"lat": 10.0, "lon": 120.0}}},
                headers=HEADERS,
            )
            self.assertEqual(bad_res.status_code, 422)

            # Reset back to researched optimal points
            rst_res = self.client.post("/api/terrain/wawa/nodes/reset", json={}, headers=HEADERS)
            self.assertEqual(rst_res.status_code, 200)
            self.assertFalse(rst_res.json()["is_custom_nodes"])
            self.assertAlmostEqual(rst_res.json()["nodes"]["C1"]["lat"], 14.064824, places=5)

            tex_res = self.client.get("/api/terrain/wawa/texture")
            self.assertEqual(tex_res.status_code, 200)
            self.assertIn("image/jpeg", tex_res.headers["content-type"])
            self.assertGreater(len(tex_res.content), 2000)

    def test_merge_five_params_timeline_multihorizon_scenario_and_qtlstm_export(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p_stage = Path(tmp) / "stage_rain.csv"
            p_met = Path(tmp) / "bme_dht.csv"
            start = datetime(2025, 1, 1, 0, 0)
            total_hours = 110 * 24  # 110 days hourly -> enough for +7d (168 steps) lookback+splits
            with p_stage.open("w", newline="") as f1, p_met.open("w", newline="") as f2:
                w1, w2 = csv.writer(f1), csv.writer(f2)
                w1.writerow(["timestamp", "site_id", "qa_flag", "stage_cm", "rain_mm"])
                w2.writerow(["timestamp", "site_id", "qa_flag", "pressure_hpa", "rh_pct", "temp_c"])
                lvl = 45.0
                for h in range(total_hours):
                    ts = (start + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M:%S")
                    storm = 16.0 if (h % 360 in range(120, 134)) else (0.5 if h % 29 == 0 else 0.0)
                    lvl = max(30.0, 45.0 + 0.90 * (lvl - 45.0) + 1.8 * storm)
                    w1.writerow([ts, "C2", "VALID", f"{lvl:.2f}", f"{storm:.2f}"])
                    w2.writerow([
                        ts,
                        "C2",
                        "VALID",
                        f"{1009.5 - 0.15 * storm:.2f}",
                        f"{80.0 - 8.0 * math.sin(2 * math.pi * (h % 24) / 24.0):.1f}",
                        f"{27.0 + 3.0 * math.sin(2 * math.pi * (h % 24) / 24.0):.2f}",
                    ])

            staged = library.inspect_files(Path(tmp))
            ids_by_name = {r["name"]: library.commit(r["id"])["id"] for r in staged}

        merge_res = self.client.post(
            "/api/library/merge",
            json={
                "name": "Wawa Merged 5-Param Hourly",
                "site": "C2",
                "sources": {
                    "stage_cm": {"dataset_id": ids_by_name["stage_rain.csv"], "column": "stage_cm", "site": "C2"},
                    "rain_mm": {"dataset_id": ids_by_name["stage_rain.csv"], "column": "rain_mm", "site": "C2"},
                    "pressure_hpa": {"dataset_id": ids_by_name["bme_dht.csv"], "column": "pressure_hpa", "site": "C2"},
                    "rh_pct": {"dataset_id": ids_by_name["bme_dht.csv"], "column": "rh_pct", "site": "C2"},
                    "temp_c": {"dataset_id": ids_by_name["bme_dht.csv"], "column": "temp_c", "site": "C2"},
                },
            },
            headers=HEADERS,
        )
        self.assertEqual(merge_res.status_code, 200)
        merged = merge_res.json()
        for col in ("stage_cm", "rain_mm", "pressure_hpa", "rh_pct", "temp_c"):
            self.assertIn(col, merged["columns"])

        tl_res = self.client.get(f"/api/library/{merged['id']}/timeline?site=C2&limit=120")
        self.assertEqual(tl_res.status_code, 200)
        tl = tl_res.json()
        self.assertGreater(len(tl["frames"]), 20)
        self.assertGreater(tl["stats"]["max_stage"], tl["stats"]["min_stage"])

        # Train multi-horizon QT-LSTM (+1h, +6h, +24h, +5d, +7d)
        horizons = [1, 6, 24, 120, 168]
        cfg = {
            "name": "QT-LSTM Multi-Horizon Flood Test",
            "dataset": merged["id"],
            "mode": "hourly",
            "site": "C2",
            "arms": ["qt"],
            "lookback": 12,
            "horizon": 3,
            "horizons": horizons,
            "hidden": 12,
            "depth": 2,
            "width": 16,
            "epochs": 2,
            "batch": 128,
            "lr": 0.004,
            "seeds": [42],
            "folds": 1,
        }
        prev = self.client.post("/api/preview", json=cfg, headers=HEADERS)
        self.assertEqual(prev.status_code, 200)
        pbody = prev.json()
        self.assertEqual(pbody["horizons"], horizons)
        self.assertEqual(pbody["horizon_labels"], ["+1h", "+6h", "+24h", "+5d", "+7d"])
        self.assertEqual(pbody["outputs"], 10)

        enq = self.client.post("/api/runs", json=cfg, headers=HEADERS)
        self.assertEqual(enq.status_code, 200)
        run_id = enq.json()["id"]
        worker.execute(run_id)

        detail = self.client.get(f"/api/runs/{run_id}").json()
        self.assertEqual(detail["state"]["status"], "completed")
        hm = detail["results"][0]["horizon_metrics"]
        self.assertEqual(len(hm), 5)
        for entry in hm:
            self.assertTrue(0.0 <= entry["mean_flood_pct"] <= 100.0)
            self.assertTrue(5.0 <= entry["mean_confidence_pct"] <= 99.0)

        # Scenario test projection (preset + exact origin_timestamp without TZ drift)
        scen_res = self.client.post(f"/api/runs/{run_id}/scenario", json={"preset": "peak_flood"}, headers=HEADERS)
        self.assertEqual(scen_res.status_code, 200, scen_res.text)
        scen = scen_res.json()
        self.assertEqual(len(scen["predictions"]), 5)
        self.assertEqual(len(scen["timeline"]), 12 + 5)
        for pr in scen["predictions"]:
            self.assertTrue(0.0 <= pr["flood_pct"] <= 100.0)
            self.assertTrue(5.0 <= pr["confidence_pct"] <= 99.0)

        picked_origin = scen["origin_timestamp"]
        exact_scen_res = self.client.post(
            f"/api/runs/{run_id}/scenario",
            json={"origin_timestamp": picked_origin},
            headers=HEADERS,
        )
        self.assertEqual(exact_scen_res.status_code, 200, exact_scen_res.text)
        self.assertEqual(exact_scen_res.json()["origin_timestamp"], picked_origin)

        # Replay verification on multi-horizon exported inference.pt
        verify_res = self.client.post(
            f"/api/runs/{run_id}/jobs/0/verify",
            json={"rounds": 3, "seed": 42},
            headers=HEADERS,
        )
        self.assertEqual(verify_res.status_code, 200, verify_res.text)
        vbody = verify_res.json()
        self.assertTrue(vbody["exported_matches"])
        self.assertTrue(vbody["labels_match"])
        self.assertTrue(vbody["passed"])

        # Export QT-LSTM (.pt) bundle
        dl_res = self.client.get(f"/api/runs/{run_id}/download/qtlstm.pt?job=0")
        self.assertEqual(dl_res.status_code, 200)
        self.assertIn("qsense-qtlstm.pt", dl_res.headers.get("content-disposition", ""))
        bundle = torch.load(io.BytesIO(dl_res.content), map_location="cpu", weights_only=True)
        self.assertEqual(bundle["horizons"], horizons)
        self.assertIn("state_dict", bundle)
        self.assertIn("circuit", bundle)
        self.assertIn("flood_threshold_cm", bundle)

    def test_prepared_preview_dataset_delete_and_all_station_training(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p_all = Path(tmp) / "wawa_all_stations.csv"
            start = datetime(2025, 3, 1, 0, 0)
            stations = ("HQ", "C1", "C2", "C3", "C4")
            with p_all.open("w", newline="") as f:
                w = csv.writer(f)
                w.writerow(["timestamp", "site_id", "qa_flag", "stage_cm", "rain_mm", "temp_c", "rh_pct", "pressure_hpa", "lat", "lon"])
                for h in range(42 * 24):
                    ts = (start + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M:%S")
                    rain = 12.0 if (h % 200 in range(40, 48)) else 0.0
                    for idx, st in enumerate(stations):
                        st_lvl = 36.0 + idx * 6.0 + (2.4 - idx * 0.2) * rain
                        w.writerow([
                            ts,
                            st,
                            "VALID",
                            f"{st_lvl:.2f}",
                            f"{rain:.2f}",
                            f"{27.5 + 0.1 * idx:.2f}",
                            "82.0",
                            "1008.5",
                            "14.064146",
                            "121.0762477",
                        ])
            rec = library.commit(library.inspect_files(Path(tmp))[0]["id"])

        prep_res = self.client.get(f"/api/library/{rec['id']}/prepared?limit=25")
        self.assertEqual(prep_res.status_code, 200)
        prep = prep_res.json()
        self.assertEqual(len(prep["rows"]), 25)
        self.assertEqual(set(prep["stations"]), {"HQ", "C1", "C2", "C3", "C4"})
        self.assertIn("rain_6h_mm", prep["columns"])
        self.assertIn("rise_cm_per_hour", prep["columns"])

        cfg = {
            "name": "All Stations Wawa Test",
            "dataset": rec["id"],
            "mode": "hourly",
            "site": "ALL",
            "arms": ["qt"],
            "lookback": 8,
            "horizon": 1,
            "horizons": [1, 6, 24],
            "hidden": 8,
            "depth": 1,
            "width": 12,
            "epochs": 2,
            "batch": 64,
            "seeds": [42],
            "folds": 1,
        }
        prev = self.client.post("/api/preview", json=cfg, headers=HEADERS)
        self.assertEqual(prev.status_code, 200, prev.text)
        pbody = prev.json()
        for st in stations:
            self.assertIn(f"site_{st}", pbody["features"])

        run_id = self.client.post("/api/runs", json=cfg, headers=HEADERS).json()["id"]
        # Queued run blocks dataset deletion (409)
        del_busy = self.client.delete(f"/api/library/{rec['id']}", headers=HEADERS)
        self.assertEqual(del_busy.status_code, 409)

        worker.execute(run_id)
        scen = self.client.post(f"/api/runs/{run_id}/scenario", json={"preset": "peak_flood"}, headers=HEADERS).json()
        self.assertEqual(set(scen["station_forecasts"].keys()), {"HQ", "C1", "C2", "C3", "C4"})

        svg_res = self.client.get(f"/api/runs/{run_id}/download/figure.svg?job=0")
        self.assertEqual(svg_res.status_code, 200)
        self.assertIn("image/svg+xml", svg_res.headers.get("content-type", ""))
        self.assertIn("<svg", svg_res.text)

        # Also verify Stage B local 10-min with site="ALL" completes report/statistics cleanly
        with tempfile.TemporaryDirectory() as tmp2:
            p_local = Path(tmp2) / "wawa_local_all.csv"
            start2 = datetime(2025, 4, 1, 0, 0)
            with p_local.open("w", newline="") as f:
                w = csv.writer(f)
                w.writerow(["timestamp", "site_id", "qa_flag", "stage_cm", "rain_mm", "temp_c", "rh_pct", "pressure_hpa", "lat", "lon"])
                for step_i in range(10 * 24 * 6):  # 10 days at 10-min cadence
                    ts = (start2 + timedelta(minutes=10 * step_i)).strftime("%Y-%m-%dT%H:%M:%S")
                    for idx, st in enumerate(stations):
                        w.writerow([ts, st, "VALID", f"{40.0 + idx + 0.05 * (step_i % 12):.2f}", "0.2", "28.0", "80.0", "1009.0", "14.064146", "121.0762477"])
            rec_loc = library.commit(library.inspect_files(Path(tmp2))[0]["id"])

        loc_cfg = {
            "name": "Local Stage B All Stations",
            "dataset": rec_loc["id"],
            "mode": "local",
            "site": "ALL",
            "arms": ["qt"],
            "lookback": 6,
            "horizon": 1,
            "horizons": [1, 6],
            "hidden": 6,
            "depth": 1,
            "width": 10,
            "epochs": 1,
            "batch": 64,
            "seeds": [42],
            "folds": 1,
        }
        loc_run_id = self.client.post("/api/runs", json=loc_cfg, headers=HEADERS).json()["id"]
        worker.execute(loc_run_id)
        loc_detail = self.client.get(f"/api/runs/{loc_run_id}").json()
        self.assertEqual(loc_detail["state"]["status"], "completed", loc_detail["state"].get("error"))

        # After completion, deleting the dataset succeeds; unknown ID returns 404
        del_ok = self.client.delete(f"/api/library/{rec['id']}", headers=HEADERS)
        self.assertEqual(del_ok.status_code, 200)
        self.assertEqual(self.client.get(f"/api/library/{rec['id']}").status_code, 422)
        self.assertEqual(self.client.delete("/api/library/nonexistent999", headers=HEADERS).status_code, 404)

    def test_transfer_learning_with_multi_horizon_qt_lstm(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p_warm = Path(tmp) / "warm_hourly.csv"
            warm_start = datetime(2025, 1, 1, 0, 0)
            with p_warm.open("w", newline="") as f:
                w = csv.writer(f)
                w.writerow(["timestamp", "site_id", "qa_flag", "stage_cm", "rain_mm"])
                for h in range(45 * 24):
                    ts = (warm_start + timedelta(hours=h)).strftime("%Y-%m-%dT%H:%M:%S")
                    w.writerow([ts, "WARM1", "VALID", f"{50.0 + 4.0 * math.sin(h / 12.0):.2f}", f"{1.2 if h % 20 == 0 else 0.0:.2f}"])

            p_local = Path(tmp) / "local_10min.csv"
            loc_start = datetime(2025, 3, 1, 0, 0)
            with p_local.open("w", newline="") as f:
                w = csv.writer(f)
                w.writerow(["timestamp", "site_id", "qa_flag", "stage_cm", "rain_mm", "temp_c", "rh_pct", "pressure_hpa"])
                for step_i in range(12 * 24 * 6):
                    ts = (loc_start + timedelta(minutes=10 * step_i)).strftime("%Y-%m-%dT%H:%M:%S")
                    w.writerow([ts, "C1", "VALID", f"{42.0 + 2.0 * math.sin(step_i / 18.0):.2f}", "0.3", "28.0", "81.0", "1008.8"])

            staged = library.inspect_files(Path(tmp))
            ids_by_name = {r["name"]: library.commit(r["id"])["id"] for r in staged}

        cfg = {
            "name": "Transfer Multi-Horizon Shape Test",
            "dataset": ids_by_name["local_10min.csv"],
            "mode": "local",
            "site": "C1",
            "warm_dataset": ids_by_name["warm_hourly.csv"],
            "warm_site": "WARM1",
            "arms": ["qt", "classical"],
            "lookback": 6,
            "horizon": 1,
            "horizons": [1, 6],
            "hidden": 6,
            "depth": 1,
            "width": 10,
            "epochs": 1,
            "batch": 64,
            "seeds": [42],
            "folds": 1,
        }
        enq = self.client.post("/api/runs", json=cfg, headers=HEADERS)
        self.assertEqual(enq.status_code, 200, enq.text)
        run_id = enq.json()["id"]
        worker.execute(run_id)
        detail = self.client.get(f"/api/runs/{run_id}").json()
        self.assertEqual(detail["state"]["status"], "completed", detail["state"].get("error"))
        self.assertEqual(len(detail["results"]), 4)  # 2 arms x (scratch + transfer)


if __name__ == "__main__":
    unittest.main()
