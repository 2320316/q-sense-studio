import { ConnectionRevision } from "./common";
import React, { useState, useEffect } from "react";
import { api, Circuit, Field, Plot, labels, num, Tag } from "./common";
import { Verification, Trace } from "./diagnostics";
import { WawaMap3D } from "./map3d";
import { ResponsiveTable } from "./webStandards";

export function ForecastEvidence({ id, current, unit, children }) {
  const revision = React.useContext(ConnectionRevision);
  const [points, setPoints] = useState([]),
    [metric, setMetric] = useState("mae"),
    [error, setError] = useState("");
  useEffect(() => {
    let ok = true;
    setPoints([]);
    setError("");
    if (current && id)
      api("runs/" + id + "/series/" + current.job)
        .then((r) => ok && setPoints(r))
        .catch((e) => ok && setError(e.message));
    return () => {
      ok = false;
    };
  }, [id, current?.job, revision]);
  const link = (file, label) => (
    <a
      className="button secondary"
      href={`/api/runs/${id}/download/${file}?job=${current?.job || 0}`}
    >
      {label}
    </a>
  );
  return (
    <section className="panel">
      <h2>Held-out forecasts</h2>
      {children}
      {error && <p role="alert">{error}</p>}
      <Plot
        rows={points}
        fields={["observed", current.arm]}
        unit={unit === "mm" ? "Rainfall (mm)" : "Stage (cm)"}
      />
      <Field label="Metric">
        <select value={metric} onChange={(e) => setMetric(e.target.value)}>
          {["mae", "rmse", "nse"].map((k) => (
            <option value={k} key={k}>
              {k.toUpperCase()}
            </option>
          ))}
        </select>
      </Field>
      <div className="miniStats">
        <span>
          QT-LSTM MAE
          <b>{num(current.metrics?.[current.arm]?.mae)} {unit}</b>
        </span>
        <span>
          QT-LSTM RMSE
          <b>{num(current.metrics?.[current.arm]?.rmse)} {unit}</b>
        </span>
        <span>
          QT-LSTM NSE
          <b>{num(current.metrics?.[current.arm]?.nse, 3)}</b>
        </span>
        <span>
          Selected ({metric.toUpperCase()})
          <b>{num(current.metrics?.[current.arm]?.[metric])}</b>
        </span>
      </div>
      <div className="actions">
        {link("qtlstm.pt", "Export QT-LSTM (.pt)")}
        {link("forecast.csv", "Forecast CSV")}
        {link("figure.svg", "Figure SVG")}
        {link("result.json", "Run Metrics")}
      </div>
      <p>
        {num(current.trainable, 0)} trainable · {num(current.exported, 0)}{" "}
        exported · {num(current.bytes / 1024, 1)} KiB ·{" "}
        {num(current.latency_ms, 3)} ms per forecast on{" "}
        {current.benchmark_device}
      </p>
      <Verification
        key={id + "-" + current.job}
        id={id}
        job={current.job}
        unit={unit}
      />
      {current.arm === "qt" && current.circuit && (
        <Circuit
          qubits={current.circuit.qubits}
          depth={current.circuit.depth}
          info={current.circuit}
        />
      )}
    </section>
  );
}

export function ThesisEvaluation({ id, statistics, unit }) {
  const link = (file, label) => (
    <a
      className="button secondary"
      href={`/api/runs/${id}/download/${file}?job=${0}`}
    >
      {label}
    </a>
  );

  const pct = (v) => (v == null ? "—" : `${num(v * 100, 1)}%`);

  return (
    <section className="panel">
      <div className="panelHead">
        <div>
          <h2>Thesis evaluation (Tables 3.2a &amp; 3.2b)</h2>
          <small>
            Event-blocked temporal CV · {statistics.event_metrics?.length || 0}{" "}
            event summaries ·{" "}
            {statistics.primary_settings
              ? "Primary configuration (L=36, H=3h, h=32, 5 seeds)"
              : "Exploratory / custom configuration"}
          </small>
        </div>
        <Tag>{statistics.warning_tier}</Tag>
      </div>

      {statistics.arm_summary?.length > 0 && (
        <>
          <h3>Table 3.2a · Model &amp; Baseline Performance Summary</h3>
          <ResponsiveTable
            caption="Table 3.2a model and baseline performance summary"
            headers={[
              "Arm / Baseline",
              "Init",
              `MAE (${unit})`,
              `RMSE (${unit})`,
              "NSE",
              "POD",
              "MWR",
              "Precision",
              "FAR",
              "POFD",
              "F1",
            ]}
            rows={statistics.arm_summary.map((r) => [
              labels[r.arm] || r.arm,
              r.init,
              num(r.mae),
              num(r.rmse),
              num(r.nse, 3),
              pct(r.pod),
              pct(r.mwr),
              pct(r.precision),
              pct(r.far),
              pct(r.pofd),
              pct(r.f1),
            ])}
          />
        </>
      )}

      {statistics.comparisons?.length > 0 && (
        <>
          <h3 style={{ marginBlockStart: "16px" }}>
            Table 3.2b · Hypothesis Decisions (H₀₁–H₀₅)
          </h3>
          <ResponsiveTable
            caption="Table 3.2b paired hypothesis comparisons"
            headers={[
              "Hypothesis",
              "Comparison",
              "Metric",
              "Paired Δ [95% Bootstrap CI]",
              "DM p",
              "Holm-Adjusted p",
              "Decision",
            ]}
            rows={statistics.comparisons.map((r) => {
              const holmP =
                r.hypothesis === "H01"
                  ? "Primary (unadjusted)"
                  : statistics.secondary_holm_p?.[r.hypothesis] != null
                    ? num(statistics.secondary_holm_p[r.hypothesis], 4)
                    : "—";
              const excludesZero =
                r.ci95 && (r.ci95[0] > 0 || r.ci95[1] < 0);
              return [
                r.hypothesis,
                `${r.left} vs. ${r.right}`,
                r.metric.toUpperCase(),
                r.ci95
                  ? `${num(r.delta)} [${r.ci95.map((v) => num(v)).join(", ")}]`
                  : "Insufficient matched events",
                r.dm_p != null ? num(r.dm_p, 4) : "—",
                holmP,
                r.ci95
                  ? excludesZero
                    ? "CI excludes 0"
                    : "Retain null (CI includes 0)"
                  : "Pending events",
              ];
            })}
          />
        </>
      )}

      {statistics.seed_means?.length > 0 && (
        <details>
          <summary>Held-out error by arm and fold</summary>
          <ResponsiveTable
            caption="Held-out error by arm and fold"
            headers={[
              "Arm",
              "Fold",
              "Initialization",
              "Seeds",
              `MAE (${unit})`,
              `RMSE (${unit})`,
              "NSE",
            ]}
            rows={statistics.seed_means.map((r) => [
              labels[r.arm] || r.arm,
              r.fold + 1,
              r.init,
              r.seeds,
              num(r.mae),
              num(r.rmse),
              num(r.nse, 3),
            ])}
          />
        </details>
      )}
      <p>
        Differences are left minus right. Event-level intervals require at least
        two matched events. A negative MAE or MWR difference favors the left
        model.
      </p>
      <div className="actions">
        {link("statistics.json", "Export evaluation")}
        {link("plan.json", "Split manifest")}
      </div>
    </section>
  );
}

export function LearningMonitor({ history, epochs, unit, status, caption }) {
  const last = history.at(-1);
  if (!last) return null;
  const hasLoss = Number.isFinite(last.loss),
    initial = history[0].loss;
  const reduction =
    hasLoss && initial > 0 ? (100 * (initial - last.loss)) / initial : null;
  return (
    <section className="panel learningMonitor">
      <div className="panelHead">
        <h2>Learning curves &amp; training monitor</h2>
        <Tag>
          Epoch {last.epoch} / {epochs} · {num((100 * last.epoch) / epochs, 0)}%
        </Tag>
      </div>
      <progress
        aria-label="Training epoch progress"
        value={last.epoch}
        max={epochs}
      />
      <p>{caption}</p>
      <div className="miniStats">
        {hasLoss && (
          <span>
            Training MSE<b>{num(last.loss, 5)}</b>
          </span>
        )}
        <span>
          Validation MAE
          <b>
            {num(last.validation, 3)} {unit}
          </b>
        </span>
        {reduction != null && (
          <span>
            Loss reduction since epoch 1<b>{num(reduction, 1)}%</b>
          </span>
        )}
        <span>
          Status<b>{status}</b>
        </span>
      </div>
      <Plot
        rows={history}
        xkey="epoch"
        fields={["validation"]}
        unit={"Validation MAE (" + unit + ")"}
        filter={false}
        height={160}
      />
      {hasLoss && (
        <Plot
          rows={history}
          xkey="epoch"
          fields={["loss"]}
          unit="Training MSE · normalized"
          filter={false}
          height={145}
        />
      )}
    </section>
  );
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "—";
  const s = Math.round(sec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}

export function LiveTrainingMonitor({
  detail,
  onPause,
  onCancel,
  onOpenRuns,
  showRunLink = false,
}) {
  const state = detail?.state;
  const prog = detail?.progress || {};
  const config = detail?.config || {};
  const results = detail?.results || [];
  if (!state) return null;

  const isActive = ["queued", "running", "pausing"].includes(state.status);
  const history = prog.history || [];
  const last = history.at(-1);
  if (!isActive && !last && !prog.diagnostics) return null;

  const unit = config.mode === "rainfall" ? "mm" : "cm";
  const epochs = config.epochs || 1;
  const completedJobs = results.length;
  const totalJobs = state.jobs || 1;
  const elapsedSec = state.started
    ? Math.max(
        0,
        ((state.ended ? Date.parse(state.ended) : Date.now()) -
          Date.parse(state.started)) /
          1000,
      )
    : null;
  const etaSec =
    isActive && last && elapsedSec != null && last.epoch > 0
      ? (elapsedSec * Math.max(0, epochs - last.epoch)) / last.epoch
      : null;

  const hasLoss = last && Number.isFinite(last.loss);
  const initialLoss = history[0]?.loss;
  const reduction =
    hasLoss && initialLoss > 0
      ? (100 * (initialLoss - last.loss)) / initialLoss
      : null;

  const jobCaption = prog.arm
    ? `${labels[prog.arm] || prog.arm} · ${prog.phase || "training"} · fold ${(prog.fold ?? 0) + 1} · seed ${prog.seed ?? "—"} · job ${completedJobs + (isActive ? 1 : 0)}/${totalJobs}`
    : `${state.name} · ${completedJobs}/${totalJobs} jobs`;

  return (
    <section className="panel learningMonitor live-monitor">
      <div className="panelHead">
        <div>
          <h2>Live Training Monitor</h2>
          <small>{jobCaption}</small>
        </div>
        <div className="actions">
          <Tag>
            {last
              ? `Epoch ${last.epoch} / ${epochs} · ${num((100 * last.epoch) / epochs, 0)}%`
              : state.status}
          </Tag>
          {showRunLink && onOpenRuns && (
            <button type="button" className="secondary" onClick={onOpenRuns}>
              Open in Runs
            </button>
          )}
          {onPause && ["running", "queued"].includes(state.status) && (
            <button type="button" className="secondary" onClick={onPause}>
              Pause
            </button>
          )}
          {onCancel && isActive && (
            <button type="button" className="secondary" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      </div>

      {last ? (
        <progress
          aria-label="Training epoch progress"
          value={last.epoch}
          max={epochs}
        />
      ) : (
        <progress aria-label="Preparing training run" />
      )}

      {!last ? (
        <p style={{ marginBlockStart: "8px" }}>
          Preparing sliding windows and initializing model weights for Epoch 1…
        </p>
      ) : (
        <>
          <div className="miniStats">
            {hasLoss && (
              <span>
                Training MSE
                <b>{num(last.loss, 5)}</b>
              </span>
            )}
            <span>
              Validation MAE
              <b>
                {num(last.validation, 3)} {unit}
              </b>
            </span>
            <span>
              Best Epoch
              <b>
                {prog.best_epoch || "—"} / {epochs}
              </b>
            </span>
            {reduction != null && (
              <span>
                Loss Reduction
                <b>{num(reduction, 1)}%</b>
              </span>
            )}
            <span>
              Elapsed / ETA
              <b>
                {formatDuration(elapsedSec)}
                {etaSec != null ? ` · ETA ${formatDuration(etaSec)}` : ""}
              </b>
            </span>
          </div>

          <div className="live-charts-grid">
            <Plot
              rows={history}
              xkey="epoch"
              fields={["validation"]}
              unit={`Validation MAE (${unit})`}
              filter={false}
              height={165}
            />
            {hasLoss && (
              <Plot
                rows={history}
                xkey="epoch"
                fields={["loss"]}
                unit="Training MSE · normalized"
                filter={false}
                height={165}
              />
            )}
          </div>
        </>
      )}

      {prog.diagnostics && (
        <div className="trace" style={{ marginBlockStart: "14px" }}>
          {isActive ? (
            <>
              <h3 style={{ marginBlockEnd: "8px" }}>
                Live Quantum Circuit &amp; Neural Internals
              </h3>
              <Trace d={prog.diagnostics} caption={prog.phase} />
            </>
          ) : (
            <details open>
              <summary>Live Quantum Circuit &amp; Neural Internals</summary>
              <Trace d={prog.diagnostics} caption={prog.phase} />
            </details>
          )}
        </div>
      )}
    </section>
  );
}

export function MultiHorizonSummary({ horizonMetrics = [], floodThresholdCm, unit = "cm" }) {
  if (!horizonMetrics?.length) return null;
  return (
    <section className="panel">
      <div className="panelHead">
        <div>
          <h2>Multi-Horizon Lead-Time Accuracy &amp; Confidence</h2>
          <small>
            Held-out test performance across forecast horizons · Flood alert threshold:{" "}
            {floodThresholdCm != null ? `${num(floodThresholdCm, 1)} ${unit}` : "Auto (90th pct)"}
          </small>
        </div>
        <Tag>QT-LSTM Focused</Tag>
      </div>
      <div className="horizon-cards">
        {horizonMetrics.map((m) => (
          <article key={m.step} className="horizon-card">
            <div className="panelHead" style={{ marginBlockEnd: "4px" }}>
              <strong>Lead {m.label}</strong>
              <Tag>{num(m.mean_confidence_pct, 0)}% conf</Tag>
            </div>
            <div className="horizon-stat-row">
              <span>Test MAE</span>
              <b>{num(m.mae, 2)} {unit}</b>
            </div>
            <div className="horizon-stat-row">
              <span>Test NSE</span>
              <b>{m.nse != null ? num(m.nse, 3) : "—"}</b>
            </div>
            <div className="meter-group">
              <small>Calibrated Confidence: {num(m.mean_confidence_pct, 1)}%</small>
              <div className="meter-track">
                <span
                  className="meter-fill confidence-fill"
                  style={{ width: `${Math.min(100, Math.max(4, m.mean_confidence_pct || 0))}%` }}
                />
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

export function ScenarioTester({ id, site = "C2", mode = "hourly", onRetrain }) {
  const [preset, setPreset] = useState("peak_flood");
  const [originTs, setOriginTs] = useState("");
  const [rainScale, setRainScale] = useState(1.0);
  const [presOff, setPresOff] = useState(0);
  const [tempOff, setTempOff] = useState(0);
  const [rhOff, setRhOff] = useState(0);
  const [stageOff, setStageOff] = useState(0);
  const [scenario, setScenario] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    setScenario(null);
    setErr("");
  }, [id]);

  const execute = async () => {
    setBusy(true);
    setErr("");
    try {
      const res = await api(`runs/${id}/scenario`, {
        preset,
        origin_timestamp: originTs.trim(),
        rain_scale: Number(rainScale),
        pressure_offset_hpa: Number(presOff),
        temp_offset_c: Number(tempOff),
        rh_offset_pct: Number(rhOff),
        stage_offset_cm: Number(stageOff),
      });
      setScenario(res);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel">
      <div className="panelHead">
        <div>
          <h2>Test Scenario on Dataset &amp; Project 3D Map</h2>
          <small>
            Verify whether the trained QT-LSTM truly predicts flood events across lead times ({mode === "local" ? "10m to 24h" : "1h to 5–7 days"}), inspect Flood % and Confidence %, and project onto the 3D map with C1–C4 nodes.
          </small>
        </div>
        <Tag>Scenario Tester</Tag>
      </div>

      <div className="formGrid">
        <Field label="Dataset scenario event">
          <select value={preset} onChange={(e) => { setPreset(e.target.value); setOriginTs(""); }}>
            <option value="peak_flood">Peak Historical Flood Event (Held-Out Test)</option>
            <option value="moderate_storm">Moderate Storm Event (75th Percentile)</option>
            <option value="latest">Latest Dataset Observation Window</option>
          </select>
        </Field>
        <Field label="Custom dataset timestamp (optional)" hint="Overrides preset; snaps to nearest test/val timestamp.">
          <input
            type="text"
            placeholder="YYYY-MM-DDTHH:MM"
            value={originTs}
            onChange={(e) => setOriginTs(e.target.value)}
          />
        </Field>
      </div>

      <details style={{ marginBlock: "8px 12px" }}>
        <summary>Optional What-If Sensor Adjustments</summary>
        <div className="formGrid">
          <Field label={`Rainfall multiplier (${num(rainScale, 1)}×)`}>
            <input type="range" min="0" max="3" step="0.2" value={rainScale} onChange={(e) => setRainScale(Number(e.target.value))} />
          </Field>
          <Field label={`Initial water level offset (${stageOff >= 0 ? "+" : ""}${num(stageOff, 0)} cm)`}>
            <input type="range" min="-40" max="80" step="5" value={stageOff} onChange={(e) => setStageOff(Number(e.target.value))} />
          </Field>
          <Field label={`Barometric pressure offset (${presOff >= 0 ? "+" : ""}${num(presOff, 0)} hPa)`}>
            <input type="range" min="-20" max="15" step="1" value={presOff} onChange={(e) => setPresOff(Number(e.target.value))} />
          </Field>
          <Field label={`Humidity / Temp offset (${rhOff >= 0 ? "+" : ""}${num(rhOff, 0)}% RH / ${tempOff >= 0 ? "+" : ""}${num(tempOff, 0)} °C)`}>
            <div className="merge-row">
              <input type="number" step="1" value={rhOff} onChange={(e) => setRhOff(Number(e.target.value))} aria-label="Humidity offset percent" />
              <input type="number" step="0.5" value={tempOff} onChange={(e) => setTempOff(Number(e.target.value))} aria-label="Temperature offset Celsius" />
            </div>
          </Field>
        </div>
      </details>

      <div className="actions">
        <button type="button" disabled={busy} onClick={execute}>
          {busy ? "Running scenario…" : "Run Scenario Test & Project 3D Map"}
        </button>
        <a
          className="button secondary"
          href={`/api/runs/${id}/download/qtlstm.pt?job=0`}
        >
          Export QT-LSTM Model (.pt)
        </a>
        {onRetrain && (
          <button type="button" className="secondary" onClick={onRetrain}>
            Retrain Model
          </button>
        )}
      </div>

      {err && <p role="alert" className="notice" style={{ marginBlockStart: "10px" }}>{err}</p>}

      {scenario && (
        <div style={{ marginBlockStart: "16px", display: "grid", gap: "16px" }}>
          <div className={scenario.verified_accurate === false ? "synthetic-banner" : "epistemic-banner"}>
            <div>
              <strong>Scenario Origin:</strong> {scenario.origin_timestamp.replace("T", " ")} (
              Initial stage {num(scenario.origin_stage_cm, 1)} cm · Flood threshold {num(scenario.flood_threshold_cm, 1)} cm)
              {scenario.scenario_mae_cm != null && (
                <>
                  {" · "}
                  <strong>Scenario MAE: {num(scenario.scenario_mae_cm, 2)} cm</strong>{" "}
                  ({scenario.verified_accurate ? "Prediction verified against observed stage — ready to export QT-LSTM" : "Consider retraining for tighter peak fit"})
                </>
              )}
            </div>
            <div className="actions">
              <a className="button" href={`/api/runs/${id}/download/qtlstm.pt?job=0`}>
                Export QT-LSTM (.pt)
              </a>
            </div>
          </div>

          <div className="horizon-cards">
            {scenario.predictions.map((pr) => (
              <article key={pr.step} className="horizon-card">
                <div className="panelHead" style={{ marginBlockEnd: "4px" }}>
                  <strong>{pr.label} Ahead</strong>
                  <Tag>{pr.alert}</Tag>
                </div>
                <small>{pr.target_timestamp.slice(0, 16).replace("T", " ")}</small>
                <div className="horizon-stat-row" style={{ marginBlockStart: "6px" }}>
                  <span>Predicted Stage</span>
                  <b>{num(pr.predicted_stage_cm, 1)} cm</b>
                </div>
                {pr.observed_stage_cm != null && (
                  <div className="horizon-stat-row">
                    <span>Observed Stage</span>
                    <b>{num(pr.observed_stage_cm, 1)} cm</b>
                  </div>
                )}
                <div className="meter-group">
                  <small>Flood Risk: <strong>{num(pr.flood_pct, 1)}%</strong></small>
                  <div className="meter-track">
                    <span
                      className={`meter-fill ${
                        pr.flood_pct >= 70 ? "flood-critical" : pr.flood_pct >= 35 ? "flood-advisory" : "flood-normal"
                      }`}
                      style={{ width: `${Math.min(100, Math.max(3, pr.flood_pct))}%` }}
                    />
                  </div>
                </div>
                <div className="meter-group">
                  <small>Confidence Meter: <strong>{num(pr.confidence_pct, 1)}%</strong></small>
                  <div className="meter-track">
                    <span
                      className="meter-fill confidence-fill"
                      style={{ width: `${Math.min(100, Math.max(4, pr.confidence_pct))}%` }}
                    />
                  </div>
                </div>
              </article>
            ))}
          </div>

          {scenario.station_forecasts && Object.keys(scenario.station_forecasts).length > 1 && (
            <div className="node-legend-strip" aria-label="Station-level scenario flood outlook">
              {Object.values(scenario.station_forecasts).map((sf) => (
                <span key={sf.site} className="tag">
                  <strong>{sf.site}</strong> · Origin {num(sf.origin_stage_cm, 1)} cm · Peak Flood{" "}
                  <strong>{num(sf.peak_flood_pct, 1)}%</strong>
                </span>
              ))}
            </div>
          )}

          <WawaMap3D
            frames={scenario.timeline}
            floodThresholdCm={scenario.flood_threshold_cm}
            showNodes={true}
            activeSite={scenario.focus_site || site}
            title={`3D Flood Forecast Projection · ${scenario.origin_timestamp.slice(0, 16).replace("T", " ")}`}
            subtitle={`Animating lookback window into predicted lead times (+${scenario.predictions.map((p) => p.label.replace("+", "")).join(", +")}) anchored at Barangay Hall HQ → C1–C4`}
          />
        </div>
      )}
    </section>
  );
}
