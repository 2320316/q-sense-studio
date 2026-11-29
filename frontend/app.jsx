import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  api,
  ConnectionError,
  ConnectionRevision,
  Empty,
  Heading,
  Icon,
  labels,
  num,
  Plot,
  Tag,
} from "./common";
import { ApparatusLab } from "./apparatus";
import { Library, Review } from "./library";
import { defaultDataset, Monitor, preset, Training } from "./training";
import {
  ModalDialog,
  navigateWithTransition,
  ResponsiveTable,
  useColorScheme,
} from "./webStandards";

const pages = [
  ["Overview", "home"],
  ["Datasets", "data"],
  ["Training", "training"],
  ["Runs", "runs"],
  ["Apparatus", "apparatus"],
];

function Overview({
  library,
  runs,
  apparatusStatus,
  go,
  configure,
  openEdge,
  openRun,
  openData,
  pickFiles,
}) {
  const [series, setSeries] = useState(null),
    [selected, setSelected] = useState("");
  const [finished, setFinished] = useState(null);
  const recent = runs.find((r) => r.status === "completed");

  useEffect(() => {
    let live = true;
    setFinished(null);
    if (recent)
      api("runs/" + recent.id)
        .then((v) => {
          if (live) setFinished(v);
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [recent?.id]);

  const model =
    finished?.results.find((j) => j.arm === "qt") || finished?.results[0];
  const unit = finished?.config.mode === "rainfall" ? "mm" : "cm";
  const tables = library.filter((d) => ["rainfall", "stage"].includes(d.kind));
  const dataset =
    tables.find((d) => d.id === selected) ||
    tables.find((d) => d.kind === "rainfall" && d.rows > 1000) ||
    tables[0];

  useEffect(() => {
    let ok = true;
    setSeries(null);
    if (dataset)
      api("library/" + dataset.id)
        .then((d) => ok && setSeries(d))
        .catch(() => {});
    return () => {
      ok = false;
    };
  }, [dataset?.id]);

  const rows = (series?.series || [])
    .filter((r) => r[3] === series.sites[0])
    .map((r) => ({
      timestamp: r[0],
      [dataset.kind === "rainfall" ? "Rainfall" : "Stage"]: r[1],
    }));

  const compressionPct =
    model && model.exported > 0
      ? 100 * (1 - model.trainable / model.exported)
      : null;

  return (
    <>
      <Heading
        title="QT-LSTM Training & Testing Hub"
        desc="Barangay Wawa, Tanauan City · Multi-Horizon QT-LSTM Flood Forecasting, 3D Map Projection & Apparatus Gate 1"
      >
        <button type="button" className="secondary" onClick={pickFiles}>
          <Icon name="upload" /> Import data
        </button>
        <button type="button" onClick={() => configure(dataset)}>
          <Icon name="plus" /> New experiment
        </button>
      </Heading>

      <div className="kpis five">
        {[
          ["Datasets", num(library.length, 0), "Datasets"],
          ["Experiments", num(runs.length, 0), "Runs"],
          [
            "Active runs",
            num(
              runs.filter((r) => ["running", "pausing"].includes(r.status))
                .length,
              0,
            ),
            "Runs",
          ],
          [
            "Queued runs",
            num(runs.filter((r) => r.status === "queued").length, 0),
            "Runs",
          ],
          [
            "Gate 1 Certified",
            apparatusStatus
              ? `${apparatusStatus.certified_nodes}/${apparatusStatus.total_field_nodes}`
              : "0/4",
            "Apparatus",
          ],
        ].map(([label, val, dest]) => (
          <button
            type="button"
            className="kpi"
            key={label}
            onClick={() => go(dest)}
          >
            <span>{label}</span>
            <strong>{val}</strong>
          </button>
        ))}
      </div>

      <section
        className="protocol-strip"
        aria-label="Chapter 3 research protocol quick launchers"
      >
        <strong>Thesis Presets:</strong>
        <button
          type="button"
          className="secondary"
          onClick={() => configure(defaultDataset(library, "rainfall"), "rainfall")}
        >
          Batangas Rainfall Pilot
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => configure(defaultDataset(library, "hourly"), "hourly")}
        >
          Stage A Hourly Pre-Training
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => configure(defaultDataset(library, "local"), "local")}
        >
          QT-LSTM Local Forecast (L=36, H=3h, h=32)
        </button>
        <button type="button" className="secondary" onClick={openEdge}>
          Edge Capacity Profiler
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => go("Apparatus")}
        >
          Apparatus Testing (T1–T7)
        </button>
      </section>

      <div className="overviewGrid">
        <section className="panel observation">
          <div className="panelHead">
            <div>
              <h2>
                {dataset?.kind === "stage" ? "Stage record" : "Rainfall record"}
              </h2>
              <small>
                {series?.sites?.[0] || "Station observations"}
                {rows.length > 0
                  ? " · " +
                    rows[0].timestamp.slice(0, 7) +
                    " — " +
                    rows.at(-1).timestamp.slice(0, 7)
                  : ""}
              </small>
            </div>
          </div>
          {tables.length > 0 ? (
            <>
              <FieldSelect
                value={dataset.id}
                change={setSelected}
                items={tables}
              />
              <Plot
                rows={rows}
                fields={[dataset.kind === "rainfall" ? "Rainfall" : "Stage"]}
                unit={
                  dataset.kind === "rainfall"
                    ? "Batangas dekadal rainfall · mm"
                    : "Site water level · cm"
                }
                height={240}
              />
            </>
          ) : (
            <Empty>
              Import your rainfall or gauge records to explore the observation
              history.
              <button
                type="button"
                className="secondary"
                onClick={pickFiles}
              >
                Choose files
              </button>
            </Empty>
          )}
        </section>

        <section className="panel instrument">
          <div className="panelHead">
            <h2>Last completed run</h2>
            <Icon name="chip" />
          </div>
          {model ? (
            <>
              <h3>{finished.state.name}</h3>
              <p className="context">
                {labels[model.arm] || model.arm} ·{" "}
                {finished.config.device.toUpperCase()}
              </p>
              <dl className="resultReadings">
                <div className="major">
                  <dt>Held-out MAE</dt>
                  <dd>
                    {num(model.metrics[model.arm].mae)} <small>{unit}</small>
                  </dd>
                </div>
                <div>
                  <dt>Trainable / Exported</dt>
                  <dd>
                    {num(model.trainable, 0)} / {num(model.exported, 0)}
                    {compressionPct != null
                      ? ` (−${num(compressionPct, 1)}%)`
                      : ""}
                  </dd>
                </div>
                <div>
                  <dt>Edge latency</dt>
                  <dd>{num(model.latency_ms, 3)} ms</dd>
                </div>
                <div>
                  <dt>Best epoch</dt>
                  <dd>
                    {model.best_epoch} / {finished.config.epochs}
                  </dd>
                </div>
              </dl>
              <div className="actions wide">
                <button
                  type="button"
                  className="secondary"
                  style={{ flex: 1 }}
                  onClick={() => openRun(finished.state.id)}
                >
                  Inspect forecasts <Icon name="arrow" />
                </button>
                {finished.config.arms.includes("qt") && (
                  <button
                    type="button"
                    style={{ flex: 1 }}
                    onClick={() => {
                      openRun(finished.state.id, true);
                    }}
                  >
                    Panel view
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <p>
                Complete an experiment to inspect held-out error, parameter
                compression, and mini-PC inference latency.
              </p>
              <button type="button" onClick={() => configure(dataset)}>
                Set up training <Icon name="arrow" />
              </button>
            </>
          )}
        </section>
      </div>

      <div className="overviewGrid" style={{ marginBlockStart: "16px" }}>
        <section className="panel">
          <div className="panelHead">
            <h2>Recent experiments</h2>
            <button
              type="button"
              className="textButton"
              onClick={() => go("Runs")}
            >
              View all →
            </button>
          </div>
          {runs.length ? (
            runs.slice(0, 4).map((r) => (
              <button
                key={r.id}
                type="button"
                className="rowLink"
                onClick={() => openRun(r.id)}
              >
                <span className="lightIcon">
                  <Icon name="runs" />
                </span>
                <span>
                  {r.name}
                  <small>
                    {r.created.slice(0, 10)} · {r.jobs} jobs
                  </small>
                </span>
                <Tag>{r.status}</Tag>
              </button>
            ))
          ) : (
            <Empty>Your first experiment will appear here.</Empty>
          )}
        </section>

        <section className="panel">
          <div className="panelHead">
            <h2>Data library</h2>
            <button
              type="button"
              className="textButton"
              onClick={() => go("Datasets")}
            >
              Browse →
            </button>
          </div>
          {library.slice(0, 4).map((d) => (
            <button
              key={d.id}
              type="button"
              className="rowLink"
              onClick={() => openData(d.id)}
            >
              <Icon name={d.kind === "map" ? "pin" : "file"} />
              <span>
                {d.name}
                <small>{d.kind}</small>
              </span>
            </button>
          ))}
          {!library.length && (
            <button
              type="button"
              className="secondary"
              onClick={() => go("Sources")}
            >
              Explore sources
            </button>
          )}
        </section>
      </div>

      <details>
        <summary>
          Empirical Literature Anchor · Wupper River QT-LSTM Benchmark (Lin et al., 2024)
        </summary>
        <div className="dashboard-2x2" style={{ paddingBlockStart: "8px" }}>
          <div>
            <p>
              Motivating Q-Sense’s controlled 4-arm ablation: on the Wupper River
              24-hr max water level dataset (14.25% flood base rate), QT-LSTM cut
              offline trainable parameters by <strong>53.4%</strong> (18,830 vs.
              40,451) but incurred a <strong>4.16× MAE penalty</strong> (17.44 vs.
              4.19) and <strong>+9.62 pp higher event-conditional Missed Warning Rate</strong>{" "}
              (26.95% vs. 17.33%), motivating H₀₁–H₀₅ testing on Barangay Wawa.
            </p>
            <ResponsiveTable
              caption="Wupper River empirical anchor metrics"
              headers={["Metric", "Classical LSTM", "QT-LSTM", "Trade-Off"]}
              rows={[
                ["Trainable Parameters", "40,451", "18,830", "-53.4% offline params"],
                ["Continuous MAE / MSE", "4.19 / 38.02", "17.44 / 475.91", "4.16× MAE / 12.52× MSE"],
                ["Event-Conditional POD", "82.67%", "73.05%", "-9.62 pp"],
                ["Event-Conditional MWR", "17.33%", "26.95%", "+9.62 pp missed floods"],
                ["Event-Conditional Precision / FAR", "100.00% / 0.00%", "86.39% / 13.61%", "-13.61 pp Precision"],
              ]}
            />
          </div>
          <figure>
            <img
              src="/assets/fig_wupper_qtlstm_tradeoff.png"
              alt="Fig. 2.1 Wupper River QT-LSTM vs Classical LSTM trade-off"
              className="figure-thumb"
              loading="lazy"
            />
            <figcaption style={{ marginBlockStart: "6px" }}>
              <small>
                Fig. 2.1 · Prior Wupper River benchmark separating offline trainable
                parameter compression from event-conditional warning safety.
              </small>
            </figcaption>
          </figure>
        </div>
      </details>
    </>
  );
}

function FieldSelect({ value, change, items }) {
  return (
    <select
      aria-label="Observation dataset"
      value={value}
      onChange={(e) => change(e.target.value)}
    >
      {items.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </select>
  );
}

const presentRun = new URLSearchParams(window.location.search).get("present");
const linkedRun = /^[a-zA-Z0-9]{1,64}$/.test(presentRun || "")
  ? presentRun
  : "";

function DisplaySettingsDialog({
  open,
  onClose,
  scheme,
  setScheme,
  osScheme,
}) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="Display Preferences"
      closedBy="any"
    >
      <p>
        Q-Sense Studio follows your operating system light or dark theme by
        default. Override here for outdoor field bench testing or low-glare lab
        sessions.
      </p>
      <fieldset style={{ border: 0, padding: 0, margin: "12px 0" }}>
        <legend style={{ fontWeight: 600, marginBlockEnd: "8px" }}>
          Color Scheme
        </legend>
        <div className="choice-cards">
          {[
            [
              "system",
              "System default",
              `Currently ${osScheme} · adapts automatically`,
            ],
            ["light", "Light", "High-daylight outdoor / bench view"],
            ["dark", "Dark", "Low-glare laboratory / night view"],
          ].map(([val, label, desc]) => (
            <label key={val} className="choice-card">
              <span className="choice-card-head">
                <input
                  type="radio"
                  name="color-scheme-pref"
                  value={val}
                  checked={scheme === val}
                  onChange={() => setScheme(val)}
                />
                {label}
              </span>
              <small>{desc}</small>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="actions">
        <button type="button" onClick={onClose}>
          Done
        </button>
      </div>
    </ModalDialog>
  );
}

function App() {
  const [page, setPage] = useState(linkedRun ? "Training" : "Overview"),
    [trainingViewMode, setTrainingViewMode] = useState(
      linkedRun ? "panel" : "setup",
    ),
    [library, setLibrary] = useState([]),
    [runs, setRuns] = useState([]),
    [sources, setSources] = useState([]),
    [devices, setDevices] = useState({ cpu: "Ready" }),
    [apparatusStatus, setApparatusStatus] = useState(null),
    [selected, setSelected] = useState(""),
    [active, setActive] = useState(linkedRun),
    [detail, setDetail] = useState(null),
    [cfg, setCfg] = useState(preset("rainfall")),
    [stage, setStage] = useState([]),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(false),
    [online, setOnline] = useState(true),
    [revision, setRevision] = useState(0),
    [listError, setListError] = useState(""),
    [detailError, setDetailError] = useState(""),
    [prefsOpen, setPrefsOpen] = useState(false),
    [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
      try {
        return localStorage.getItem("qsense_sidebar_collapsed") === "1";
      } catch {
        return false;
      }
    });

  const toggleSidebar = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("qsense_sidebar_collapsed", next ? "1" : "0");
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const { scheme, setScheme, osScheme, resolvedScheme } = useColorScheme();
  const fileRef = useRef(),
    provider = useRef("Local import");

  const go = useCallback((p, mode = "setup") => {
    navigateWithTransition(() => {
      setTrainingViewMode(mode);
      setPage(p);
      setErr("");
    });
    window.scrollTo(0, 0);
  }, []);

  const refresh = useCallback(async () => {
    const [lib, rs, appStat] = await Promise.all([
      api("library"),
      api("runs"),
      api("apparatus/status").catch(() => null),
    ]);
    setLibrary(lib);
    setRuns(rs);
    if (appStat) setApparatusStatus(appStat);
    setSelected((s) => s || lib[0]?.id || "");
    setActive((s) => s || rs[0]?.id || "");
  }, []);

  useEffect(() => {
    let closed = false,
      timer,
      initialize = true,
      disconnected = false;
    async function poll() {
      try {
        if (initialize || disconnected) {
          const [, sourcesList, devicesMap] = await Promise.all([
            refresh(),
            api("sources"),
            api("devices"),
          ]);
          if (closed) return;
          setSources(sourcesList);
          setDevices(devicesMap);
          initialize = false;
          if (disconnected) setRevision((n) => n + 1);
        } else {
          const rs = await api("runs");
          if (closed) return;
          setRuns(rs);
        }
        disconnected = false;
        setOnline(true);
        setListError("");
      } catch (e) {
        if (closed) return;
        if (e instanceof ConnectionError) {
          disconnected = true;
          setOnline(false);
        } else setListError(e.message);
      }
      if (!closed) timer = setTimeout(poll, 3000);
    }
    poll();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(() => {
    let ok = true,
      timer;
    setDetail(null);
    setDetailError("");
    if (!active || !["Training", "Runs"].includes(page)) return;
    async function poll() {
      try {
        const value = await api("runs/" + active);
        if (!ok) return;
        setDetail(value);
        setDetailError("");
      } catch (e) {
        if (!ok) return;
        setDetailError(
          e instanceof ConnectionError
            ? "Reconnecting to the selected run…"
            : e.message,
        );
      }
      if (ok) timer = setTimeout(poll, 1500);
    }
    poll();
    return () => {
      ok = false;
      clearTimeout(timer);
    };
  }, [active, page]);

  const act = async (fn) => {
    setBusy(true);
    setErr("");
    try {
      return await fn();
    } catch (e) {
      setErr(e.message);
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const configure = (d, forcedMode) => {
    const mode =
        forcedMode ||
        (d?.kind === "stage"
          ? d.interval_minutes === 60
            ? "hourly"
            : "local"
          : "rainfall"),
      item = d || defaultDataset(library, mode);
    setCfg({
      ...preset(mode, item?.id || ""),
      ...(mode !== "rainfall"
        ? { site: "ALL" }
        : {}),
    });
    go("Training", "setup");
  };

  const upload = (files) =>
    act(async () => {
      const form = new FormData();
      for (const f of files)
        form.append("files", f, f.webkitRelativePath || f.name);
      form.append("source", provider.current);
      setStage(await api("stage", form));
      provider.current = "Local import";
      go("Datasets");
    });

  const pickFiles = (src) => {
    provider.current = typeof src === "string" ? src : "Local import";
    fileRef.current.click();
  };

  const pullWawa = (switchToTraining = false) =>
    act(async () => {
      const committed = await api("sources/wawa-apparatus/pull", { days: 60 });
      await refresh();
      setSelected(committed.id);
      if (switchToTraining) {
        setCfg((prev) => ({
          ...preset("local", committed.id),
          name: "QT-LSTM · Barangay Wawa (All Stations HQ, C1–C4)",
          horizons: [1, 6, 18, 36, 144],
          site: "ALL",
        }));
        go("Training", "setup");
      } else {
        go("Datasets");
      }
    });

  const pullWawaDecade = (switchToTraining = false) =>
    act(async () => {
      const committed = await api("sources/wawa-decade-flood/pull", { years: 10 });
      await refresh();
      setSelected(committed.id);
      if (switchToTraining) {
        setCfg({
          ...preset("hourly", committed.id),
          name: "QT-LSTM · 10-Year Wawa Flood (All Stations 2016–2026)",
          site: "ALL",
          lookback: 24,
          horizon: 3,
          horizons: [1, 6, 24, 72, 120, 168],
          hidden: 32,
          epochs: 15,
          batch: 256,
          patience: 5,
          folds: 1,
          arms: ["qt"],
          seeds: [42],
        });
        go("Training", "setup");
      } else {
        go("Datasets");
      }
    });

  const mergeDatasets = (mergeCfg) =>
    act(async () => {
      const committed = await api("library/merge", mergeCfg);
      await refresh();
      setSelected(committed.id);
      go("Datasets");
      return committed;
    });

  const deleteDataset = (datasetId) =>
    act(async () => {
      await api("library/" + datasetId, undefined, "DELETE");
      const nextLib = library.filter((d) => d.id !== datasetId);
      setSelected((cur) => (cur === datasetId ? nextLib[0]?.id || "" : cur));
      await refresh();
    });

  const deleteRun = (runId) =>
    act(async () => {
      await api("runs/" + runId, undefined, "DELETE");
      const nextRuns = runs.filter((r) => r.id !== runId);
      setActive((cur) => (cur === runId ? nextRuns[0]?.id || "" : cur));
      await refresh();
    });

  return (
    <ConnectionRevision.Provider value={revision}>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <div className={sidebarCollapsed ? "shell sidebar-collapsed" : "shell"}>
        <aside className="sidebar">
          <div className="sidebarHead">
            <div className="brand">
              <div className="logo">
                <Icon name="wave" size={22} />
              </div>
              <div className="brand-text">
                Q-Sense <small>Studio</small>
              </div>
            </div>
            <button
              type="button"
              className="secondary sidebar-toggle"
              aria-expanded={!sidebarCollapsed}
              aria-label={sidebarCollapsed ? "Expand navigation sidebar" : "Collapse navigation sidebar"}
              title={sidebarCollapsed ? "Expand navigation" : "Collapse to icons"}
              onClick={toggleSidebar}
            >
              <Icon name={sidebarCollapsed ? "chevronsRight" : "chevronsLeft"} size={16} />
            </button>
          </div>
          <nav aria-label="Primary">
            {pages.map(([p, i]) => (
              <button
                key={p}
                type="button"
                className={page === p ? "on" : ""}
                aria-current={page === p ? "page" : undefined}
                aria-label={p}
                title={sidebarCollapsed ? p : undefined}
                onClick={() =>
                  p === "Training" && !cfg.dataset ? configure() : go(p, "setup")
                }
              >
                <Icon name={i} />
                <span className="nav-label">{p}</span>
              </button>
            ))}
          </nav>
          <div className="sidebarFoot">
            <div className="runtime-pill" title={online ? "Local runtime: PyTorch + Apparatus Lab" : "Connection lost"}>
              <i className={online ? "dot" : "off"} />
              <div className="runtime-text">
                {online ? "Local runtime" : "Connection lost"}
                <small>
                  {online ? "PyTorch + Apparatus Lab" : "Retrying…"}
                </small>
              </div>
            </div>
            <button
              type="button"
              className="secondary"
              aria-label={`Theme (${scheme === "system" ? `Auto: ${resolvedScheme}` : scheme})`}
              title={sidebarCollapsed ? `Theme (${scheme === "system" ? `Auto: ${resolvedScheme}` : scheme})` : undefined}
              onClick={() => setPrefsOpen(true)}
            >
              <Icon name="settings" size={16} />
              <span className="nav-label">
                Theme ({scheme === "system" ? `Auto: ${resolvedScheme}` : scheme})
              </span>
            </button>
          </div>
        </aside>

        <main id="main-content">
          <div className="topbar">
            <span>
              Q-Sense Studio <b>/</b> {page}
            </span>
            <div className="topbar-right">
              <span className="localStatus">
                Barangay Wawa, Tanauan City · {library.length} datasets ·{" "}
                {runs.length} runs
              </span>
            </div>
          </div>

          <article className="workspace-body" aria-busy={busy}>
            <input
              type="file"
              multiple
              ref={fileRef}
              hidden
              onChange={(e) => {
                if (e.target.files.length) upload(e.target.files);
                e.target.value = "";
              }}
            />
            {!online && (
              <div className="notice" role="status">
                Local server disconnected. Studio is retrying automatically. If
                the server was closed, restart it with the Studio launcher.
              </div>
            )}
            {online && (listError || detailError) && (
              <div className="notice" role="status">
                {listError || detailError}
              </div>
            )}
            {err && (
              <div role="alert" className="notice">
                {err}
                <button
                  type="button"
                  className="textButton"
                  onClick={() => setErr("")}
                >
                  Dismiss
                </button>
              </div>
            )}
            {busy && (
              <div role="status" className="working">
                Working…
              </div>
            )}
            <Review
              records={stage}
              discard={() =>
                act(async () => {
                  for (const r of stage) {
                    await api("stage/" + r.id, undefined, "DELETE");
                    setStage((list) => list.filter((x) => x.id !== r.id));
                  }
                })
              }
              accept={() =>
                act(async () => {
                  let first;
                  for (const r of stage) {
                    const saved = await api("stage/" + r.id + "/commit", {});
                    first ??= saved.id;
                    setStage((s) => s.filter((v) => v.id !== r.id));
                  }
                  setSelected(first);
                  await refresh();
                  go("Datasets");
                })
              }
            />

            {page === "Overview" && (
              <Overview
                {...{ library, runs, apparatusStatus, go, configure, pickFiles }}
                openEdge={() => go("Training", "edge")}
                openRun={(v, present = false) => {
                  setActive(v);
                  go(present ? "Training" : "Runs", present ? "panel" : "setup");
                }}
                openData={(v) => {
                  setSelected(v);
                  go("Datasets");
                }}
              />
            )}

            {page === "Datasets" && (
              <Library
                {...{ library, selected, upload, pickFiles, sources }}
                onPullWawa={pullWawa}
                onPullDecade={pullWawaDecade}
                onMergeDatasets={mergeDatasets}
                onDeleteDataset={deleteDataset}
                onCollect={(s, query) =>
                  act(async () =>
                    setStage(
                      await api(
                        "sources/" + s.id + (query ? "/hourly" : "/collect"),
                        query || {},
                      ),
                    ),
                  )
                }
                attach={(s) => pickFiles(s.url)}
                select={setSelected}
                onTrain={configure}
                onMap={(id, c) =>
                  act(async () =>
                    setStage([await api("library/" + id + "/map", c)]),
                  )
                }
              />
            )}

            {page === "Training" && (
              <Training
                key={trainingViewMode}
                initialView={trainingViewMode}
                openPanel={trainingViewMode === "panel"}
                onPullWawa={pullWawa}
                onPullDecade={pullWawaDecade}
                onOpenRuns={() => go("Runs")}
                {...{
                  library,
                  devices,
                  cfg,
                  setCfg,
                  act,
                  runs,
                  active,
                  setActive,
                  detail,
                }}
                start={(c) =>
                  act(async () => {
                    const s = await api("runs", c);
                    await refresh();
                    setActive(s.id);
                    go("Runs");
                  })
                }
              />
            )}

            {page === "Runs" && (
              <Monitor
                present={(runId) => {
                  if (runId) setActive(runId);
                  go("Training", "panel");
                }}
                onDeleteRun={deleteRun}
                onConfigureRun={(c) => {
                  setCfg({ ...preset(c.mode, c.dataset), ...c, arms: ["qt"] });
                  go("Training", "setup");
                }}
                onRetrainSetup={(c) => {
                  setCfg({ ...c, arms: ["qt"], name: c.name + " · retrain" });
                  go("Training", "setup");
                }}
                {...{ runs, active, setActive, detail, act, refresh, busy }}
                duplicate={(c) => {
                  setCfg({ ...c, arms: ["qt"], name: c.name + " · copy" });
                  go("Training", "setup");
                }}
              />
            )}

            {page === "Apparatus" && (
              <ApparatusLab library={library} onStatusChange={setApparatusStatus} />
            )}
          </article>
        </main>
      </div>

      <DisplaySettingsDialog
        open={prefsOpen}
        onClose={() => setPrefsOpen(false)}
        scheme={scheme}
        setScheme={setScheme}
        osScheme={osScheme}
      />
    </ConnectionRevision.Provider>
  );
}

createRoot(document.getElementById("root")).render(<App />);
