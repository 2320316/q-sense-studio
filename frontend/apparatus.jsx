import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, Field, Heading, num, Tag } from "./common";
import {
  ModalDialog,
  ResponsiveTable,
  Tabs,
  useFormValidation,
} from "./webStandards";

const CAD_GALLERY = [
  ["fig_cad_node_assembly.png", "Complete 164-Part Station Assembly", "432.00 × 472.83 × 1,318.38 mm bounds (qsense_node.py)."],
  ["fig_node_reliability_protocol.png", "Fig. 3.5 · 7-Suite Verification Loop", "Gate 1 (T1–T6) & Gate 2 (T7) fault-recovery workflow."],
  ["fig01_station_overview_iso.png", "Fig. 3.4a · Front Isometric", "15° solar catchment, hinged IP65 box & Ø48.3 mm mast."],
  ["fig02_station_rear_iso.png", "Fig. 3.4b · Rear Isometric", "Solar gutter, downpipe & rear stadium tipping bucket."],
  ["fig04_solar_mount_and_hub_clamp.png", "Fig. 3.4d · Solar Hub Clamp", "Split-collar pinch jaw with M6 brass heat-set inserts."],
  ["fig06_gutter_manifold_plumbing.png", "Fig. 3.4f · Gutter Manifold", "1.8° inward-sloping gutters & 12×8 mm vinyl plumbing."],
  ["fig07_control_box_service_open.png", "Fig. 3.4g · Service Open Box", "240×190×130 mm IP65 box with 95° inspection door."],
  ["fig08_underbox_sensors_and_clamps.png", "Fig. 3.4h · Decoupled Probes", "6-louver ASA DHT22 shield & downward JSN-SR04T bracket."],
  ["fig10a_rain_gauge_cutaway_20deg.png", "Fig. 3.4j · Tipping Bucket Cutaway", "±14° seesaw (0.10 mm/tip nominal, 15.21 mL/tip)."],
  ["fig10b_rain_gauge_axle_seal_exploded.png", "Fig. 3.4k · Axle & O-Ring Seal", "Ø3×68 mm stainless axle, NBR O-ring & bolted cap."],
];

const ASA_DFM_PARTS = [
  ["solar_mount_hub", "1", "78.0 × 83.7 × 65.2", "OK (6 overhang/bridge warn, 0 err)"],
  ["solar_mount_spine", "1", "100.0 × 240.0 × 10.0", "OK (0 warn, 0 mm³ support)"],
  ["solar_mount_front_rail", "2", "210.0 × 48.0 × 8.0", "OK (0 warn, 0 mm³ support)"],
  ["solar_mount_rear_rail", "2", "210.0 × 134.0 × 8.0", "OK (0 warn, 0 mm³ support)"],
  ["solar_edge_clamp", "4", "45.4 × 38.0 × 24.0", "OK (0 warnings)"],
  ["gutter_frame_clip", "2", "70.1 × 35.2 × 14.0", "OK (0 warnings)"],
  ["gutter_center_manifold", "1", "36.0 × 38.0 × 40.0", "OK (0 warn, 0 mm³ support)"],
  ["cots_tube_adapter", "2", "20.0 × 20.0 × 28.0", "OK (0 warn, 0 mm³ support)"],
  ["solar_gutter_left / _right", "1+1", "36.0 × 32.0 × 156.0", "OK (0 warnings each)"],
  ["rain_gauge_base", "1", "128.0 × 81.2 × 66.0", "OK (3 minor gap/skin warnings)"],
  ["axle_seal_cap", "1", "26.0 × 11.2 × 4.8", "OK (0 warn, 0 mm³ support)"],
  ["tipping_bucket_seesaw", "1", "96.0 × 42.2 × 34.0", "OK (4 minor magnet-boss overhang warn)"],
  ["rain_gauge_funnel", "1", "128.0 × 76.0 × 68.0", "OK (1 bridge warn on 44 mm window top)"],
  ["rain_gauge_screen", "1", "18.0 × 18.0 × 10.0", "OK (4 minor flange overhang warnings)"],
  ["pole_arm_bracket", "1", "71.0 × 122.0 × 42.0", "OK (0 warnings)"],
  ["pole_clamp_cap", "1", "34.0 × 71.0 × 42.0", "OK (0 warnings)"],
  ["box_pole_saddle", "2", "104.0 × 36.0 × 42.0", "OK (0 warnings)"],
  ["dht22_radiation_shield", "1", "68.0 × 68.0 × 56.0", "OK (17 louver overhang warnings)"],
  ["jsn_probe_bracket", "1", "42.0 × 93.0 × 22.0", "OK (0 warnings)"],
];

function StatusBadge({ status }) {
  const s = String(status || "UNTESTED").toUpperCase();
  if (s === "PASS" || s === "CERTIFIED" || s === "PASSED") {
    return (
      <span className="badge ok">
        <span aria-hidden="true">✓</span> {s}
      </span>
    );
  }
  if (s === "FAIL" || s === "BLOCKED") {
    return (
      <span className="badge critical">
        <span aria-hidden="true">✕</span> {s}
      </span>
    );
  }
  return (
    <span className="badge">
      <span aria-hidden="true">○</span> {s}
    </span>
  );
}

function CriteriaReport({ result, onClear }) {
  if (!result) return null;
  return (
    <div style={{ marginBlockStart: "16px" }}>
      {result.is_synthetic && (
        <div className="synthetic-banner" role="status">
          <strong>SYNTHETIC EXAMPLE — NOT FIELD DATA:</strong> Graded from a
          paper-spec fixture for protocol verification. Upload real lab/field
          CSV logs or enter bench measurements before hardware sign-off.
        </div>
      )}
      <div className="panelHead">
        <div>
          <h3>
            Suite {result.suite} Verification Result{" "}
            <StatusBadge status={result.status} />
          </h3>
          {result.recorded_at && (
            <small>Recorded {result.recorded_at}</small>
          )}
        </div>
        {onClear && (
          <button type="button" className="secondary" onClick={onClear}>
            Clear &amp; Re-test
          </button>
        )}
      </div>
      {result.remediation && (
        <div className="notice" role="alert">
          <strong>Gate Failure Remediation (Table 3.4):</strong>{" "}
          {result.remediation}
        </div>
      )}
      {result.note && (
        <div className="notice" role="status">
          {result.note}
        </div>
      )}
      <div className="criterion-list">
        {result.criteria.map((c) => (
          <div
            key={c.id}
            className={`criterion-row ${c.passed ? "" : "fail"}`}
          >
            <div>
              <strong>{c.label}</strong>
              <div className="hint">Target: {c.target}</div>
            </div>
            <div className="actions">
              <code>{c.measured}</code>
              <StatusBadge status={c.passed ? "PASS" : "FAIL"} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SuiteActions({ suiteId, unitId, onGraded, onLoadFixture, busy }) {
  const fileRef = useRef(null);
  const uploadCsv = async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    await onGraded(async () =>
      api(`apparatus/node/${unitId}/suite/${suiteId}/csv`, form),
    );
  };

  return (
    <div className="actions" style={{ marginBlockEnd: "12px" }}>
      <input
        ref={fileRef}
        type="file"
        accept=".csv"
        hidden
        onChange={(e) => {
          uploadCsv(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={() => fileRef.current?.click()}
      >
        Upload Bench/Field CSV
      </button>
      {suiteId !== "T6" && (
        <a
          className="button secondary"
          href={`/api/apparatus/template/${suiteId}.csv`}
        >
          Download {suiteId} CSV Template
        </a>
      )}
      <button
        type="button"
        className="secondary"
        disabled={busy}
        onClick={onLoadFixture}
      >
        Load Synthetic Paper-Spec Example
      </button>
    </div>
  );
}

function BlandAltmanChart({ points, summary }) {
  if (!points?.length) return null;
  const W = 600;
  const H = 220;
  const L = 46;
  const R = 16;
  const T = 18;
  const B = 30;
  const maxAbs = Math.max(
    1.8,
    Math.abs(summary.loa_low_cm),
    Math.abs(summary.loa_high_cm),
    ...points.map((p) => Math.abs(p.diff_cm)),
  ) * 1.15;
  const minX = Math.min(...points.map((p) => p.mean_cm)) - 10;
  const maxX = Math.max(...points.map((p) => p.mean_cm)) + 10;
  const xPos = (v) => L + ((W - L - R) * (v - minX)) / Math.max(1, maxX - minX);
  const yPos = (v) => T + (H - T - B) * (1 - (v + maxAbs) / (2 * maxAbs));

  return (
    <div className="plot" style={{ marginBlockStart: "12px" }}>
      <div className="plotTools">
        <div className="legend">
          <span>
            <i style={{ background: "var(--accent)" }} /> Compensated error (cool/solar)
          </span>
          <span>
            <i style={{ background: "var(--critical)" }} /> Gate 1 LoA limit (±1.5 cm)
          </span>
          <span>
            <i style={{ background: "var(--advisory)" }} /> Mean bias ē ({summary.bias_cm} cm)
          </span>
        </div>
      </div>
      <svg
        className="trace"
        role="img"
        aria-label="Bland-Altman 95 percent limits of agreement plot"
        viewBox={`0 0 ${W} ${H}`}
      >
        {[-1.5, 0, 1.5].map((v) => (
          <g key={v}>
            <path
              d={`M${L} ${yPos(v)}H${W - R}`}
              stroke={v === 0 ? "var(--grid)" : "var(--critical)"}
              strokeDasharray={v === 0 ? "2 4" : "5 4"}
            />
            <text x={L - 6} y={yPos(v) + 4} textAnchor="end">
              {v > 0 ? `+${v}` : v}
            </text>
          </g>
        ))}
        <path
          d={`M${L} ${yPos(summary.bias_cm)}H${W - R}`}
          stroke="var(--advisory)"
          strokeWidth="1.5"
        />
        <path
          d={`M${L} ${yPos(summary.loa_high_cm)}H${W - R}`}
          stroke="var(--accent)"
          strokeDasharray="3 3"
        />
        <path
          d={`M${L} ${yPos(summary.loa_low_cm)}H${W - R}`}
          stroke="var(--accent)"
          strokeDasharray="3 3"
        />
        {points.map((p, i) => (
          <circle
            key={i}
            cx={xPos(p.mean_cm)}
            cy={yPos(p.diff_cm)}
            r="4.5"
            fill={p.regime === "solar" ? "var(--advisory)" : "var(--accent)"}
          >
            <title>
              {`d_ref=${p.d_ref_m} m · error=${p.diff_cm} cm · uncomp=${p.uncomp_err_cm} cm`}
            </title>
          </circle>
        ))}
        <text x={L} y={H - 8}>
          {num(minX, 0)} cm
        </text>
        <text x={W - R} y={H - 8} textAnchor="end">
          {num(maxX, 0)} cm (Mean stage)
        </text>
      </svg>
    </div>
  );
}

function RfAttenuationChart({ links }) {
  if (!links?.length) return null;
  const W = 600;
  const H = 200;
  const L = 56;
  const R = 48;
  const T = 18;
  const B = 28;
  const minD = Math.min(...links.map((l) => l.distance_m));
  const maxD = Math.max(90, ...links.map((l) => l.distance_m));
  const xPos = (d) =>
    L + 22 + ((W - L - R - 44) * (d - minD)) / Math.max(1, maxD - minD);
  const yPdr = (p) => T + (H - T - B) * (1 - (p - 75) / 26);

  const path = links
    .map((l, i) => `${i === 0 ? "M" : "L"}${xPos(l.distance_m).toFixed(1)} ${yPdr(l.pdr_pct).toFixed(1)}`)
    .join(" ");

  return (
    <div className="plot" style={{ marginBlockStart: "12px" }}>
      <svg
        className="trace"
        role="img"
        aria-label="ESP-NOW Packet Delivery Ratio across distance"
        viewBox={`0 0 ${W} ${H}`}
      >
        {[90, 95, 100].map((p) => (
          <g key={p}>
            <path
              d={`M${L} ${yPdr(p)}H${W - R}`}
              stroke={p === 100 ? "var(--grid)" : "var(--advisory)"}
              strokeDasharray="4 4"
            />
            <text x={L - 6} y={yPdr(p) + 4} textAnchor="end">
              {p}%
            </text>
          </g>
        ))}
        <path d={path} stroke="var(--accent)" strokeWidth="2.2" fill="none" />
        {links.map((l) => (
          <g key={l.distance_m}>
            <circle
              cx={xPos(l.distance_m)}
              cy={yPdr(l.pdr_pct)}
              r="4.5"
              fill={l.median_rssi_dbm < -82 ? "var(--critical)" : "var(--accent)"}
            />
            <text x={xPos(l.distance_m)} y={yPdr(l.pdr_pct) - 8} textAnchor="middle">
              {l.median_rssi_dbm} dBm
            </text>
            <text x={xPos(l.distance_m)} y={H - 8} textAnchor="middle">
              {l.distance_m} m
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export function ApparatusLab({ library, onStatusChange }) {
  const [unitId, setUnitId] = useState("C1");
  const [allData, setAllData] = useState(null);
  const [tab, setTab] = useState("T1");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [zoomed, setZoomed] = useState(null);

  // Local editable form state per suite
  const [t1, setT1] = useState(null);
  const [t2, setT2] = useState(null);
  const [t3, setT3] = useState(null);
  const [t4, setT4] = useState({
    is_synthetic: false,
    spray_duration_min: 15,
    flow_l_min: 12.5,
    strip_ingress_count: 0,
    max_enc_rh_pct: 72,
    max_enc_temp_c: 48,
    fixed_target_drift_cm: 0.2,
  });
  const [t5, setT5] = useState({
    is_synthetic: false,
    battery_ah: 7.0,
    active_ma: 115,
    active_sec_per_cycle: 8,
    sleep_ma: 0.8,
    dark_min_volts: 12.0,
    dark_missed_frames: 0,
    ups_hours: 4.0,
    lifepo4_hours: 50.0,
    sqlite_write_errors: 0,
  });
  const [t6, setT6] = useState({
    is_synthetic: false,
    twdt_fault_isolated: true,
    brownout_boot_s: 8.5,
    nvs_rain_preserved: true,
    gw_outage_lost_frames: 0,
    rtc_drift_72h_s: 0.7,
    beacon_resync_s: 0.3,
    tvs_fuse_verified: true,
    auto_escalation_s: 300.5,
    siren_actuated: true,
    lte_sms_lag_s: 19.0,
  });
  const [t7, setT7] = useState({
    is_synthetic: false,
    dataset_id: "",
    dry_c_valid_pct: 97.5,
    storm_c_valid_pct: 93.2,
    mtbf_hours: 640,
    mttr_hours: 4,
    max_enc_rh_pct: 74,
    min_battery_v: 12.1,
    staff_gauge_drift_cm: 0.4,
  });

  const refresh = useCallback(async () => {
    const data = await api("apparatus/status");
    setAllData(data);
    onStatusChange?.(data);
  }, [onStatusChange]);

  useEffect(() => {
    refresh().catch((e) => setErr(e.message));
  }, [refresh]);

  // Seed empty T1/T2/T3 editable grids from fixture helper on first load (not graded until user submits)
  useEffect(() => {
    if (!t1) api("apparatus/fixture/T1").then((f) => setT1({ ...f, is_synthetic: false })).catch(() => {});
    if (!t2) api("apparatus/fixture/T2").then((f) => setT2({ ...f, is_synthetic: false })).catch(() => {});
    if (!t3) api("apparatus/fixture/T3").then((f) => setT3({ ...f, is_synthetic: false })).catch(() => {});
  }, [t1, t2, t3]);

  const runAction = async (fn) => {
    setBusy(true);
    setErr("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const loadFixture = async (suiteId, setter) => {
    await runAction(async () => {
      const fx = await api(`apparatus/fixture/${suiteId}`);
      setter(fx);
      await api(`apparatus/node/${unitId}/suite/${suiteId}`, fx);
    });
  };

  const submitPayload = (suiteId, payload) =>
    runAction(async () =>
      api(`apparatus/node/${unitId}/suite/${suiteId}`, payload),
    );

  const clearSuite = (suiteId) =>
    runAction(async () =>
      api(`apparatus/node/${unitId}/suite/${suiteId}`, undefined, "DELETE"),
    );

  const unit = allData?.units?.[unitId];
  const suites = unit?.suites || {};

  const t4Ref = useRef(null);
  useFormValidation(t4Ref);

  const tabItems = [
    {
      id: "T1",
      label: "T1 · Metrology",
      render: () => (
        <section className="panel">
          <h2>Suite T1 · Sensor Metrology, Repeatability &amp; Dual-DHT22 Thermal Proof</h2>
          <p>
            Grades 10-point ultrasonic calibration (0.35–3.00 m across cool and
            solar regimes), 5-rate tipping-bucket flow (10–150 mm/h), collocated
            WMO catch ratio, and 24-h BMP280/DHT22 agreement using{" "}
            <code>v_s = 331.3 + 0.606·T_air</code>.
          </p>
          <SuiteActions
            suiteId="T1"
            unitId={unitId}
            busy={busy}
            onGraded={runAction}
            onLoadFixture={() => loadFixture("T1", setT1)}
          />
          {t1 && (
            <>
              <ResponsiveTable
                caption="10-point ultrasonic calibration table"
                headers={["Point", "d_ref (m)", "t_echo (ms)", "T_air (°C)", "T_enc (°C)", "σ_rep (cm)", "Regime"]}
                rows={t1.points.map((p, idx) => [
                  `#${idx + 1}`,
                  p.d_ref_m,
                  <input
                    key={`te-${idx}`}
                    type="number"
                    step="any"
                    aria-label={`Echo time point ${idx + 1}`}
                    value={p.t_echo_ms ?? ""}
                    onChange={(e) => {
                      const next = [...t1.points];
                      next[idx] = { ...p, t_echo_ms: Number(e.target.value) };
                      setT1({ ...t1, is_synthetic: false, points: next });
                    }}
                  />,
                  <input
                    key={`ta-${idx}`}
                    type="number"
                    step="any"
                    aria-label={`T_air point ${idx + 1}`}
                    value={p.t_air_c}
                    onChange={(e) => {
                      const next = [...t1.points];
                      next[idx] = { ...p, t_air_c: Number(e.target.value) };
                      setT1({ ...t1, is_synthetic: false, points: next });
                    }}
                  />,
                  <input
                    key={`tc-${idx}`}
                    type="number"
                    step="any"
                    aria-label={`T_enc point ${idx + 1}`}
                    value={p.t_enc_c}
                    onChange={(e) => {
                      const next = [...t1.points];
                      next[idx] = { ...p, t_enc_c: Number(e.target.value) };
                      setT1({ ...t1, is_synthetic: false, points: next });
                    }}
                  />,
                  <input
                    key={`sd-${idx}`}
                    type="number"
                    step="any"
                    aria-label={`Repeatability SD point ${idx + 1}`}
                    value={p.repeat_sd_cm}
                    onChange={(e) => {
                      const next = [...t1.points];
                      next[idx] = { ...p, repeat_sd_cm: Number(e.target.value) };
                      setT1({ ...t1, is_synthetic: false, points: next });
                    }}
                  />,
                  p.regime,
                ])}
              />
              <div className="formGrid" style={{ marginBlockStart: "12px" }}>
                <Field label="24-h |ΔT_air| (°C)" hint="Target ≤ 0.80 °C">
                  <input
                    type="number"
                    step="any"
                    value={t1.delta_t_air_c}
                    onChange={(e) =>
                      setT1({ ...t1, is_synthetic: false, delta_t_air_c: Number(e.target.value) })
                    }
                  />
                </Field>
                <Field label="24-h |ΔRH_air| (%)" hint="Target ≤ 5.0%">
                  <input
                    type="number"
                    step="any"
                    value={t1.delta_rh_air_pct}
                    onChange={(e) =>
                      setT1({ ...t1, is_synthetic: false, delta_rh_air_pct: Number(e.target.value) })
                    }
                  />
                </Field>
              </div>
              <div className="actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => submitPayload("T1", t1)}
                >
                  Run &amp; Grade Suite T1
                </button>
              </div>
            </>
          )}
          {suites.T1 && (
            <>
              <div className="miniStats">
                <span>
                  Compensated MAE (T_air)
                  <b>{suites.T1.summary.mae_cm} cm</b>
                </span>
                <span>
                  Uncompensated MAE (T_enc)
                  <b>{suites.T1.summary.uncomp_mae_cm} cm</b>
                </span>
                <span>
                  Solar Bias Removed
                  <b>{suites.T1.summary.bias_removed_cm} cm</b>
                </span>
                <span>
                  Empirical k_cal
                  <b>{suites.T1.summary.k_cal_empirical} mm/tip</b>
                </span>
              </div>
              <BlandAltmanChart
                points={suites.T1.ba_points}
                summary={suites.T1.summary}
              />
              <CriteriaReport
                result={suites.T1}
                onClear={() => clearSuite("T1")}
              />
            </>
          )}
        </section>
      ),
    },
    {
      id: "T2",
      label: "T2 · 72h Burn-In",
      render: () => (
        <section className="panel">
          <h2>Suite T2 · Co-Located 72-Hour Inter-Node Reproducibility (432 Cycles)</h2>
          <p>
            Evaluates side-by-side basin exposure across C1–C4: pairwise{" "}
            <code>|W̄L̄_i − W̄L̄_j| ≤ 0.8 cm</code>, <code>RMSE_ij ≤ 1.0 cm</code>,
            rainfall spread ≤ 5%, valid capture ≥ 99%, and 0 firmware resets.
          </p>
          <SuiteActions
            suiteId="T2"
            unitId={unitId}
            busy={busy}
            onGraded={runAction}
            onLoadFixture={() => loadFixture("T2", setT2)}
          />
          {t2 && (
            <>
              <ResponsiveTable
                caption="Co-located burn-in node observations"
                headers={["Node", "Mean WL (cm)", "Rain Total (mm)", "Capture (%)", "Resets"]}
                rows={t2.nodes.map((n, i) => [
                  n.node_id,
                  <input
                    key={`wl-${i}`}
                    type="number"
                    step="any"
                    value={n.mean_wl_cm}
                    onChange={(e) => {
                      const next = [...t2.nodes];
                      next[i] = { ...n, mean_wl_cm: Number(e.target.value) };
                      setT2({ ...t2, is_synthetic: false, nodes: next });
                    }}
                  />,
                  <input
                    key={`rn-${i}`}
                    type="number"
                    step="any"
                    value={n.rain_total_mm}
                    onChange={(e) => {
                      const next = [...t2.nodes];
                      next[i] = { ...n, rain_total_mm: Number(e.target.value) };
                      setT2({ ...t2, is_synthetic: false, nodes: next });
                    }}
                  />,
                  <input
                    key={`cp-${i}`}
                    type="number"
                    step="any"
                    value={n.capture_pct}
                    onChange={(e) => {
                      const next = [...t2.nodes];
                      next[i] = { ...n, capture_pct: Number(e.target.value) };
                      setT2({ ...t2, is_synthetic: false, nodes: next });
                    }}
                  />,
                  <input
                    key={`rs-${i}`}
                    type="number"
                    value={n.resets}
                    onChange={(e) => {
                      const next = [...t2.nodes];
                      next[i] = { ...n, resets: Number(e.target.value) };
                      setT2({ ...t2, is_synthetic: false, nodes: next });
                    }}
                  />,
                ])}
              />
              <div className="actions" style={{ marginBlockStart: "12px" }}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => submitPayload("T2", t2)}
                >
                  Run &amp; Grade Suite T2
                </button>
              </div>
            </>
          )}
          {suites.T2 && (
            <>
              <h3>Pairwise 4×4 Inter-Node Difference Matrix</h3>
              <ResponsiveTable
                caption="Pairwise 4x4 inter-node agreement matrix"
                headers={["Node", ...suites.T2.matrix.map((row) => row[0].a)]}
                rows={suites.T2.matrix.map((row) => [
                  row[0].a,
                  ...row.map((cell) =>
                    cell.a === cell.b
                      ? "—"
                      : `Δ ${cell.mean_diff_cm} / RMSE ${cell.rmse_cm}`,
                  ),
                ])}
              />
              <CriteriaReport
                result={suites.T2}
                onClear={() => clearSuite("T2")}
              />
            </>
          )}
        </section>
      ),
    },
    {
      id: "T3",
      label: "T3 · ESP-NOW RF",
      render: () => (
        <section className="panel">
          <h2>Suite T3 · Outdoor Stepped RF Propagation, TDMA &amp; C3→C2 Relay</h2>
          <p>
            Tests N = 1,000 encrypted 250-byte ESP-NOW frames per link across 25,
            50, 75, and 90 m (dry &amp; wet foliage): PDR ≥ 95% (≤50 m), ≥ 90%
            (site hop), median RSSI ≥ −82 dBm, 0 silent corruptions.
          </p>
          <SuiteActions
            suiteId="T3"
            unitId={unitId}
            busy={busy}
            onGraded={runAction}
            onLoadFixture={() => loadFixture("T3", setT3)}
          />
          {t3 && (
            <>
              <ResponsiveTable
                caption="Stepped outdoor ESP-NOW link measurements"
                headers={["Distance (m)", "N_tx", "N_rx", "Median RSSI (dBm)", "Corrupted", "Condition"]}
                rows={t3.links.map((l, i) => [
                  l.distance_m,
                  l.n_tx,
                  <input
                    key={`rx-${i}`}
                    type="number"
                    value={l.n_rx}
                    onChange={(e) => {
                      const next = [...t3.links];
                      next[i] = { ...l, n_rx: Number(e.target.value) };
                      setT3({ ...t3, is_synthetic: false, links: next });
                    }}
                  />,
                  <input
                    key={`rs-${i}`}
                    type="number"
                    step="any"
                    value={l.median_rssi_dbm}
                    onChange={(e) => {
                      const next = [...t3.links];
                      next[i] = { ...l, median_rssi_dbm: Number(e.target.value) };
                      setT3({ ...t3, is_synthetic: false, links: next });
                    }}
                  />,
                  <input
                    key={`cr-${i}`}
                    type="number"
                    value={l.corrupted}
                    onChange={(e) => {
                      const next = [...t3.links];
                      next[i] = { ...l, corrupted: Number(e.target.value) };
                      setT3({ ...t3, is_synthetic: false, links: next });
                    }}
                  />,
                  l.condition,
                ])}
              />
              <div className="checks">
                <label>
                  <input
                    type="checkbox"
                    checked={t3.relay_c3_to_c2_ok}
                    onChange={(e) =>
                      setT3({ ...t3, is_synthetic: false, relay_c3_to_c2_ok: e.target.checked })
                    }
                  />
                  C3→C2 elevated/dry relay failover verified
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={t3.tdma_stagger_ok}
                    onChange={(e) =>
                      setT3({ ...t3, is_synthetic: false, tdma_stagger_ok: e.target.checked })
                    }
                  />
                  TDMA staggered TX offsets (±15 s + jitter) verified
                </label>
              </div>
              <div className="actions" style={{ marginBlockStart: "12px" }}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => submitPayload("T3", t3)}
                >
                  Run &amp; Grade Suite T3
                </button>
              </div>
            </>
          )}
          {suites.T3 && (
            <>
              <RfAttenuationChart links={suites.T3.links} />
              <CriteriaReport
                result={suites.T3}
                onClear={() => clearSuite("T3")}
              />
            </>
          )}
        </section>
      ),
    },
    {
      id: "T4",
      label: "T4 · IP65 & Heat",
      render: () => (
        <section className="panel">
          <h2>Suite T4 · IEC 60529 Bench Spray &amp; 48-Hour Solar Heat Soak</h2>
          <p>
            15-minute directional water jet (~12.5 L/min at 2.5–3.0 m) across
            seams, PG9 glands, and +Y axle O-ring seal followed by 48-h solar
            soak.
          </p>
          <SuiteActions
            suiteId="T4"
            unitId={unitId}
            busy={busy}
            onGraded={runAction}
            onLoadFixture={() => loadFixture("T4", setT4)}
          />
          <form
            ref={t4Ref}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submitPayload("T4", t4);
            }}
          >
            <div className="formGrid">
              <Field label="Water-indicator strip ingress count" hint="Must equal 0">
                <input
                  type="number"
                  min="0"
                  required
                  value={t4.strip_ingress_count}
                  onChange={(e) =>
                    setT4({ ...t4, is_synthetic: false, strip_ingress_count: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label="Max Enclosure RH_enc (%)" hint="Target < 85%">
                <input
                  type="number"
                  step="any"
                  required
                  value={t4.max_enc_rh_pct}
                  onChange={(e) =>
                    setT4({ ...t4, is_synthetic: false, max_enc_rh_pct: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label="Max Enclosure T_enc (°C)" hint="Target < 60 °C">
                <input
                  type="number"
                  step="any"
                  required
                  value={t4.max_enc_temp_c}
                  onChange={(e) =>
                    setT4({ ...t4, is_synthetic: false, max_enc_temp_c: Number(e.target.value) })
                  }
                />
              </Field>
              <Field label="Fixed-target thermal drift |Δd| (cm)" hint="Target ≤ 0.50 cm">
                <input
                  type="number"
                  step="any"
                  required
                  value={t4.fixed_target_drift_cm}
                  onChange={(e) =>
                    setT4({ ...t4, is_synthetic: false, fixed_target_drift_cm: Number(e.target.value) })
                  }
                />
              </Field>
            </div>
            <div className="actions">
              <button type="submit" disabled={busy}>
                Run &amp; Grade Suite T4
              </button>
            </div>
          </form>
          <CriteriaReport result={suites.T4} onClear={() => clearSuite("T4")} />
        </section>
      ),
    },
    {
      id: "T5",
      label: "T5 · Power & Blackout",
      render: () => (
        <section className="panel">
          <h2>Suite T5 · Power Budget, 72-Hour Dark Autonomy &amp; Mains Failover</h2>
          <SuiteActions
            suiteId="T5"
            unitId={unitId}
            busy={busy}
            onGraded={runAction}
            onLoadFixture={() => loadFixture("T5", setT5)}
          />
          <div className="formGrid">
            <Field label="Field Battery Capacity (Ah)" hint="12 V 7–12 Ah">
              <input
                type="number"
                step="any"
                value={t5.battery_ah}
                onChange={(e) => setT5({ ...t5, is_synthetic: false, battery_ah: Number(e.target.value) })}
              />
            </Field>
            <Field label="INA219 Active Burst Current (mA)">
              <input
                type="number"
                step="any"
                value={t5.active_ma}
                onChange={(e) => setT5({ ...t5, is_synthetic: false, active_ma: Number(e.target.value) })}
              />
            </Field>
            <Field label="Active Time per 10-min Cycle (s)">
              <input
                type="number"
                step="any"
                value={t5.active_sec_per_cycle}
                onChange={(e) => setT5({ ...t5, is_synthetic: false, active_sec_per_cycle: Number(e.target.value) })}
              />
            </Field>
            <Field label="72-h Dark-Sky Min Voltage (V)" hint="Target ≥ 11.80 V">
              <input
                type="number"
                step="any"
                value={t5.dark_min_volts}
                onChange={(e) => setT5({ ...t5, is_synthetic: false, dark_min_volts: Number(e.target.value) })}
              />
            </Field>
            <Field label="72-h Dark-Sky Missed Frames" hint="Target 0">
              <input
                type="number"
                value={t5.dark_missed_frames}
                onChange={(e) => setT5({ ...t5, is_synthetic: false, dark_missed_frames: Number(e.target.value) })}
              />
            </Field>
            <Field label="Base Station UPS Runtime (h)" hint="Target ≥ 2.0 h">
              <input
                type="number"
                step="any"
                value={t5.ups_hours}
                onChange={(e) => setT5({ ...t5, is_synthetic: false, ups_hours: Number(e.target.value) })}
              />
            </Field>
          </div>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => submitPayload("T5", t5)}>
              Run &amp; Grade Suite T5
            </button>
          </div>
          <CriteriaReport result={suites.T5} onClear={() => clearSuite("T5")} />
        </section>
      ),
    },
    {
      id: "T6",
      label: "T6 · 6-Case Faults",
      render: () => (
        <section className="panel">
          <h2>Suite T6 · Six-Case Embedded Fault Injection, RTC Drift &amp; Alert Escalation</h2>
          <div className="actions" style={{ marginBlockEnd: "12px" }}>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => loadFixture("T6", setT6)}
            >
              Load Synthetic Paper-Spec Example
            </button>
          </div>
          <div className="checks">
            <label>
              <input
                type="checkbox"
                checked={t6.twdt_fault_isolated}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, twdt_fault_isolated: e.target.checked })}
              />
              Case 1: TWDT isolates unplug fault (SENSOR_FAULT) without stalling healthy channels
            </label>
            <label>
              <input
                type="checkbox"
                checked={t6.nvs_rain_preserved}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, nvs_rain_preserved: e.target.checked })}
              />
              Case 2: NVS cumulative rain counter intact across brownout
            </label>
            <label>
              <input
                type="checkbox"
                checked={t6.tvs_fuse_verified}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, tvs_fuse_verified: e.target.checked })}
              />
              Case 5: TVS diode clamping &amp; inline fuse continuity verified
            </label>
            <label>
              <input
                type="checkbox"
                checked={t6.siren_actuated}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, siren_actuated: e.target.checked })}
              />
              Case 6: Local 12 V horn siren actuated on timeout
            </label>
          </div>
          <div className="formGrid">
            <Field label="Case 2: Brownout cold-boot (s)" hint="Target < 15.0 s">
              <input
                type="number"
                step="any"
                value={t6.brownout_boot_s}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, brownout_boot_s: Number(e.target.value) })}
              />
            </Field>
            <Field label="Case 3: 60-min GW outage lost frames" hint="Target 0">
              <input
                type="number"
                value={t6.gw_outage_lost_frames}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, gw_outage_lost_frames: Number(e.target.value) })}
              />
            </Field>
            <Field label="Case 4: 72-h DS3231 drift |δ_clk| (s)" hint="Target ≤ 2.0 s">
              <input
                type="number"
                step="any"
                value={t6.rtc_drift_72h_s}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, rtc_drift_72h_s: Number(e.target.value) })}
              />
            </Field>
            <Field label="Case 4: Gateway beacon resync (s)" hint="Target ≤ 1.0 s">
              <input
                type="number"
                step="any"
                value={t6.beacon_resync_s}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, beacon_resync_s: Number(e.target.value) })}
              />
            </Field>
            <Field label="Case 6: Critical timeout (s)" hint="Target 300 ± 5 s">
              <input
                type="number"
                step="any"
                value={t6.auto_escalation_s}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, auto_escalation_s: Number(e.target.value) })}
              />
            </Field>
            <Field label="Case 6: Tier-1 4G LTE SMS arrival (s)" hint="Target < 120 s">
              <input
                type="number"
                step="any"
                value={t6.lte_sms_lag_s}
                onChange={(e) => setT6({ ...t6, is_synthetic: false, lte_sms_lag_s: Number(e.target.value) })}
              />
            </Field>
          </div>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => submitPayload("T6", t6)}>
              Run &amp; Grade Suite T6
            </button>
          </div>
          <CriteriaReport result={suites.T6} onClear={() => clearSuite("T6")} />
        </section>
      ),
    },
    {
      id: "T7",
      label: "T7 · Field Audits",
      render: () => (
        <section className="panel">
          <h2>Suite T7 · Phase 2 In-Situ Reliability Audits (Gate 2)</h2>
          <p>
            Audits imported 10-minute <code>stage</code> datasets from the Library
            (or uploaded CSVs) plus bi-weekly manual staff-gauge ground-truthing:
            dry <code>C_valid ≥ 95%</code>, storm <code>≥ 90%</code>,{" "}
            <code>A_op ≥ 95%</code>, drift <code>≤ 1.0 cm</code>.
          </p>
          <SuiteActions
            suiteId="T7"
            unitId={unitId}
            busy={busy}
            onGraded={runAction}
            onLoadFixture={() => loadFixture("T7", setT7)}
          />
          <div className="formGrid">
            <Field label="Audit imported stage dataset (optional)">
              <select
                value={t7.dataset_id}
                onChange={(e) => setT7({ ...t7, is_synthetic: false, dataset_id: e.target.value })}
              >
                <option value="">Manual C_valid percentages below</option>
                {(library || [])
                  .filter((d) => d.kind === "stage")
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.rows} rows)
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Bi-weekly staff-gauge drift (cm)" hint="Target ≤ 1.00 cm">
              <input
                type="number"
                step="any"
                value={t7.staff_gauge_drift_cm}
                onChange={(e) => setT7({ ...t7, is_synthetic: false, staff_gauge_drift_cm: Number(e.target.value) })}
              />
            </Field>
            <Field label="Dry-period C_valid (%)">
              <input
                type="number"
                step="any"
                value={t7.dry_c_valid_pct}
                disabled={Boolean(t7.dataset_id)}
                onChange={(e) => setT7({ ...t7, is_synthetic: false, dry_c_valid_pct: Number(e.target.value) })}
              />
            </Field>
            <Field label="Storm-window C_valid (%)">
              <input
                type="number"
                step="any"
                value={t7.storm_c_valid_pct}
                disabled={Boolean(t7.dataset_id)}
                onChange={(e) => setT7({ ...t7, is_synthetic: false, storm_c_valid_pct: Number(e.target.value) })}
              />
            </Field>
            <Field label="MTBF (hours)">
              <input
                type="number"
                step="any"
                value={t7.mtbf_hours}
                onChange={(e) => setT7({ ...t7, is_synthetic: false, mtbf_hours: Number(e.target.value) })}
              />
            </Field>
            <Field label="MTTR (hours)">
              <input
                type="number"
                step="any"
                value={t7.mttr_hours}
                onChange={(e) => setT7({ ...t7, is_synthetic: false, mttr_hours: Number(e.target.value) })}
              />
            </Field>
          </div>
          <div className="actions">
            <button type="button" disabled={busy} onClick={() => submitPayload("T7", t7)}>
              Run &amp; Grade Suite T7
            </button>
          </div>
          <CriteriaReport result={suites.T7} onClear={() => clearSuite("T7")} />
        </section>
      ),
    },
    {
      id: "CAD",
      label: "Digital CAD (Gate 0)",
      render: () => (
        <>
          <section className="panel">
            <h2>Table 3.3 · Completed Phase 1 Digital Verification (qsense_node.py)</h2>
            <ResponsiveTable
              caption="Completed Phase 1 Digital CAD & DFM verification"
              headers={["Digital Gate", "Measured Verification Output", "Status"]}
              rows={(allData?.digital_gate0 || []).map((g) => [
                g.gate,
                g.metric,
                <StatusBadge key={g.gate} status={g.status} />,
              ])}
            />
          </section>
          <section className="panel">
            <h2>Bambu Lab P1S ASA DFM Audit (20 Parts / 27 Instances)</h2>
            <ResponsiveTable
              caption="20-part Bambu Lab P1S ASA DFM Audit"
              headers={["Custom ASA Component", "Qty", "Print Bounds (X×Y×Z mm)", "DFM Status"]}
              rows={ASA_DFM_PARTS}
            />
          </section>
          <section className="panel">
            <div className="panelHead">
              <h2>CAD Assembly Renders (Figures 3.4a–k)</h2>
              <a
                className="button secondary"
                href="https://drive.google.com/file/d/1-ONYq91mGvX7qzrq0TEZTHqpGzyvtME8/view"
                target="_blank"
                rel="noreferrer"
              >
                Open 10-Sheet A3 Drawings ↗
              </a>
            </div>
            <div className="gallery-grid">
              {CAD_GALLERY.map(([file, title, caption]) => (
                <article key={file} className="card figure-card">
                  <h3>{title}</h3>
                  <img
                    src={`/assets/${file}`}
                    alt={title}
                    className="figure-thumb"
                    loading="lazy"
                  />
                  <p>{caption}</p>
                  <footer>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setZoomed({ file, title, caption })}
                    >
                      Inspect full size
                    </button>
                  </footer>
                </article>
              ))}
            </div>
          </section>
        </>
      ),
    },
  ];

  return (
    <>
      <Heading
        title="Apparatus Certification Lab (Suites T1–T7)"
        desc="Test, grade, and certify Q-Sense field nodes (C1–C4) and Base Station against falsifiable Gate 1 & Gate 2 criteria"
      >
        <a
          className="button secondary"
          href={`/api/apparatus/report/${unitId}`}
        >
          Export {unitId} Certification JSON
        </a>
      </Heading>

      {err && (
        <p role="alert" className="notice">
          {err}
        </p>
      )}

      {/* Unit Selector & Gate 1 / Gate 2 Scorecard */}
      <section className="gate-scorecard" aria-label="Unit certification scorecard">
        <div className="panelHead" style={{ marginBlockEnd: 0 }}>
          <Field label="Apparatus Unit Under Test">
            <select
              value={unitId}
              onChange={(e) => setUnitId(e.target.value)}
            >
              {Object.entries(allData?.units || {}).map(([id, u]) => (
                <option key={id} value={id}>
                  {u.meta.label} · Gate 1: {u.gate1_status}
                </option>
              ))}
            </select>
          </Field>
          <div className="actions">
            <div>
              <small style={{ display: "block" }}>Gate 1 (Suites T1–T6)</small>
              <StatusBadge status={unit?.gate1_status || "IN_PROGRESS"} />
            </div>
            <div>
              <small style={{ display: "block" }}>Gate 2 (Suite T7)</small>
              <StatusBadge status={unit?.gate2_status || "PENDING"} />
            </div>
          </div>
        </div>
        <div className="suite-pills">
          {["T1", "T2", "T3", "T4", "T5", "T6", "T7"].map((sid) => {
            const st = suites[sid]?.status || "UNTESTED";
            return (
              <button
                key={sid}
                type="button"
                className={`suite-pill ${st === "PASS" ? "pass" : st === "FAIL" ? "fail" : ""}`}
                onClick={() => setTab(sid)}
              >
                <span aria-hidden="true">
                  {st === "PASS" ? "✓" : st === "FAIL" ? "✕" : "○"}
                </span>
                {sid}: {st}
              </button>
            );
          })}
        </div>
        {unit && (
          <small>
            {unit.meta.role} · Gate 1 certifies deployment into Phase 2 ONLY when
            all suites T1–T6 pass.
          </small>
        )}
      </section>

      <Tabs
        label="Apparatus certification suites"
        items={tabItems}
        value={tab}
        onChange={setTab}
      />

      <ModalDialog
        open={Boolean(zoomed)}
        onClose={() => setZoomed(null)}
        title={zoomed?.title || "CAD inspection"}
        wide
      >
        {zoomed && (
          <figure style={{ display: "grid", gap: "12px" }}>
            <img
              src={`/assets/${zoomed.file}`}
              alt={zoomed.title}
              style={{
                inlineSize: "100%",
                blockSize: "auto",
                background: "#ffffff",
                borderRadius: "6px",
              }}
            />
            <figcaption>{zoomed.caption}</figcaption>
          </figure>
        )}
      </ModalDialog>
    </>
  );
}
