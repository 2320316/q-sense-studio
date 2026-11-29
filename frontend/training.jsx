import { PanelView } from "./panel";
import {
  LiveTrainingMonitor,
  MultiHorizonSummary,
  ScenarioTester,
  ForecastEvidence,
} from "./evidence";
import { Trace, TrainingView } from "./diagnostics";
import React, { useEffect, useRef, useState } from "react";
import {
  api,
  Circuit,
  Empty,
  Field,
  Heading,
  Icon,
  labels,
  num,
  Plot,
  Tag,
} from "./common";
import {
  ContextMenuRow,
  ModalDialog,
  ResponsiveTable,
  useFormValidation,
} from "./webStandards";

const LEAD_OPTIONS = {
  local: [
    [1, "10 min"],
    [6, "1 hr"],
    [18, "3 hr"],
    [36, "6 hr"],
    [144, "24 hr"],
  ],
  hourly: [
    [1, "1 hr"],
    [6, "6 hr"],
    [24, "24 hr"],
    [72, "3 days"],
    [120, "5 days"],
    [168, "7 days"],
  ],
  rainfall: [
    [1, "1 dekad"],
    [3, "1 month"],
  ],
};

const WAWA_HISTORICAL_STORMS = [
  {
    name: "STS Kristine (Trami)",
    dates: "Oct 2024",
    start: "2024-10-22T00:00",
    end: "2024-10-26T00:00",
    summary: "Severe Tanauan/Batangas flood (802.8 mm ERA5 peak daily rain)",
  },
  {
    name: "Typhoon Carina (Gaemi)",
    dates: "Jul 2024",
    start: "2024-07-22T00:00",
    end: "2024-07-26T00:00",
    summary: "Habagat lakeshore inundation across Tanauan & Wawa",
  },
  {
    name: "STS Paeng (Nalgae)",
    dates: "Oct 2022",
    start: "2022-10-28T00:00",
    end: "2022-10-31T00:00",
    summary: "Batangas calamity flash-flood cyclone (753.0 mm ERA5 peak)",
  },
  {
    name: "Typhoon Jolina (Conson)",
    dates: "Sep 2021",
    start: "2021-09-07T00:00",
    end: "2021-09-09T23:00",
    summary: "Calabarzon landfall storm (662.5 mm ERA5 peak)",
  },
  {
    name: "Typhoon Ulysses (Vamco)",
    dates: "Nov 2020",
    start: "2020-11-11T00:00",
    end: "2020-11-14T00:00",
    summary: "Luzon flood surge (551.3 mm ERA5 rain / 287.4 cm proxy peak)",
  },
  {
    name: "Super Typhoon Rolly (Goni)",
    dates: "Nov 2020",
    start: "2020-10-31T00:00",
    end: "2020-11-02T23:00",
    summary: "Batangas corridor cyclone (511.6 mm ERA5 peak)",
  },
  {
    name: "Typhoon Tisoy (Kammuri)",
    dates: "Dec 2019",
    start: "2019-12-02T00:00",
    end: "2019-12-04T23:00",
    summary: "Signal No. 3 Batangas cyclone (573.4 mm ERA5 peak)",
  },
  {
    name: "Dec 2016 Batangas Flood",
    dates: "Dec 2016",
    start: "2016-12-12T00:00",
    end: "2016-12-15T23:00",
    summary: "Major Tanauan/Wawa monsoon & shear-line flood (892.3 mm ERA5 peak)",
  },
];

export function defaultDataset(library, mode) {
  if (mode === "rainfall") {
    return library
      .filter((d) => d.kind === "rainfall")
      .sort((a, b) => b.rows - a.rows)[0];
  }
  return library.find(
    (d) =>
      d.kind === "stage" && d.interval_minutes === (mode === "local" ? 10 : 60),
  );
}

export function preset(mode, dataset = "") {
  const rain = mode === "rainfall";
  const horizons = mode === "local" ? [1, 6, 18, 36, 144] : mode === "hourly" ? [1, 6, 24, 72, 120, 168] : [1];
  return {
    name: rain
      ? "Batangas rainfall pilot"
      : mode === "local"
        ? "QT-LSTM · Barangay Wawa (All Stations)"
        : "QT-LSTM · Flood Forecast (All Stations)",
    mode,
    dataset,
    site: rain ? "PH04010" : "ALL",
    features: [],
    arms: ["qt"],
    horizon: rain ? 1 : 3,
    horizons,
    flood_threshold_cm: null,
    hidden: rain ? 16 : 32,
    lookback: rain ? 12 : mode === "hourly" ? 24 : 36,
    depth: 2,
    width: 24,
    epochs: 20,
    lr: 0.003,
    batch: mode === "hourly" ? 256 : 64,
    seeds: [42],
    optimizer: "Adam",
    device: "cpu",
    patience: 6,
    folds: 1,
    val_start: rain ? "2014-01-01" : "",
    test_start: rain ? "2020-01-01" : "",
    events: [],
    threshold: null,
    warm_dataset: "",
    warm_site: "",
  };
}

function EdgeProfiler() {
  const [features, setFeatures] = useState(8);
  const [hiddenText, setHiddenText] = useState("16, 32, 64");
  const [lookbackText, setLookbackText] = useState("12, 36, 72");
  const [depth, setDepth] = useState(2);
  const [width, setWidth] = useState(24);
  const [runs, setRuns] = useState(25);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const execute = async (e) => {
    e?.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const hidden_sizes = hiddenText
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n >= 2);
      const lookbacks = lookbackText
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n >= 2);
      const resp = await api("benchmark/edge", {
        features: Number(features),
        hidden_sizes,
        lookbacks,
        depth: Number(depth),
        width: Number(width),
        runs: Number(runs),
      });
      setResult(resp);
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <div className="panelHead">
        <div>
          <h2>Edge Capacity &amp; Latency Frontier (Objective 3)</h2>
          <small>
            Profiles exported classical <code>Forecast</code> PyTorch inference on
            CPU across h ∈ {"{16, 32, 64}"} and L ∈ {"{12, 36, 72}"}
          </small>
        </div>
        <Tag>Classical Edge Inference</Tag>
      </div>
      <p>
        Because an exported QT-LSTM and a dimension-matched classical LSTM have
        identical runtime FLOPs and memory for fixed <code>h</code>, this tool
        separates offline QT parameter compression from live mini-PC CPU latency
        and footprint.
      </p>
      <form onSubmit={execute}>
        <div className="formGrid">
          <Field label="Input features" hint="Default 8 local hydromet covariates">
            <input
              type="number"
              min="1"
              max="64"
              required
              value={features}
              onChange={(e) => setFeatures(e.target.value)}
            />
          </Field>
          <Field label="Hidden dimensions (h)" hint="Comma-separated, e.g. 16, 32, 64">
            <input
              required
              value={hiddenText}
              onChange={(e) => setHiddenText(e.target.value)}
            />
          </Field>
          <Field label="Lookback windows (L)" hint="Comma-separated steps, e.g. 12, 36, 72">
            <input
              required
              value={lookbackText}
              onChange={(e) => setLookbackText(e.target.value)}
            />
          </Field>
          <Field label="Timed forward passes">
            <input
              type="number"
              min="5"
              max="200"
              required
              value={runs}
              onChange={(e) => setRuns(e.target.value)}
            />
          </Field>
          <Field label="QT Circuit blocks">
            <input
              type="number"
              min="1"
              max="8"
              required
              value={depth}
              onChange={(e) => setDepth(e.target.value)}
            />
          </Field>
          <Field label="QT Mapper MLP width">
            <input
              type="number"
              min="2"
              max="128"
              required
              value={width}
              onChange={(e) => setWidth(e.target.value)}
            />
          </Field>
        </div>
        <div className="actions">
          <button type="submit" disabled={busy}>
            {busy ? "Profiling CPU…" : "Run Edge Capacity Benchmark"}
          </button>
        </div>
      </form>
      {err && (
        <p role="alert" className="notice">
          {err}
        </p>
      )}
      {result && (
        <div style={{ marginBlockStart: "16px" }}>
          <div className="miniStats">
            <span>
              Host Architecture
              <b>{result.host.machine}</b>
            </span>
            <span>
              CPU Cores
              <b>{result.host.cpu_count}</b>
            </span>
            <span>
              PyTorch
              <b>{result.host.torch_version}</b>
            </span>
          </div>
          <ResponsiveTable
            caption="Edge capacity vs. CPU inference latency frontier"
            headers={[
              "h",
              "L (steps)",
              "Exported M",
              "Qubits n",
              "QT Trainable",
              "Compression",
              "Compact h_small",
              ".pt Size (KiB)",
              "Peak RAM Δ (KiB)",
              "Mean (ms)",
              "p95 (ms)",
            ]}
            rows={result.rows.map((r) => [
              r.hidden,
              r.lookback,
              num(r.exported_weights, 0),
              r.qubits,
              num(r.qt_trainable, 0),
              `−${num(r.compression_pct, 1)}%`,
              r.compact_hidden,
              num(r.pt_size_kib, 2),
              num(r.peak_ram_kib, 1),
              num(r.mean_ms, 3),
              num(r.p95_ms, 3),
            ])}
          />
        </div>
      )}
    </section>
  );
}

function TrainingGuide() {
  return (
    <details className="panel training-guide">
      <summary>Beginner&apos;s Training Guide &amp; Apparatus Sensor Glossary</summary>
      <div className="guide-grid">
        <div>
          <h3>4-Step QT-LSTM Workflow</h3>
          <ol className="guide-steps">
            <li>
              <strong>Pull or import data:</strong> Click{" "}
              <em>Pull Barangay Wawa Apparatus Dataset</em> below (or import your
              own station CSV in <strong>Datasets</strong>).
            </li>
            <li>
              <strong>Keep QT-LSTM focused:</strong> Leave baseline arm comparison
              unchecked to train only the lightweight <strong>QT-LSTM</strong>{" "}
              model (faster, exported as pure classical <code>inference.pt</code>).
            </li>
            <li>
              <strong>Check configuration:</strong> Click{" "}
              <em>Check configuration</em> on the right to verify how many train,
              validation, and sealed test flashcards were built.
            </li>
            <li>
              <strong>Queue &amp; watch live:</strong> Click{" "}
              <em>Queue experiment</em> and monitor loss curves, quantum rotation
              angles, and LSTM gate heatmaps in real time.
            </li>
          </ol>
        </div>
        <div>
          <h3>How Physical Apparatus Sensors Map to Model Inputs</h3>
          <ResponsiveTable
            caption="Apparatus hardware sensors mapped to QT-LSTM dataset parameters"
            headers={["Hardware Sensor", "Dataset Parameter(s)", "What It Teaches QT-LSTM"]}
            rows={[
              [
                "Tipping-Bucket Rain Gauge",
                "rain_mm (+ auto 1h/6h/24h sums)",
                "Rainfall intensity & cumulative catchment saturation before runoff.",
              ],
              [
                "BME280 Barometer",
                "pressure_hpa",
                "Falling barometric pressure signaling approaching storm systems.",
              ],
              [
                "DHT22 / BME280 Hygrometer",
                "temp_c, rh_pct",
                "Ambient heat & moisture; corrects ultrasonic speed of sound in T1.",
              ],
              [
                "JSN-SR04T Ultrasonic Sensor",
                "stage_cm (+ auto rise_cm_per_hour)",
                "Target water level (cm) and how fast the flood wave is rising.",
              ],
            ]}
          />
        </div>
      </div>
    </details>
  );
}

export function Training({
  library,
  devices,
  cfg,
  setCfg,
  start,
  act,
  runs,
  active,
  setActive,
  detail,
  openPanel,
  initialView = "setup",
  onPullWawa,
  onPullDecade,
  onOpenRuns,
}) {
  const [view, setView] = useState(() =>
    openPanel
      ? "panel"
      : initialView !== "setup"
        ? initialView
        : runs.some((r) => r.id === active && r.status === "running")
          ? "trace"
          : "setup",
  );
  const monitor = view === "trace";
  const formRef = useRef(null);
  useFormValidation(formRef);
  const [plan, setPlan] = useState(null),
    [seedText, setSeeds] = useState(cfg.seeds.join(", ")),
    [eventText, setEvents] = useState(
      cfg.events.map((e) => [e.name, e.start, e.end].join(",")).join("\n"),
    );
  const [observations, setObservations] = useState([]);
  useEffect(() => {
    let live = true;
    setObservations([]);
    if (cfg.dataset)
      api("library/" + cfg.dataset)
        .then((d) => {
          if (live) {
            const previewSite =
              cfg.site === "ALL"
                ? d.sites?.includes("HQ")
                  ? "HQ"
                  : d.sites?.includes("C2")
                    ? "C2"
                    : d.sites?.[0] || ""
                : cfg.site;
            setObservations(
              (d.series || [])
                .filter((r) => !previewSite || r[3] === previewSite)
                .map((r) => ({ timestamp: r[0], observed: r[1] })),
            );
          }
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [cfg.dataset, cfg.site]);
  const put = (k, v) => setCfg((c) => ({ ...c, [k]: v }));
  useEffect(() => setPlan(null), [cfg, seedText, eventText]);
  const config = () => ({
    ...cfg,
    arms: ["qt"],
    horizons: cfg.horizons?.length ? cfg.horizons : LEAD_OPTIONS[cfg.mode]?.map((x) => x[0]) || [1],
    seeds: seedText.split(",").map((s) => Number(s.trim())),
    events: eventText.trim()
      ? eventText
          .trim()
          .split("\n")
          .map((line) => {
            const [name, start, end] = line.split(",").map((s) => s.trim());
            return { name, start, end };
          })
      : [],
  });
  const eligible = library.filter(
    (d) => d.kind === (cfg.mode === "rainfall" ? "rainfall" : "stage"),
  );
  const field = (k, title, type = "number", props = {}, hint = "") => (
    <Field key={k} label={title} hint={hint}>
      <input
        type={type}
        step={k === "lr" || k === "threshold" ? "any" : undefined}
        value={cfg[k] ?? ""}
        {...props}
        onChange={(e) =>
          put(
            k,
            type === "number"
              ? e.target.value === ""
                ? null
                : Number(e.target.value)
              : e.target.value,
          )
        }
      />
    </Field>
  );
  const heading = (
    <Heading
      title="QT-LSTM Model Training"
      desc={
        view === "panel"
          ? "Replay quantum training and compare matched forecasts."
          : view === "edge"
            ? "Benchmark exported classical LSTM latency & memory on local CPU."
            : monitor
              ? "Inspect the network as its weights change."
              : "Train the QT-LSTM forecaster on apparatus telemetry · exports purely classical .pt weights."
      }
    >
      <button
        type="button"
        className={view === "setup" ? "" : "secondary"}
        aria-pressed={view === "setup"}
        onClick={() => setView("setup")}
      >
        Experiment setup
      </button>
      <button
        type="button"
        className={view === "edge" ? "" : "secondary"}
        aria-pressed={view === "edge"}
        onClick={() => setView("edge")}
      >
        Edge profiler
      </button>
      <button
        type="button"
        className={monitor ? "" : "secondary"}
        aria-pressed={monitor}
        onClick={() => setView("trace")}
      >
        Inside the model
      </button>
      <button
        type="button"
        className={view === "panel" ? "" : "secondary"}
        aria-pressed={view === "panel"}
        onClick={() => setView("panel")}
      >
        Panel view
      </button>
    </Heading>
  );
  if (view === "edge")
    return (
      <>
        {heading}
        <EdgeProfiler />
      </>
    );
  if (view === "panel")
    return (
      <>
        {heading}
        <PanelView key={active} {...{ runs, active, setActive, detail }} />
      </>
    );
  if (monitor)
    return (
      <>
        {heading}
        <TrainingView {...{ runs, active, setActive, detail }} />
      </>
    );

  const selectedDataset = library.find((d) => d.id === cfg.dataset);
  const dsCols = selectedDataset?.columns || [];
  const leadChoices = LEAD_OPTIONS[cfg.mode] || LEAD_OPTIONS.hourly;
  const activeHorizons = cfg.horizons?.length ? cfg.horizons : [leadChoices[0][0]];
  const toggleHorizon = (step) => {
    const exists = activeHorizons.includes(step);
    const next = exists
      ? activeHorizons.filter((s) => s !== step)
      : [...activeHorizons, step].sort((a, b) => a - b);
    if (next.length) put("horizons", next);
  };
  const activeRunning =
    detail?.state && ["queued", "running", "pausing"].includes(detail.state.status);
  const controlActive = (action) =>
    act(async () => {
      await api(`runs/${detail.state.id}/${action}`, {});
    });

  return (
    <>
      {heading}
      {activeRunning && (
        <LiveTrainingMonitor
          detail={detail}
          showRunLink
          onOpenRuns={onOpenRuns}
          onPause={() => controlActive("pause")}
          onCancel={() => controlActive("cancel")}
        />
      )}
      <TrainingGuide />
      <div className="trainGrid">
        <form ref={formRef} noValidate onSubmit={(e) => e.preventDefault()}>
          <section className="panel">
            <div className="panelHead">
              <h2>1. 5-Parameter Dataset Readiness</h2>
              <Tag>{cfg.mode}</Tag>
            </div>
            {["era5_stage_proxy", "era5_glofas_flood_proxy"].includes(selectedDataset?.provenance) && (
              <div className="synthetic-banner" role="note">
                <strong>
                  {selectedDataset?.provenance === "era5_glofas_flood_proxy"
                    ? "10-YEAR ERA5 WEATHER + GLOFAS FLOOD PROXY — NOT FIELD LOGS:"
                    : "ERA5 WEATHER + HYDROLOGY STAGE PROXY — NOT FIELD DATA:"}
                </strong>{" "}
                Uses real Open-Meteo ERA5 rainfall (<code>rain_mm</code>), pressure (<code>pressure_hpa</code>), and temperature/humidity (<code>temp_c</code>, <code>rh_pct</code>) paired with{" "}
                {selectedDataset?.provenance === "era5_glofas_flood_proxy"
                  ? "GloFAS 10-year river-discharge flood proxy stage_cm"
                  : "a rainfall-runoff proxy for stage_cm"}.
              </div>
            )}
            <div className="param-pills">
              {[
                ["stage_cm", "Water Level / Flood"],
                ["rain_mm", "Rainfall Rate"],
                ["pressure_hpa", "Pressure"],
                ["rh_pct", "Humidity"],
                ["temp_c", "Temperature"],
              ].map(([col, label]) => {
                const ok = dsCols.includes(col);
                return (
                  <span key={col} className={`suite-pill ${ok ? "pass" : ""}`}>
                    <span aria-hidden="true">{ok ? "✓" : "○"}</span>
                    {label} ({col})
                  </span>
                );
              })}
            </div>
            <div className="formGrid">
              <Field
                label="Cadence mode"
                hint="Stage A hourly handles 1-hour / 10-year datasets; Stage B local handles 10-minute C1–C4 sensor logs."
              >
                <select
                  value={cfg.mode}
                  onChange={(e) => {
                    const m = e.target.value,
                      p = preset(m, defaultDataset(library, m)?.id || "");
                    setCfg(p);
                    setSeeds(p.seeds.join(", "));
                    setEvents("");
                  }}
                >
                  {["hourly", "local", "rainfall"].map((m) => (
                    <option value={m} key={m}>
                      {labels[m]}
                    </option>
                  ))}
                </select>
              </Field>
              {field(
                "name",
                "Model / run name",
                "text",
                { required: true },
                "Saved name shown in Runs, Scenario Testing, and exported files.",
              )}
              <Field
                label="Training dataset"
                hint="Select your merged or pulled 5-parameter dataset (or merge columns inside Datasets)."
              >
                <select
                  value={cfg.dataset}
                  onChange={(e) => put("dataset", e.target.value)}
                >
                  <option value="">Select a dataset</option>
                  {eligible.map((d) => (
                    <option value={d.id} key={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </Field>
              {cfg.mode === "rainfall" ? (
                field(
                  "site",
                  "Site ID",
                  "text",
                  { required: true },
                  "Region identifier inside the CSV (default PH04010 for Batangas).",
                )
              ) : (
                <Field
                  label="Station scope"
                  hint="Include all stations (HQ + C1–C4 pooled) or isolate one station."
                >
                  <select
                    value={cfg.site}
                    onChange={(e) => put("site", e.target.value)}
                  >
                    <option value="ALL">
                      ALL · All stations included (
                      {selectedDataset?.sites?.length
                        ? selectedDataset.sites.join(", ")
                        : "HQ, C1–C4"}
                      )
                    </option>
                    {Array.from(
                      new Set([
                        ...(selectedDataset?.sites || ["HQ", "C1", "C2", "C3", "C4"]),
                        ...(cfg.site && cfg.site !== "ALL" ? [cfg.site] : []),
                      ]),
                    ).map((s) => (
                      <option key={s} value={s}>
                        {s} only
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
            {!eligible.length && (
              <p className="notice">
                No compatible stage dataset loaded for this mode. Pull the 10-Year Flood Dataset or merge your 5 parameters inside Datasets.
              </p>
            )}
          </section>

          <section className="panel">
            <h2>2. Forecast Lead Times &amp; Flood Probability Output</h2>
            <p className="hint" style={{ marginBlockEnd: "10px" }}>
              Select the advance lead times QT-LSTM will forecast simultaneously — outputting predicted water level, <strong>Flood Probability (%)</strong>, and a calibrated <strong>Confidence Meter (%)</strong> for each selected lead horizon.
            </p>
            <div className="actions" style={{ marginBlockEnd: "12px" }}>
              {leadChoices.map(([step, label]) => (
                <button
                  key={step}
                  type="button"
                  className={activeHorizons.includes(step) ? "" : "secondary"}
                  aria-pressed={activeHorizons.includes(step)}
                  onClick={() => toggleHorizon(step)}
                >
                  {label} ahead
                </button>
              ))}
            </div>
            <div className="formGrid">
              {field(
                "flood_threshold_cm",
                "Flood alert threshold · cm (optional)",
                "number",
                {},
                "Water stage defining Flood Risk exceedance (blank auto-calibrates to the dataset's 90th percentile).",
              )}
              <Field
                label="Input feature columns · blank uses all 5 + derived"
                hint="Uses stage_cm, rain_mm, temp_c, rh_pct, pressure_hpa plus rolling rain sums and rise rate."
              >
                <input
                  value={cfg.features.join(",")}
                  placeholder="stage_cm,rain_mm,pressure_hpa,rh_pct,temp_c"
                  onChange={(e) =>
                    put(
                      "features",
                      e.target.value
                        ? e.target.value.split(",").map((s) => s.trim())
                        : [],
                    )
                  }
                />
              </Field>
            </div>
          </section>

          <section className="panel">
            <h2>3. QT-LSTM Architecture &amp; Accuracy Optimization</h2>
            <div className="actions" style={{ marginBlockEnd: "10px" }}>
              {[12, 24, 36, 72].map((l) => (
                <button
                  key={l}
                  type="button"
                  className={cfg.lookback === l ? "" : "secondary"}
                  onClick={() => put("lookback", l)}
                >
                  Lookback L={l}
                </button>
              ))}
              {[16, 32, 64].map((h) => (
                <button
                  key={h}
                  type="button"
                  className={cfg.hidden === h ? "" : "secondary"}
                  onClick={() => put("hidden", h)}
                >
                  Hidden h={h}
                </button>
              ))}
            </div>
            <div className="formGrid">
              {field(
                "lookback",
                "Lookback window (L · steps)",
                "number",
                { min: 2, max: 144 },
                "Past timesteps examined before predicting (e.g., L=24 = 24h in hourly mode, L=36 = 6h in 10-min mode).",
              )}
              {field(
                "hidden",
                "LSTM hidden units (h)",
                "number",
                { min: 2, max: 128 },
                "Capacity of the classical QT-LSTM forecaster (32 is balanced; 64 adds capacity for 10-year storms).",
              )}
              {field(
                "depth",
                "Quantum circuit blocks",
                "number",
                { min: 1, max: 8 },
                "Number of parameterized RY + CNOT entangling layers generating QT-LSTM weights.",
              )}
              {field(
                "width",
                "Mapping MLP width",
                "number",
                { min: 2, max: 128 },
                "Hidden size of the mapper translating quantum state probabilities into LSTM weights.",
              )}
              {field(
                "epochs",
                "Epoch limit",
                "number",
                { min: 1, max: 2000 },
                "Maximum full passes over the training flashcards (use 10–40 for quick practice, 40+ for convergence).",
              )}
              {field(
                "batch",
                "Batch size",
                "number",
                { min: 1, max: 2048 },
                "Number of training windows graded together per optimizer update step (default 64).",
              )}
              {field(
                "lr",
                "Learning rate",
                "number",
                { min: 0.00001, max: 1 },
                "Step size when adjusting circuit angles and weights (default 0.003; lower if loss spikes).",
              )}
              {field(
                "patience",
                "Early stopping · 0 disables",
                "number",
                { min: 0 },
                "Stops early if Validation MAE fails to improve for this many consecutive epochs.",
              )}
              <Field
                label="Optimizer"
                hint="Weight-update rule; Adam works reliably out of the box for QT-LSTM."
              >
                <select
                  value={cfg.optimizer}
                  onChange={(e) => put("optimizer", e.target.value)}
                >
                  {["Adam", "AdamW", "SGD"].map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
              </Field>
              <Field
                label="Compute device"
                hint="CPU guarantees deterministic reproducibility; GPU/MPS appears when compatible."
              >
                <select
                  value={cfg.device}
                  onChange={(e) => put("device", e.target.value)}
                >
                  {Object.entries(devices).map(([k, v]) => (
                    <option key={k} value={k} disabled={v !== "Ready"}>
                      {k.toUpperCase()} · {v}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </section>
          <section className="panel">
            <h2>4. Evaluation &amp; Validation Split</h2>
            <div className="formGrid">
              <Field
                label="Random seeds"
                hint="Starting RNG seeds separated by commas (1 seed = quick run; 5 seeds = thesis evaluation)."
              >
                <input
                  value={seedText}
                  onChange={(e) => setSeeds(e.target.value)}
                />
              </Field>
              {field(
                "folds",
                "Chronological test folds",
                "number",
                { min: 1, max: 10 },
                "Number of sequential held-out test blocks; 1 is fastest for exploratory runs.",
              )}
              {field(
                "val_start",
                "First validation date",
                "date",
                {},
                "Optional start date for validation split (leave blank to auto-split chronologically).",
              )}
              {field(
                "test_start",
                "First test date",
                "date",
                {},
                "Optional start date for sealed test exam (leave blank for automatic 70/15/15 split).",
              )}
              {cfg.mode !== "rainfall" &&
                field(
                  "threshold",
                  "Alert stage threshold · cm",
                  "number",
                  {},
                  "Optional flood threshold in cm for precision/recall warning alerts (POD, MWR, F1).",
                )}
            </div>
            {cfg.mode !== "rainfall" && (
              <>
                <div className="field">
                  <span>Pick verified Barangay Wawa / Batangas storms</span>
                  <span className="hint">
                    Click historical storms (2016–2024) to add or remove intact flood windows without splitting across train/val/test cuts.
                  </span>
                  <div className="actions" style={{ marginBlock: "6px" }}>
                    {WAWA_HISTORICAL_STORMS.map((st) => {
                      const line = `${st.name},${st.start},${st.end}`;
                      const existingLines = eventText
                        .split("\n")
                        .map((s) => s.trim())
                        .filter(Boolean);
                      const isPicked = existingLines.some(
                        (l) => l === line || l.startsWith(`${st.name},`),
                      );
                      return (
                        <button
                          key={st.name}
                          type="button"
                          className={isPicked ? "" : "secondary"}
                          aria-pressed={isPicked}
                          title={st.summary}
                          onClick={() => {
                            const nextLines = isPicked
                              ? existingLines.filter(
                                  (l) => l !== line && !l.startsWith(`${st.name},`),
                                )
                              : [...existingLines, line].sort((a, b) =>
                                  (a.split(",")[1] || "").localeCompare(b.split(",")[1] || ""),
                                );
                            setEvents(nextLines.join("\n"));
                          }}
                        >
                          {st.name} ({st.dates})
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        setEvents(
                          [...WAWA_HISTORICAL_STORMS]
                            .sort((a, b) => a.start.localeCompare(b.start))
                            .map((s) => `${s.name},${s.start},${s.end}`)
                            .join("\n"),
                        )
                      }
                    >
                      Select all
                    </button>
                    {eventText.trim() && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => setEvents("")}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <Field
                  label="Verified storm blocks · name,start,end (optional)"
                  hint="Keep named storm windows intact inside one split instead of cutting across boundaries."
                >
                  <textarea
                    rows="3"
                    value={eventText}
                    onChange={(e) => setEvents(e.target.value)}
                    placeholder="STS Kristine (Trami),2024-10-22T00:00,2024-10-26T00:00"
                  />
                </Field>
              </>
            )}
            {cfg.mode === "local" && (
              <div className="formGrid">
                <Field
                  label="Hourly source for transfer learning"
                  hint="Optional Stage A pre-training dataset before fine-tuning on 10-min apparatus data."
                >
                  <select
                    value={cfg.warm_dataset}
                    onChange={(e) => put("warm_dataset", e.target.value)}
                  >
                    <option value="">Scratch only</option>
                    {library
                      .filter((d) => d.kind === "stage")
                      .map((d) => (
                        <option value={d.id} key={d.id}>
                          {d.name}
                        </option>
                      ))}
                  </select>
                </Field>
                {field(
                  "warm_site",
                  "Historical gauge ID",
                  "text",
                  {},
                  "Site ID inside the hourly pre-training file (leave blank if training from scratch).",
                )}
              </div>
            )}
          </section>
        </form>
        <aside>
          <section className="panel sticky">
            <h2>Run preview</h2>
            <p>
              {plan
                ? "Validated against the selected observations."
                : "Check the data and experiment size before adding it to the queue."}
            </p>
            {plan && (
              <>
                <div className="miniStats">
                  <span>
                    Lead horizons<b>{plan.horizon_labels?.length ? plan.horizon_labels.join(", ") : `${cfg.horizon}h`}</b>
                  </span>
                  <span>
                    Qubits<b>{plan.qubits}</b>
                  </span>
                </div>
                <p>
                  {num(plan.qt_trainable)} QT parameters → {num(plan.weights)}{" "}
                  exported LSTM weights
                </p>
                <small>
                  Compact budget difference{" "}
                  {plan.compact_difference > 0 ? "+" : ""}
                  {plan.compact_difference} parameters
                </small>
                {plan.folds.map((f, i) => (
                  <p key={i}>
                    Fold {i + 1} · {f.windows.join(" / ")} train, validation and
                    test windows
                    <br />
                    <small>
                      {f.boundaries.map((s) => s.slice(0, 10)).join(" → ")}
                    </small>
                  </p>
                ))}
                <small>{plan.features.join(" · ")}</small>
                {observations.length > 0 && (
                  <Plot
                    rows={observations}
                    fields={["observed"]}
                    unit="First fold · validation and test boundaries"
                    height={150}
                    filter={false}
                    boundaries={[
                      ["Validation", plan.folds[0].boundaries[1]],
                      ["Test", plan.folds[0].boundaries[2]],
                    ]}
                  />
                )}
              </>
            )}
            <button
              type="button"
              className="wide secondary"
              onClick={() =>
                act(async () => setPlan(await api("preview", config())))
              }
            >
              Check configuration
            </button>
            <button
              type="button"
              className="wide"
              disabled={!plan}
              onClick={() => start(config())}
            >
              Queue experiment <Icon name="arrow" />
            </button>
          </section>
          <section className="panel">
            <h2>Quantum circuit</h2>
            <Circuit qubits={plan?.qubits} depth={cfg.depth} />
          </section>
        </aside>
      </div>
    </>
  );
}

export function Monitor({
  runs,
  active,
  setActive,
  detail,
  act,
  refresh,
  duplicate,
  present,
  busy,
  onDeleteRun,
  onConfigureRun,
  onRetrainSetup,
}) {
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState(null);
  const [historyCollapsed, setHistoryCollapsed] = useState(() => {
    try {
      return localStorage.getItem("qsense_runs_list_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const toggleHistory = () => {
    setHistoryCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("qsense_runs_list_collapsed", next ? "1" : "0");
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };
  const state = detail?.state,
    res = detail?.results || [],
    current = res[0],
    id = state?.id;
  useEffect(() => {
    setConfirmDeleteTarget(null);
  }, [id]);
  const cannotDelete = ["running", "pausing"].includes(state?.status);
  const control = (action, runId = id) =>
    act(async () => {
      await api("runs/" + runId + "/" + action, {});
      await refresh();
    });
  const configureFromRun = async (runItem) => {
    if (runItem.id === id && detail?.config) {
      onConfigureRun?.(detail.config);
      return;
    }
    const fetched = await act(async () => api("runs/" + runItem.id));
    if (fetched?.config) onConfigureRun?.(fetched.config);
  };
  const link = (file, label) => (
    <a
      className="button secondary"
      href={`/api/runs/${id}/download/${file}?job=${current?.job || 0}`}
    >
      {label}
    </a>
  );
  return (
    <>
      <Heading
        title="Experiment runs"
        desc="Monitor live training, inspect forecasts and manage saved runs."
      />
      <div className={historyCollapsed ? "libraryGrid list-collapsed" : "libraryGrid"}>
        {!historyCollapsed && (
          <section className="panel list-pane">
            <div className="panelHead">
              <h2>
                Run history <small>{runs.length}</small>
              </h2>
              <button
                type="button"
                className="secondary icon-btn"
                aria-expanded={!historyCollapsed}
                aria-label="Collapse run history"
                title="Collapse run history for full-width workspace"
                onClick={toggleHistory}
              >
                <Icon name="chevronsLeft" size={16} />
              </button>
            </div>
            {runs.map((s) => {
              const isTrainingNow = ["running", "queued"].includes(s.status);
              const isLocked = ["running", "pausing"].includes(s.status);
              const canRetrainNow = ["completed", "failed", "cancelled"].includes(s.status);
              const menuItems = [
                ...(isTrainingNow
                  ? [
                      {
                        id: "pause",
                        label: "Pause",
                        onSelect: () => control("pause", s.id),
                      },
                    ]
                  : []),
                {
                  id: "retrain",
                  label: "Retrain",
                  disabled: busy || !canRetrainNow,
                  onSelect: () =>
                    act(async () => {
                      const next = await api("runs/" + s.id + "/retrain", {});
                      await refresh();
                      setActive(next.id);
                    }),
                },
                {
                  id: "present",
                  label: "Present this run",
                  onSelect: () => {
                    setActive(s.id);
                    present(s.id);
                  },
                },
                {
                  id: "configure",
                  label: "Configure",
                  onSelect: () => configureFromRun(s),
                },
                ...(onDeleteRun
                  ? [
                      {
                        id: "delete",
                        label: "Delete run",
                        danger: true,
                        dividerBefore: true,
                        disabled: busy || isLocked,
                        onSelect: () => setConfirmDeleteTarget(s),
                      },
                    ]
                  : []),
              ];
              return (
                <ContextMenuRow
                  key={s.id}
                  selected={s.id === active}
                  onSelect={() => setActive(s.id)}
                  rowAriaLabel={`${s.name} (${s.status}, ${s.created.slice(0, 10)})`}
                  menuLabel={`${s.name} actions`}
                  items={menuItems}
                >
                  <Icon name="runs" />
                  <span>
                    {s.name}
                    <small>
                      {s.status} · {s.created.slice(0, 10)}
                    </small>
                  </span>
                </ContextMenuRow>
              );
            })}
            {!runs.length && (
              <Empty>Your queued experiments will appear here.</Empty>
            )}
          </section>
        )}
        <div className="detail-pane">
          {historyCollapsed && (
            <div className="pane-restore-bar">
              <button
                type="button"
                className="secondary"
                aria-expanded={false}
                onClick={toggleHistory}
              >
                <Icon name="chevronsRight" size={16} />
                Show Run history ({runs.length})
              </button>
              <small>Full-width monitoring &amp; 3D forecast view</small>
            </div>
          )}
          {state && (
            <>
              <section className="panel">
                <div className="panelHead">
                  <h2>{state.name}</h2>
                  <Tag>{state.status}</Tag>
                </div>
                <p>
                  {labels[detail.config.mode]} · {detail.config.site} ·{" "}
                  {detail.config.device.toUpperCase()} · {res.length}/
                  {state.jobs} jobs complete
                </p>
                {state.started && (
                  <small>
                    Elapsed wall time{" "}
                    {num(
                      (Date.parse(state.ended || new Date()) -
                        Date.parse(state.started)) /
                        60000,
                      1,
                    )}{" "}
                    min
                  </small>
                )}
                {state.error && <p className="notice">{state.error}</p>}
                {["running", "queued", "paused", "pausing", "failed"].includes(state.status) && (
                  <div className="actions" style={{ marginBlockStart: "10px" }}>
                    {["running", "queued"].includes(state.status) && (
                      <button type="button" onClick={() => control("pause")}>
                        Pause
                      </button>
                    )}
                    {["paused", "failed"].includes(state.status) && (
                      <button type="button" onClick={() => control("resume")}>
                        Resume
                      </button>
                    )}
                    {["running", "queued", "paused", "pausing"].includes(
                      state.status,
                    ) && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => control("cancel")}
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}
              </section>
              <LiveTrainingMonitor
                detail={detail}
                onPause={() => control("pause")}
                onCancel={() => control("cancel")}
              />
              {current && (
                <>
                  <MultiHorizonSummary
                    horizonMetrics={current.horizon_metrics}
                    floodThresholdCm={current.flood_threshold_cm}
                    unit={detail.config.mode === "rainfall" ? "mm" : "cm"}
                  />
                  <ScenarioTester
                    id={id}
                    site={detail.config.site}
                    mode={detail.config.mode}
                    onRetrain={() => onRetrainSetup?.(detail.config)}
                  />
                  <ForecastEvidence
                    key={id + "-" + current.job}
                    {...{ id, current }}
                    unit={detail.config.mode === "rainfall" ? "mm" : "cm"}
                  />
                </>
              )}
            </>
          )}
        </div>
      </div>
      <ModalDialog
        open={Boolean(confirmDeleteTarget)}
        onClose={() => setConfirmDeleteTarget(null)}
        title="Delete training run?"
      >
        {confirmDeleteTarget && (
          <div style={{ display: "grid", gap: "12px" }}>
            <p>
              Permanently delete <strong>{confirmDeleteTarget.name}</strong> ({confirmDeleteTarget.status})?
            </p>
            <p className="hint">
              This removes checkpoints, exported <code>.pt</code> weights,
              diagnostics, and forecast CSVs from disk and cannot be undone.
            </p>
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setConfirmDeleteTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={async () => {
                  await onDeleteRun?.(confirmDeleteTarget.id);
                  setConfirmDeleteTarget(null);
                }}
              >
                Delete permanently
              </button>
            </div>
          </div>
        )}
      </ModalDialog>
    </>
  );
}
