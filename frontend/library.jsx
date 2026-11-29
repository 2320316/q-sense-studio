import { WeatherCollection, WeatherMap } from "./weather";
import { WawaMap3D } from "./map3d";
import React, { useEffect, useRef, useState } from "react";
import {
  api,
  Empty,
  Field,
  Heading,
  Icon,
  MapView,
  num,
  Plot,
  Tag,
} from "./common";
import { ContextMenuRow, ModalDialog, ResponsiveTable } from "./webStandards";

export function Review({ records, accept, discard }) {
  return (
    records.length > 0 && (
      <section className="panel">
        <h2>Review import</h2>
        {records.map((r) => (
          <details key={r.id} open={records.length === 1}>
            <summary>
              {r.name} <Tag>{r.kind}</Tag>
            </summary>
            <p>{r.note || r.columns?.join(", ")}</p>
            <small>
              {num(r.rows, 0)} rows or features · {r.duplicates || 0} duplicate
              timestamps · {r.missing || 0} missing targets · {r.gaps || 0} gaps
            </small>
            {r.preview && <Sample item={r} />}
          </details>
        ))}
        <div className="actions">
          <button type="button" onClick={accept}>
            Import {records.length} dataset{records.length === 1 ? "" : "s"}
          </button>
          <button type="button" className="secondary" onClick={discard}>
            Dismiss
          </button>
        </div>
      </section>
    )
  );
}

function Sample({ item }) {
  return (
    <ResponsiveTable
      caption={`${item.name} row preview`}
      headers={item.columns}
      rows={item.preview.map((r) => item.columns.map((k) => r[k]))}
    />
  );
}

export function Sources({ sources, onCollect, attach }) {
  return (
    <>
      <Heading
        title="Data sources"
        desc="Collect public data or attach files delivered by PAGASA CADS, Project NOAH, or UP LiPAD."
      />
      <WeatherMap />
      <WeatherCollection
        sources={sources.filter((s) => s.group === "additional")}
        onCollect={onCollect}
      />
      <h2 className="sectionTitle">Thesis sources</h2>
      <div className="sourceGrid">
        {sources
          .filter((s) => s.group !== "additional")
          .map((s) => (
            <article className="card source" key={s.id}>
              <div className="panelHead" style={{ marginBlockEnd: 0 }}>
                <small>{s.provider}</small>
                <Icon name={s.action === "Collect" ? "down" : "source"} />
              </div>
              <h3>{s.name}</h3>
              <p>
                {s.kind} · <Icon name="pin" size={14} /> {s.area}
              </p>
              <footer className="actions">
                {s.action === "Collect" ? (
                  <button type="button" onClick={() => onCollect(s)}>
                    Collect dataset
                  </button>
                ) : (
                  <a
                    className="button secondary"
                    target="_blank"
                    rel="noreferrer"
                    href={s.url}
                  >
                    {s.action} ↗
                  </a>
                )}
                <button
                  type="button"
                  className="textButton"
                  onClick={() => attach(s)}
                >
                  Attach file
                </button>
              </footer>
            </article>
          ))}
      </div>
    </>
  );
}

const columns = [
  "timestamp",
  "site_id",
  "qa_flag",
  "stage_cm",
  "rain_mm",
  "temp_c",
  "rh_pct",
  "pressure_hpa",
  "lat",
  "lon",
];

function Mapping({ dataset, library, onMap }) {
  const [cfg, set] = useState(() => ({
    name: dataset.name + " · normalized",
    mapping: Object.fromEntries(
      columns.filter((k) => dataset.columns.includes(k)).map((k) => [k, k]),
    ),
    site: "C1",
    timezone: "Asia/Manila",
    provenance: "observed",
    factors: {},
    rain_dataset: "",
    rain_column: "rain_mm",
    rain_time_column: "timestamp",
  }));
  const change = (k, v) => set((s) => ({ ...s, [k]: v }));
  return (
    <details className="panel">
      <summary>Map columns and join observations</summary>
      <div className="formGrid">
        <Field label="Prepared dataset name">
          <input
            value={cfg.name}
            onChange={(e) => change("name", e.target.value)}
          />
        </Field>
        <Field label="Site if absent">
          <input
            value={cfg.site}
            onChange={(e) => change("site", e.target.value)}
          />
        </Field>
        <Field label="Input time zone">
          <input
            value={cfg.timezone}
            onChange={(e) => change("timezone", e.target.value)}
          />
        </Field>
        <Field label="Stage provenance">
          <select
            value={cfg.provenance}
            onChange={(e) => change("provenance", e.target.value)}
          >
            <option value="observed">Measured</option>
            <option value="synthetic">Synthetic warm start</option>
          </select>
        </Field>
        {columns.map((k) => (
          <Field key={k} label={k}>
            <select
              value={cfg.mapping[k] || ""}
              onChange={(e) =>
                change("mapping", { ...cfg.mapping, [k]: e.target.value })
              }
            >
              <option value="">Unmapped</option>
              {dataset.columns.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
        ))}
        {["stage_cm", "rain_mm", "pressure_hpa"].map((k) => (
          <Field key={k} label={k + " unit multiplier"}>
            <input
              type="number"
              step="any"
              value={cfg.factors[k] ?? 1}
              onChange={(e) =>
                change("factors", {
                  ...cfg.factors,
                  [k]: Number(e.target.value),
                })
              }
            />
          </Field>
        ))}
        <Field label="Join separate rainfall file">
          <select
            value={cfg.rain_dataset}
            onChange={(e) => change("rain_dataset", e.target.value)}
          >
            <option value="">Use mapped rain</option>
            {library
              .filter((d) => d.columns && d.id !== dataset.id)
              .map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
          </select>
        </Field>
        {cfg.rain_dataset &&
          ["rain_time_column", "rain_column"].map((k) => (
            <Field key={k} label={k}>
              <input
                value={cfg[k]}
                onChange={(e) => change(k, e.target.value)}
              />
            </Field>
          ))}
      </div>
      <small>
        Unflagged readings default to VALID. Use calibrated interval totals and
        a common vertical datum. The join matches timestamps exactly.
      </small>
      <div className="actions" style={{ marginBlockStart: "8px" }}>
        <button type="button" onClick={() => onMap(cfg)}>
          Preview prepared table
        </button>
      </div>
    </details>
  );
}

export function Library({
  library,
  selected,
  select,
  upload,
  onMap,
  onTrain,
  pickFiles,
  onPullWawa,
  onPullDecade,
  onMergeDatasets,
  onDeleteDataset,
  sources = [],
  onCollect,
  attach,
}) {
  const [item, setItem] = useState(null),
    [site, setSite] = useState(""),
    [overlay, setOverlay] = useState(null);
  const [drawer, setDrawer] = useState(null); // "sources" | "merge3d" | null
  const [timeline, setTimeline] = useState(null);
  const [tlBusy, setTlBusy] = useState(false);
  const [tlErr, setTlErr] = useState("");
  const [listCollapsed, setListCollapsed] = useState(() => {
    try {
      return localStorage.getItem("qsense_datasets_list_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [confirmDeleteDs, setConfirmDeleteDs] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState("");
  const [preparedModal, setPreparedModal] = useState(null); // { title, loading, err, data }
  const folders = useRef();
  const [fail, setFail] = useState("");

  const toggleListCollapsed = () => {
    setListCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("qsense_datasets_list_collapsed", next ? "1" : "0");
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const openPreparedPreview = async (ds) => {
    setPreparedModal({ title: ds.name, loading: true, err: "", data: null });
    try {
      const res = await api(`library/${ds.id}/prepared?limit=80`);
      setPreparedModal({ title: ds.name, loading: false, err: "", data: res });
    } catch (e) {
      setPreparedModal({ title: ds.name, loading: false, err: e.message, data: null });
    }
  };
  const tabular = library.filter((d) => ["stage", "rainfall", "table"].includes(d.kind));
  const [mergeName, setMergeName] = useState("Barangay Wawa Merged 5-Parameter Dataset");
  const [mergeSources, setMergeSources] = useState({
    stage_cm: { dataset_id: "", column: "stage_cm", site: "" },
    rain_mm: { dataset_id: "", column: "rain_mm", site: "" },
    pressure_hpa: { dataset_id: "", column: "pressure_hpa", site: "" },
    rh_pct: { dataset_id: "", column: "rh_pct", site: "" },
    temp_c: { dataset_id: "", column: "temp_c", site: "" },
  });

  useEffect(() => {
    let live = true;
    setItem(null);
    setFail("");
    setTimeline(null);
    setTlErr("");
    if (selected)
      api("library/" + selected)
        .then((x) => {
          if (live) {
            setItem(x);
            setSite(x.sites?.[0] || "");
            const cols = x.columns || [];
            setMergeSources({
              stage_cm: { dataset_id: x.id, column: cols.includes("stage_cm") ? "stage_cm" : cols[0] || "stage_cm", site: x.sites?.[0] || "" },
              rain_mm: { dataset_id: x.id, column: cols.includes("rain_mm") ? "rain_mm" : cols.includes("rfh") ? "rfh" : cols[0] || "rain_mm", site: x.sites?.[0] || "" },
              pressure_hpa: { dataset_id: x.id, column: cols.includes("pressure_hpa") ? "pressure_hpa" : cols[0] || "pressure_hpa", site: x.sites?.[0] || "" },
              rh_pct: { dataset_id: x.id, column: cols.includes("rh_pct") ? "rh_pct" : cols[0] || "rh_pct", site: x.sites?.[0] || "" },
              temp_c: { dataset_id: x.id, column: cols.includes("temp_c") ? "temp_c" : cols[0] || "temp_c", site: x.sites?.[0] || "" },
            });
          }
        })
        .catch((e) => setFail(e.message));
    return () => {
      live = false;
    };
  }, [selected]);

  const loadTimeline = async (dsId = selected, dsSite = site) => {
    if (!dsId) return;
    setTlBusy(true);
    setTlErr("");
    try {
      const qs = new URLSearchParams();
      if (dsSite) qs.set("site", dsSite);
      qs.set("limit", "360");
      const res = await api(`library/${dsId}/timeline?${qs.toString()}`);
      setTimeline(res);
    } catch (e) {
      setTlErr(e.message);
    } finally {
      setTlBusy(false);
    }
  };
  const rows =
    item?.series
      ?.filter((r) => !site || r[3] === site)
      .map((r) => ({
        timestamp: r[0],
        [item.kind === "rainfall" ? "Rainfall" : "Stage"]: r[1],
        Rainfall: item.kind === "rainfall" ? r[1] : r[2],
      })) || [];
  return (
    <>
      <Heading
        title="Dataset library"
        desc="Pull from public sources, merge 5 sensor parameters, project onto the 3D Barangay Wawa flood map, and inspect observations."
      >
        <button
          type="button"
          className={drawer === "sources" ? "" : "secondary"}
          onClick={() => setDrawer((d) => (d === "sources" ? null : "sources"))}
        >
          Pull from Sources
        </button>
        <button
          type="button"
          className={drawer === "merge3d" ? "" : "secondary"}
          onClick={() => {
            setDrawer((d) => {
              const next = d === "merge3d" ? null : "merge3d";
              if (next === "merge3d" && selected && !timeline) {
                loadTimeline(selected, site);
              }
              return next;
            });
          }}
        >
          Merge Parameters &amp; Project 3D Map
        </button>
        <button
          type="button"
          className="secondary"
          onClick={() => folders.current.click()}
        >
          Import folder
        </button>
        <button type="button" onClick={() => pickFiles()}>
          <Icon name="upload" />
          Import files
        </button>
      </Heading>
      {drawer === "sources" && (
        <section className="panel sources-drawer">
          <div className="panelHead">
            <div>
              <h2>Pull Datasets from Sources</h2>
              <small>Fetch live historical weather, flood discharge proxy, rainfall, or hazard layers directly into your Datasets library.</small>
            </div>
            <button type="button" className="secondary" onClick={() => setDrawer(null)}>
              Close
            </button>
          </div>
          <div className="actions" style={{ marginBlockEnd: "14px" }}>
            {onPullDecade && (
              <button type="button" onClick={() => onPullDecade(false)}>
                Pull 10-Year Flood Dataset (ERA5 + GloFAS)
              </button>
            )}
            {onPullWawa && (
              <button type="button" className="secondary" onClick={() => onPullWawa(false)}>
                Pull 60-Day Wawa Apparatus Dataset (10-min)
              </button>
            )}
          </div>
          {sources.length > 0 && (
            <>
              <WeatherMap />
              <WeatherCollection
                sources={sources.filter((s) => s.group === "additional")}
                onCollect={onCollect}
              />
              <h3 className="sectionTitle">Public Archives &amp; Provider Sources</h3>
              <div className="sourceGrid">
                {sources
                  .filter((s) => s.group !== "additional")
                  .map((s) => (
                    <article className="card source" key={s.id}>
                      <div className="panelHead" style={{ marginBlockEnd: 0 }}>
                        <small>{s.provider}</small>
                        <Icon name={s.action === "Collect" ? "down" : "source"} />
                      </div>
                      <h3>{s.name}</h3>
                      <p>
                        {s.kind} · <Icon name="pin" size={14} /> {s.area}
                      </p>
                      <footer className="actions">
                        {s.action === "Collect" ? (
                          <button type="button" onClick={() => onCollect?.(s)}>
                            Collect dataset
                          </button>
                        ) : (
                          <a
                            className="button secondary"
                            target="_blank"
                            rel="noreferrer"
                            href={s.url}
                          >
                            {s.action} ↗
                          </a>
                        )}
                        {attach && (
                          <button
                            type="button"
                            className="textButton"
                            onClick={() => attach(s)}
                          >
                            Attach file
                          </button>
                        )}
                      </footer>
                    </article>
                  ))}
              </div>
            </>
          )}
        </section>
      )}
      {drawer === "merge3d" && (
        <section className="panel">
          <div className="panelHead">
            <div>
              <h2>Merge Parameters &amp; Project onto 3D Flood Map</h2>
              <small>Combine Rainfall, Water Level / Flood, Pressure, Humidity, and Temperature into one unified dataset and animate its timeline across Barangay Wawa (sensor nodes hidden in Datasets view).</small>
            </div>
            <button type="button" className="secondary" onClick={() => setDrawer(null)}>
              Close
            </button>
          </div>
          {tabular.length > 0 ? (
            <>
              <div className="formGrid">
                <Field label="Merged dataset name">
                  <input value={mergeName} onChange={(e) => setMergeName(e.target.value)} />
                </Field>
                {[
                  ["stage_cm", "Water Level / Flood · stage_cm"],
                  ["rain_mm", "Rainfall Rate · rain_mm"],
                  ["pressure_hpa", "Pressure · pressure_hpa"],
                  ["rh_pct", "Humidity · rh_pct"],
                  ["temp_c", "Temperature · temp_c"],
                ].map(([paramKey, paramLabel]) => {
                  const candidates = tabular.filter(
                    (d) =>
                      !d.columns?.length ||
                      d.columns.includes(paramKey) ||
                      (paramKey === "rain_mm" && d.columns.includes("rfh")),
                  );
                  const list = candidates.length ? candidates : tabular;
                  return (
                    <Field
                      key={paramKey}
                      label={paramLabel}
                      hint={`Pulls hardcoded ${paramKey} column from selected dataset`}
                    >
                      <select
                        aria-label={`${paramLabel} source dataset`}
                        value={mergeSources[paramKey]?.dataset_id || ""}
                        onChange={(e) => {
                          const ds = tabular.find((d) => d.id === e.target.value);
                          const fixedCol =
                            paramKey === "rain_mm" && !ds?.columns?.includes("rain_mm") && ds?.columns?.includes("rfh")
                              ? "rfh"
                              : paramKey;
                          setMergeSources((prev) => ({
                            ...prev,
                            [paramKey]: {
                              dataset_id: e.target.value,
                              column: fixedCol,
                              site: ds?.sites?.[0] || "",
                            },
                          }));
                        }}
                      >
                        <option value="">Select dataset</option>
                        {list.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  );
                })}
              </div>
              <div className="actions" style={{ marginBlock: "10px 14px" }}>
                <button
                  type="button"
                  onClick={async () => {
                    const stageDs = tabular.find((d) => d.id === mergeSources.stage_cm?.dataset_id);
                    const merged = await onMergeDatasets?.({
                      name: mergeName,
                      site: stageDs?.sites?.[0] || "HQ",
                      sources: mergeSources,
                    });
                    if (merged?.id) {
                      await loadTimeline(merged.id, merged.sites?.[0] || "");
                    }
                  }}
                >
                  Merge &amp; Save Unified Dataset
                </button>
                {selected && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={tlBusy}
                    onClick={() => loadTimeline(selected, site)}
                  >
                    {tlBusy ? "Loading 3D timeline…" : "Project Selected Dataset to 3D Map"}
                  </button>
                )}
              </div>
              {tlErr && <p className="notice">{tlErr}</p>}
              {timeline && (
                <WawaMap3D
                  frames={timeline.frames}
                  floodThresholdCm={timeline.stats?.p90_stage || 120}
                  showNodes={false}
                  allowManualPlot={true}
                  activeSite={timeline.site}
                  title={`3D Flood Timeline · ${timeline.name}`}
                />
              )}
            </>
          ) : (
            <Empty>Pull a dataset from Sources or import CSV files first to merge parameters.</Empty>
          )}
        </section>
      )}
      <input
        ref={folders}
        type="file"
        webkitdirectory=""
        multiple
        hidden
        onChange={(e) => {
          upload(e.target.files);
          e.target.value = "";
        }}
      />
      <div
        className="drop"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          upload(e.dataTransfer.files);
        }}
      >
        <Icon name="upload" /> Drop CSV, Excel or GIS files here
      </div>
      <div className={listCollapsed ? "libraryGrid list-collapsed" : "libraryGrid"}>
        {!listCollapsed && (
          <section className="panel list-pane">
            <div className="panelHead">
              <h2>
                Datasets <small>{library.length}</small>
              </h2>
              <button
                type="button"
                className="secondary icon-btn"
                aria-expanded={!listCollapsed}
                aria-label="Collapse datasets list"
                title="Collapse datasets list for full-width detail"
                onClick={toggleListCollapsed}
              >
                <Icon name="chevronsLeft" size={16} />
              </button>
            </div>
            {!library.length && <Empty>Import a source file to begin.</Empty>}
            {library.map((r) => (
              <ContextMenuRow
                key={r.id}
                selected={r.id === selected}
                onSelect={() => select(r.id)}
                rowAriaLabel={`${r.name} (${r.kind}, ${num(r.rows, 0)} records)`}
                menuLabel={`${r.name} actions`}
                items={[
                  {
                    id: "project-3d",
                    label: "Project 3D map",
                    disabled: !["stage", "rainfall"].includes(r.kind),
                    onSelect: () => {
                      select(r.id);
                      setDrawer("merge3d");
                      loadTimeline(r.id, r.sites?.[0] || "");
                    },
                  },
                  {
                    id: "configure-training",
                    label: "Configure training",
                    disabled: !["stage", "rainfall"].includes(r.kind),
                    onSelect: () => {
                      select(r.id);
                      onTrain(r);
                    },
                  },
                  {
                    id: "preview-prepared",
                    label: "Preview prepared table",
                    onSelect: () => {
                      select(r.id);
                      openPreparedPreview(r);
                    },
                  },
                  {
                    id: "delete-dataset",
                    label: "Delete dataset",
                    danger: true,
                    dividerBefore: true,
                    onSelect: () => {
                      setDeleteErr("");
                      setConfirmDeleteDs(r);
                    },
                  },
                ]}
              >
                <Icon name={r.kind === "map" ? "pin" : "file"} />
                <span>
                  {r.name}
                  <small>
                    {r.kind} · {num(r.rows, 0)} records
                  </small>
                </span>
              </ContextMenuRow>
            ))}
          </section>
        )}
        <div className="detail-pane">
          {listCollapsed && (
            <div className="pane-restore-bar">
              <button
                type="button"
                className="secondary"
                aria-expanded={false}
                onClick={toggleListCollapsed}
              >
                <Icon name="chevronsRight" size={16} />
                Show Datasets ({library.length})
              </button>
              <small>Full-detail workspace · right-click datasets inside the list for quick actions</small>
            </div>
          )}
          {fail && <p>{fail}</p>}
          {item && (
            <>
              <section className="panel">
                <div className="panelHead">
                  <h2>{item.name}</h2>
                  <Tag>{item.kind}</Tag>
                </div>
                {["era5_stage_proxy", "era5_glofas_flood_proxy"].includes(item.provenance) && (
                  <div className="synthetic-banner" role="note">
                    <strong>
                      {item.provenance === "era5_glofas_flood_proxy"
                        ? "10-YEAR ERA5 WEATHER + GLOFAS FLOOD PROXY — NOT FIELD LOGS:"
                        : "ERA5 WEATHER + HYDROLOGY STAGE PROXY — NOT FIELD DATA:"}
                    </strong>{" "}
                    Tipping-bucket rainfall (<code>rain_mm</code>), BME280 pressure (<code>pressure_hpa</code>), and DHT22 temperature/humidity (<code>temp_c</code>, <code>rh_pct</code>) come from Open-Meteo ERA5; water level (<code>stage_cm</code>) is derived from{" "}
                    {item.provenance === "era5_glofas_flood_proxy"
                      ? "GloFAS daily river discharge + hourly rainfall runoff"
                      : "a coupled rainfall-runoff model"}{" "}
                    for training &amp; testing.
                  </div>
                )}
                <p>{item.note || item.source}</p>
                <div className="miniStats">
                  <span>
                    Records<b>{num(item.rows, 0)}</b>
                  </span>
                  <span>
                    Duplicates<b>{item.duplicates ?? "—"}</b>
                  </span>
                  <span>
                    Missing targets<b>{item.missing ?? "—"}</b>
                  </span>
                  <span>
                    Gaps<b>{item.gaps ?? "—"}</b>
                  </span>
                </div>
                {item.series?.length > 0 && (
                  <>
                    <Field label="Monitoring site">
                      <select
                        value={site}
                        onChange={(e) => setSite(e.target.value)}
                      >
                        {item.sites.map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </Field>
                    <Plot
                      rows={rows}
                      fields={
                        item.kind === "rainfall"
                          ? ["Rainfall"]
                          : ["Stage", "Rainfall"]
                      }
                      unit={
                        item.kind === "rainfall"
                          ? "Rainfall (mm)"
                          : "Stage (cm) · rainfall (mm)"
                      }
                    />
                  </>
                )}
                {item.kind === "map" && <MapView layer={item} />}
                {item.kind === "stage" && (
                  <>
                    <Field label="Hazard overlay">
                      <select
                        defaultValue=""
                        onChange={async (e) =>
                          setOverlay(
                            e.target.value
                              ? await api("library/" + e.target.value)
                              : null,
                          )
                        }
                      >
                        <option value="">Site coordinates</option>
                        {library
                          .filter((d) => d.kind === "map")
                          .map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                      </select>
                    </Field>
                    <MapView layer={overlay} locations={item.locations} />
                  </>
                )}
                {item.columns && (
                  <details>
                    <summary>Column and row preview</summary>
                    <Sample item={item} />
                  </details>
                )}
                <details>
                  <summary>Source and integrity</summary>
                  <p className="wrap">
                    {item.source} · {item.created}
                  </p>
                  <code className="wrap">{item.sha256}</code>
                </details>
                {["stage", "rainfall"].includes(item.kind) && (
                  <div className="actions" style={{ marginBlockStart: "12px" }}>
                    <button type="button" onClick={() => onTrain(item)}>
                      Configure training <Icon name="arrow" />
                    </button>
                  </div>
                )}
              </section>
              {item.columns && (
                <Mapping
                  key={item.id}
                  dataset={item}
                  library={library}
                  onMap={(cfg) => onMap(item.id, cfg)}
                />
              )}
            </>
          )}
        </div>
      </div>

      <ModalDialog
        open={Boolean(confirmDeleteDs)}
        onClose={() => {
          if (!deleteBusy) {
            setConfirmDeleteDs(null);
            setDeleteErr("");
          }
        }}
        title="Delete dataset?"
      >
        {confirmDeleteDs && (
          <div style={{ display: "grid", gap: "12px" }}>
            <p>
              Permanently delete <strong>{confirmDeleteDs.name}</strong> ({confirmDeleteDs.kind},{" "}
              {num(confirmDeleteDs.rows, 0)} records)?
            </p>
            <p className="hint">
              This removes the dataset files from your local Q-Sense Studio library and cannot be undone.
            </p>
            {deleteErr && <p role="alert" className="notice">{deleteErr}</p>}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={deleteBusy}
                onClick={() => {
                  setConfirmDeleteDs(null);
                  setDeleteErr("");
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="danger"
                disabled={deleteBusy}
                onClick={async () => {
                  setDeleteBusy(true);
                  setDeleteErr("");
                  try {
                    await onDeleteDataset?.(confirmDeleteDs.id);
                    setConfirmDeleteDs(null);
                  } catch (e) {
                    setDeleteErr(e.message);
                  } finally {
                    setDeleteBusy(false);
                  }
                }}
              >
                {deleteBusy ? "Deleting…" : "Delete permanently"}
              </button>
            </div>
          </div>
        )}
      </ModalDialog>

      <ModalDialog
        open={Boolean(preparedModal)}
        onClose={() => setPreparedModal(null)}
        wide
        title={preparedModal ? `Prepared Table · ${preparedModal.title}` : "Prepared Table"}
      >
        {preparedModal && (
          <div style={{ display: "grid", gap: "12px" }}>
            {preparedModal.loading && <p className="working">Loading prepared schema and sample rows…</p>}
            {preparedModal.err && <p role="alert" className="notice">{preparedModal.err}</p>}
            {preparedModal.data && (
              <>
                <div className="miniStats">
                  <span>
                    Total Rows<b>{num(preparedModal.data.total_rows, 0)}</b>
                  </span>
                  <span>
                    Stations Included<b>{(preparedModal.data.stations || []).join(", ") || "Single"}</b>
                  </span>
                  <span>
                    Prepared Columns<b>{preparedModal.data.columns?.length || 0}</b>
                  </span>
                </div>
                <ResponsiveTable
                  caption={`Prepared table preview for ${preparedModal.title}`}
                  headers={preparedModal.data.columns || []}
                  rows={(preparedModal.data.rows || []).map((row) =>
                    (preparedModal.data.columns || []).map((col) => row[col] ?? ""),
                  )}
                />
              </>
            )}
          </div>
        )}
      </ModalDialog>
    </>
  );
}
