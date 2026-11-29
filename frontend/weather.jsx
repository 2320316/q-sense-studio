import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Field, Icon } from "./common";
import { FieldError, useFormValidation } from "./webStandards";

const studio = "https://noah.up.edu.ph/noah-studio";
const weather = "https://noah.up.edu.ph/weather-updates/rainfall-contour";
const bounds = [
  [3.85, 115.35],
  [21.55, 128.25],
];

export function WeatherMap() {
  const host = useRef(null),
    map = useRef(null);
  const [enabled, setEnabled] = useState(true),
    [hours, setHours] = useState(1);
  const [version, setVersion] = useState(0),
    [status, setStatus] = useState("");
  useEffect(() => {
    const m = L.map(host.current, { scrollWheelZoom: false }).setView(
      [13.5, 122],
      5,
    );
    map.current = m;
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution:
        '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(m);
    L.circleMarker([14.064146, 121.0762477], {
      radius: 4,
      color: "#1c2625",
      fillColor: "white",
      fillOpacity: 1,
    })
      .bindTooltip("Barangay Hall of Wawa (HQ)")
      .addTo(m);
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    if (!enabled) {
      setStatus("Weather layer off");
      return;
    }
    const m = map.current;
    let layer,
      pending,
      timer,
      disposed = false;
    const load = () => {
      const url = `https://webgis-static.up.edu.ph/api/contours/${hours}hr_latest_rainfall_contour.png?t=${Date.now()}`;
      setStatus("Fetching rainfall layer…");
      pending = L.imageOverlay(url, bounds, {
        opacity: 0,
        interactive: false,
        attribution: "UP NOAH rainfall contours",
      });
      const finished = (message) => {
        setStatus(message);
        timer = setTimeout(load, 5 * 60 * 1000);
      };
      pending
        .once("load", () => {
          if (disposed) return;
          layer?.remove();
          layer = pending.setOpacity(0.72);
          finished(
            "Retrieved " +
              new Date().toLocaleTimeString() +
              " · see image for product time",
          );
        })
        .once("error", () => {
          if (disposed) return;
          pending.remove();
          finished(
            layer
              ? "Update failed · showing previous image"
              : "Weather layer unavailable",
          );
        })
        .addTo(m);
    };
    load();
    return () => {
      disposed = true;
      clearTimeout(timer);
      pending?.off().remove();
      layer?.remove();
    };
  }, [enabled, hours, version]);
  return (
    <section className="panel weatherPanel">
      <div className="panelHead">
        <div>
          <h2>NOAH weather</h2>
          <small>Philippines · latest rainfall contours</small>
        </div>
        <label className="toggle">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />{" "}
          Weather updates
        </label>
      </div>
      <div
        className="weatherMap"
        ref={host}
        aria-label="Interactive Philippine rainfall map"
      />
      <div className="weatherTools">
        <Field label="Accumulation">
          <select value={hours} onChange={(e) => setHours(+e.target.value)}>
            {[1, 3, 6, 12, 24].map((n) => (
              <option key={n} value={n}>
                {n} hour{n > 1 ? "s" : ""}
              </option>
            ))}
          </select>
        </Field>
        <div>
          <small aria-live="polite">{status}</small>
          <small>Checks every 5 minutes while enabled</small>
        </div>
        <button
          type="button"
          className="secondary"
          disabled={!enabled}
          onClick={() => setVersion((v) => v + 1)}
        >
          Refresh layer
        </button>
        <a
          href={`https://webgis-static.up.edu.ph/api/contours/${hours}hr_latest_rainfall_contour.png`}
          target="_blank"
          rel="noreferrer"
        >
          Full-size rainfall image ↗
        </a>
        <a href={weather} target="_blank" rel="noreferrer">
          NOAH Weather Updates ↗
        </a>
        <a href={studio} target="_blank" rel="noreferrer">
          NOAH Studio ↗
        </a>
      </div>
      {enabled && (
        <details>
          <summary>Rainfall legend</summary>
          <img
            className="rainLegend"
            alt={hours + "-hour rainfall contour legend from UP NOAH"}
            src={`https://noah.up.edu.ph/assets/legends/rainfall-contour/rainfall-contour-legend-${hours}hr.png`}
          />
        </details>
      )}
    </section>
  );
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function utcIsoOffset(daysAgo) {
  const d = new Date(Date.now() - daysAgo * 86400000);
  return d.toISOString().slice(0, 10);
}

function CalendarDateField({ label, value, min, max, errorId, errorText, onChange }) {
  const inputId = useId();
  const [calOpen, setCalOpen] = useState(false);
  const initialDate = value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : utcIsoOffset(3);
  const [viewYear, setViewYear] = useState(() => Number(initialDate.slice(0, 4)));
  const [viewMonth, setViewMonth] = useState(() => Number(initialDate.slice(5, 7)) - 1);

  useEffect(() => {
    if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      setViewYear(Number(value.slice(0, 4)));
      setViewMonth(Number(value.slice(5, 7)) - 1);
    }
  }, [value]);

  const maxYear = max ? Number(max.slice(0, 4)) : new Date().getUTCFullYear();
  const years = useMemo(() => {
    const list = [];
    for (let y = 2014; y <= maxYear; y++) list.push(y);
    return list;
  }, [maxYear]);

  const cells = useMemo(() => {
    const firstDow = new Date(Date.UTC(viewYear, viewMonth, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();
    const out = [];
    for (let i = 0; i < firstDow; i++) out.push(null);
    for (let d = 1; d <= daysInMonth; d++) {
      const iso = `${viewYear}-${String(viewMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      const disabled = (min && iso < min) || (max && iso > max);
      out.push({ day: d, iso, disabled });
    }
    return out;
  }, [viewYear, viewMonth, min, max]);

  const stepMonth = (delta) => {
    const d = new Date(Date.UTC(viewYear, viewMonth + delta, 1));
    setViewYear(d.getUTCFullYear());
    setViewMonth(d.getUTCMonth());
  };

  return (
    <div className="field calendar-field">
      <label htmlFor={inputId}>{label}</label>
      <span className="hint">YYYY-MM-DD (UTC) · use calendar picker</span>
      <div className="date-input-row">
        <input
          id={inputId}
          required
          type="date"
          min={min}
          max={max}
          value={value}
          data-error={errorId}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          className={calOpen ? "icon-btn" : "secondary icon-btn"}
          aria-expanded={calOpen}
          aria-label={`Open calendar for ${label}`}
          title={`Pick ${label} on calendar`}
          onClick={() => setCalOpen((o) => !o)}
        >
          <Icon name="calendar" size={16} />
        </button>
      </div>
      {calOpen && (
        <div className="calendar-popover" role="region" aria-label={`${label} calendar`}>
          <div className="calendar-head">
            <button
              type="button"
              className="secondary icon-btn"
              aria-label="Previous month"
              onClick={() => stepMonth(-1)}
            >
              ‹
            </button>
            <div className="calendar-ym">
              <span>{MONTH_NAMES[viewMonth]}</span>
              <select
                aria-label="Calendar year"
                value={viewYear}
                onChange={(e) => setViewYear(Number(e.target.value))}
              >
                {years.map((y) => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="secondary icon-btn"
              aria-label="Next month"
              onClick={() => stepMonth(1)}
            >
              ›
            </button>
          </div>
          <div className="calendar-grid">
            {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((wd) => (
              <span key={wd} className="calendar-wd">{wd}</span>
            ))}
            {cells.map((c, idx) =>
              c ? (
                <button
                  key={c.iso}
                  type="button"
                  disabled={Boolean(c.disabled)}
                  className={c.iso === value ? "calendar-day selected" : "secondary calendar-day"}
                  onClick={() => {
                    onChange(c.iso);
                    setCalOpen(false);
                  }}
                >
                  {c.day}
                </button>
              ) : (
                <span key={`empty-${idx}`} />
              ),
            )}
          </div>
        </div>
      )}
      <FieldError id={errorId}>{errorText}</FieldError>
    </div>
  );
}

export function WeatherCollection({ sources, onCollect }) {
  const formRef = useRef(null);
  useFormValidation(formRef);
  const [provider, setProvider] = useState("era5");
  const todayUtc = utcIsoOffset(0);
  const [query, setQuery] = useState(() => ({
    latitude: "14.064146",
    longitude: "121.0762477",
    start: utcIsoOffset(33),
    end: utcIsoOffset(3),
  }));
  const source = sources.find((s) => s.id === provider);
  if (!source) return null;

  return (
    <section className="panel">
      <div className="panelHead">
        <div>
          <h2>Additional sources</h2>
          <p style={{ marginBlockEnd: 0 }}>
            Collect hourly gridded rainfall (1–366 historical UTC days per request) anchored to Barangay Hall of Wawa (HQ) or custom coordinates.
          </p>
        </div>
        <button
          type="button"
          className="secondary"
          onClick={() =>
            setQuery((q) => ({
              ...q,
              latitude: "14.064146",
              longitude: "121.0762477",
            }))
          }
        >
          Use Barangay Hall of Wawa (HQ)
        </button>
      </div>
      <form
        ref={formRef}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!formRef.current?.reportValidity()) return;
          onCollect(source, {
            ...query,
            latitude: +query.latitude,
            longitude: +query.longitude,
          });
        }}
      >
        <div className="formGrid">
          <Field label="Weather archive">
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            >
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.provider} · {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Latitude"
            hint="Barangay Hall of Wawa (HQ): 14.064146 · WGS84 decimal degrees (−90 to +90)"
          >
            <input
              required
              type="number"
              step="any"
              min={-90}
              max={90}
              value={query.latitude}
              data-error="weather-latitude-err"
              onChange={(e) => setQuery({ ...query, latitude: e.target.value })}
            />
            <FieldError id="weather-latitude-err">
              Enter a valid latitude between −90 and 90.
            </FieldError>
          </Field>
          <Field
            label="Longitude"
            hint="Barangay Hall of Wawa (HQ): 121.0762477 · WGS84 decimal degrees (−180 to +180)"
          >
            <input
              required
              type="number"
              step="any"
              min={-180}
              max={180}
              value={query.longitude}
              data-error="weather-longitude-err"
              onChange={(e) => setQuery({ ...query, longitude: e.target.value })}
            />
            <FieldError id="weather-longitude-err">
              Enter a valid longitude between −180 and 180.
            </FieldError>
          </Field>
          <CalendarDateField
            label="Start date (UTC)"
            value={query.start}
            max={query.end && query.end <= todayUtc ? query.end : todayUtc}
            errorId="weather-start-err"
            errorText="Select a valid historical start date (UTC)."
            onChange={(val) => setQuery({ ...query, start: val })}
          />
          <CalendarDateField
            label="End date (UTC)"
            value={query.end}
            min={query.start}
            max={todayUtc}
            errorId="weather-end-err"
            errorText="Select a valid historical end date on or after Start date (UTC)."
            onChange={(val) => setQuery({ ...query, end: val })}
          />
        </div>
        <div className="actions">
          <button type="submit">Collect hourly rainfall</button>
          <a href={source.url} target="_blank" rel="noreferrer">
            Provider documentation ↗
          </a>
        </div>
      </form>
    </section>
  );
}
