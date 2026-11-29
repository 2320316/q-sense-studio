"""Tests for the 7-Suite Apparatus Lab (T1-T7) and Edge Capacity Profiler."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

_SANDBOX = tempfile.TemporaryDirectory(prefix="qsense-apparatus-test-")
os.environ["QSENSE_HOME"] = _SANDBOX.name

from studio import apparatus, storage  # noqa: E402
from studio.server import app  # noqa: E402

HEADERS = {"x-qsense": "studio"}


class ApparatusAndBenchmarkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        storage.ROOT = Path(_SANDBOX.name).resolve()
        cls.client = TestClient(app)

    def setUp(self) -> None:
        app_dir = storage.ROOT / "apparatus"
        if app_dir.exists():
            for p in app_dir.glob("*.json"):
                p.unlink()

    def test_status_starts_in_progress_with_gate0_digital_checks(self) -> None:
        res = self.client.get("/api/apparatus/status")
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["certified_nodes"], 0)
        self.assertEqual(body["total_field_nodes"], 4)
        self.assertEqual(len(body["digital_gate0"]), 5)
        self.assertTrue(all(g["status"] == "PASSED" for g in body["digital_gate0"]))
        self.assertEqual(body["units"]["C1"]["gate1_status"], "IN_PROGRESS")
        self.assertEqual(body["units"]["C1"]["gate2_status"], "PENDING")

    def test_t1_synthetic_pass_and_metrology_fail_metrics(self) -> None:
        fx = self.client.get("/api/apparatus/fixture/T1")
        self.assertEqual(fx.status_code, 200)
        payload = fx.json()
        self.assertTrue(payload["is_synthetic"])

        ok = self.client.post("/api/apparatus/node/C1/suite/T1", json=payload, headers=HEADERS)
        self.assertEqual(ok.status_code, 200)
        t1 = ok.json()["suites"]["T1"]
        self.assertEqual(t1["status"], "PASS")
        self.assertTrue(t1["is_synthetic"])
        self.assertIsNone(t1["remediation"])
        summary = t1["summary"]
        for key in (
            "mae_cm",
            "loa_low_cm",
            "loa_high_cm",
            "r2",
            "bias_removed_cm",
            "k_cal_empirical",
            "mean_catch_ratio",
        ):
            self.assertIn(key, summary)
            self.assertIsNotNone(summary[key])
        self.assertLessEqual(summary["mae_cm"], 1.0)
        self.assertGreaterEqual(summary["r2"], 0.995)
        self.assertGreater(summary["bias_removed_cm"], 0.0)

        # Introduce repeatability failure (> 0.30 cm) and stage error failure
        bad_payload = dict(payload)
        bad_payload["is_synthetic"] = False
        bad_pts = [dict(pt) for pt in payload["points"]]
        bad_pts[0]["repeat_sd_cm"] = 0.45
        bad_pts[1]["t_echo_ms"] = bad_pts[1]["t_echo_ms"] + 0.50
        bad_payload["points"] = bad_pts

        bad = self.client.post("/api/apparatus/node/C1/suite/T1", json=bad_payload, headers=HEADERS)
        self.assertEqual(bad.status_code, 200)
        bad_t1 = bad.json()["suites"]["T1"]
        self.assertEqual(bad_t1["status"], "FAIL")
        self.assertEqual(bad_t1["remediation"], apparatus.REMEDIATIONS["T1"])
        self.assertEqual(bad.json()["gate1_status"], "BLOCKED")

    def test_gate1_rollup_t1_through_t6_pass_fail_and_certify(self) -> None:
        # Before all T1..T6 pass, Gate 1 remains IN_PROGRESS
        t2_fx = self.client.get("/api/apparatus/fixture/T2").json()
        r = self.client.post("/api/apparatus/node/C1/suite/T2", json=t2_fx, headers=HEADERS)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["suites"]["T2"]["status"], "PASS")
        self.assertEqual(r.json()["gate1_status"], "IN_PROGRESS")

        # T3 failing deployed hop (<90% PDR) blocks Gate 1
        t3_bad = self.client.get("/api/apparatus/fixture/T3").json()
        t3_bad["links"][-1]["n_rx"] = 850
        r = self.client.post("/api/apparatus/node/C1/suite/T3", json=t3_bad, headers=HEADERS)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["suites"]["T3"]["status"], "FAIL")
        self.assertEqual(r.json()["suites"]["T3"]["remediation"], apparatus.REMEDIATIONS["T3"])
        self.assertEqual(r.json()["gate1_status"], "BLOCKED")

        # T4 ingress fail check
        t4_bad = self.client.get("/api/apparatus/fixture/T4").json()
        t4_bad["strip_ingress_count"] = 1
        r = self.client.post("/api/apparatus/node/C1/suite/T4", json=t4_bad, headers=HEADERS)
        self.assertEqual(r.json()["suites"]["T4"]["status"], "FAIL")

        # T5 SQLite write error fail check
        t5_bad = self.client.get("/api/apparatus/fixture/T5").json()
        t5_bad["sqlite_write_errors"] = 1
        r = self.client.post("/api/apparatus/node/C1/suite/T5", json=t5_bad, headers=HEADERS)
        self.assertEqual(r.json()["suites"]["T5"]["status"], "FAIL")

        # T6 LTE SMS lag >= 120s fail check
        t6_bad = self.client.get("/api/apparatus/fixture/T6").json()
        t6_bad["lte_sms_lag_s"] = 135.0
        r = self.client.post("/api/apparatus/node/C1/suite/T6", json=t6_bad, headers=HEADERS)
        self.assertEqual(r.json()["suites"]["T6"]["status"], "FAIL")

        # Now pass all T1..T6 and verify Gate 1 becomes CERTIFIED
        for sid in ("T1", "T2", "T3", "T4", "T5", "T6"):
            fx = self.client.get(f"/api/apparatus/fixture/{sid}").json()
            res = self.client.post(f"/api/apparatus/node/C1/suite/{sid}", json=fx, headers=HEADERS)
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json()["suites"][sid]["status"], "PASS")

        node = self.client.get("/api/apparatus/node/C1").json()
        self.assertEqual(node["gate1_status"], "CERTIFIED")
        summary = self.client.get("/api/apparatus/status").json()
        self.assertEqual(summary["certified_nodes"], 1)

        # Clearing one suite reverts Gate 1 to IN_PROGRESS
        cleared = self.client.delete("/api/apparatus/node/C1/suite/T4", headers=HEADERS)
        self.assertEqual(cleared.status_code, 200)
        self.assertEqual(cleared.json()["gate1_status"], "IN_PROGRESS")

    def test_t7_manual_and_csv_upload_templates_and_report(self) -> None:
        # Template T1 CSV
        tpl = self.client.get("/api/apparatus/template/T1.csv")
        self.assertEqual(tpl.status_code, 200)
        self.assertIn("text/csv", tpl.headers["content-type"])
        self.assertIn("d_ref_m", tpl.text)

        # Manual T7 Gate 2 pass + fail
        t7_fx = self.client.get("/api/apparatus/fixture/T7").json()
        ok = self.client.post("/api/apparatus/node/C1/suite/T7", json=t7_fx, headers=HEADERS)
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.json()["gate2_status"], "CERTIFIED")

        t7_bad = dict(t7_fx)
        t7_bad["storm_c_valid_pct"] = 84.0
        bad = self.client.post("/api/apparatus/node/C1/suite/T7", json=t7_bad, headers=HEADERS)
        self.assertEqual(bad.json()["gate2_status"], "BLOCKED")
        self.assertEqual(bad.json()["suites"]["T7"]["remediation"], apparatus.REMEDIATIONS["T7"])

        # CSV upload for T7 Gate 2 (valid rows passing thresholds)
        csv_rows = ["timestamp,qa_flag,water_level_cm,enc_rh_pct,battery_volts"]
        for i in range(20):
            csv_rows.append(f"2027-01-10T00:{i:02d}:00+00:00,VALID,{42.0 + i * 0.1:.1f},71.5,12.4")
        csv_bytes = ("\n".join(csv_rows) + "\n").encode("utf-8")
        up = self.client.post(
            "/api/apparatus/node/C1/suite/T7/csv",
            files={"file": ("t7_pilot.csv", csv_bytes, "text/csv")},
            headers=HEADERS,
        )
        self.assertEqual(up.status_code, 200)
        self.assertEqual(up.json()["suites"]["T7"]["status"], "PASS")
        self.assertFalse(up.json()["suites"]["T7"]["is_synthetic"])
        self.assertEqual(up.json()["gate2_status"], "CERTIFIED")

        # Export audit report
        rep = self.client.get("/api/apparatus/report/C1")
        self.assertEqual(rep.status_code, 200)
        rep_json = rep.json()
        self.assertEqual(rep_json["unit_id"], "C1")
        self.assertIn("T7", rep_json["suites"])

    def test_edge_capacity_benchmark_endpoint(self) -> None:
        res = self.client.post(
            "/api/benchmark/edge",
            json={
                "features": 8,
                "hidden_sizes": [16, 32],
                "lookbacks": [12, 36],
                "depth": 2,
                "width": 24,
                "runs": 5,
            },
            headers=HEADERS,
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["host"]["device"], "cpu")
        self.assertEqual(len(body["rows"]), 4)
        for row in body["rows"]:
            self.assertIn(row["hidden"], (16, 32))
            self.assertIn(row["lookback"], (12, 36))
            self.assertGreater(row["exported_weights"], 0)
            self.assertGreater(row["qt_trainable"], 0)
            self.assertGreater(row["compression_pct"], 0.0)
            self.assertGreater(row["mean_ms"], 0.0)
            self.assertGreaterEqual(row["p95_ms"], row["mean_ms"] * 0.99)


if __name__ == "__main__":
    unittest.main()
