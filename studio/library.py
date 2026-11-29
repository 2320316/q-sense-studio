"""Local input staging, coordinate-aware map previews, and observation preparation."""

import csv
import json
import math
import shutil
from bisect import bisect_left
from collections import Counter
from datetime import datetime, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

import numpy as np
from .storage import ROOT, digest, folder, now, read, save

TABLES = {".csv", ".xlsx"}
LAYERS = {".shp", ".geojson", ".tif", ".tiff"}
SIDECARS = {".shx", ".dbf", ".prj", ".cpg"}
CANON = [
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
]


def thin(seq, limit):
    if len(seq) <= limit:
        return seq
    return [seq[i] for i in np.linspace(0, len(seq) - 1, limit, dtype=int)]


def summarize_csv(path, name):
    with path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        cols = reader.fieldnames or []
        if not cols or len(cols) != len(set(cols)):
            raise ValueError(f"Missing or duplicate column names in {name}")
        preview, series, stations, locations = [], [], set(), {}
        rain = {"date", "rfh", "version"}.issubset(cols)
        kind = (
            "rainfall"
            if rain
            else (
                "stage"
                if {"timestamp", "stage_cm", "site_id", "qa_flag", "rain_mm"}.issubset(
                    cols
                )
                else "table"
            )
        )
        if "adm4_pcode" in cols:
            kind = "hazard table"
        dates, repeats, last, intervals, missing = set(), 0, {}, Counter(), 0
        rain_values = []
        n = 0
        for n, row in enumerate(reader, 1):
            if len(preview) < 5:
                preview.append({k: str(row.get(k) or "")[:160] for k in cols})
            if rain and row.get("PCODE", "PH04010") != "PH04010":
                continue
            site = row.get("site_id") or ("PH04010" if rain else "")
            if site:
                stations.add(site)
            t = row.get("timestamp") or row.get("date")
            if t and (rain or kind == "stage"):
                repeats += (site, t) in dates
                dates.add((site, t))
                d = datetime.fromisoformat(t)
                if rain:
                    rain_values.append((t, row["rfh"], row["version"]))
                if site in last:
                    seconds = int((d - last[site]).total_seconds())
                    if seconds > 0:
                        intervals[seconds] += 1
                last[site] = d

                def number(key):
                    try:
                        v = float(row[key])
                        return v if math.isfinite(v) else None
                    except (TypeError, ValueError, KeyError):
                        return None

                value = number("rfh" if rain else "stage_cm")
                missing += value is None
                series.append([t, value, number("rain_mm"), site])
                if number("lon") is not None and number("lat") is not None:
                    locations[site] = [number("lon"), number("lat")]
        cadence = intervals.most_common(1)[0][0] if intervals else 0
        gaps = sum(
            n
            for delta, n in intervals.items()
            if delta > (11 * 86400 if rain else cadence)
        )
        detail = dict(
            kind=kind,
            columns=cols,
            rows=n,
            preview=preview,
            sites=sorted(stations),
            series=thin(sorted(series), 1200),
            locations=locations,
            duplicates=repeats,
            missing=missing,
            gaps=int(gaps),
            interval_minutes=cadence // 60,
        )
        if rain:
            detail["note"] = (
                f"{len(rain_values):,} Batangas dekads · next-period rainfall (mm)"
            )
        elif kind == "hazard table":
            detail["note"] = "Static susceptibility percentages · geographic context"
        return detail


def vector_preview(geometries, convert):
    paths = []

    def add(coordinates):
        if len(paths) < 800 and coordinates:
            pts = (
                coordinates
                if isinstance(coordinates[0], (list, tuple))
                else [coordinates]
            )
            paths.append([list(convert(*p[:2])) for p in thin(pts, 100)])

    for geom in geometries:
        coords = geom.get("coordinates", [])
        typ = geom.get("type")
        if typ in ("Point", "LineString", "MultiPoint"):
            add(coords)
        elif typ in ("Polygon", "MultiLineString"):
            for ring in coords:
                add(ring)
        elif typ == "MultiPolygon":
            for poly in coords:
                for ring in poly:
                    add(ring)
    return paths


def layer(path):
    identity = lambda x, y: (x, y)
    extra = {}
    if path.suffix.lower() == ".shp":
        import shapefile
        from pyproj import Transformer

        if not all(path.with_suffix(ext).exists() for ext in (".dbf", ".shx", ".prj")):
            raise ValueError(f"{path.name} needs matching .dbf, .shx and .prj files")
        tf = Transformer.from_crs(
            path.with_suffix(".prj").read_text(encoding="utf-8", errors="replace"),
            4326,
            always_xy=True,
        )
        with shapefile.Reader(str(path)) as reader:
            box = tf.transform_bounds(*reader.bbox)
            ids = thin(list(range(len(reader))), 250)
            paths = []
            for i in ids:
                shp = reader.shape(i)
                edges = (
                    list(shp.parts) + [len(shp.points)]
                    if hasattr(shp, "parts")
                    else [0, len(shp.points)]
                )
                for k in thin(list(range(len(edges) - 1)), 4):
                    start, end = edges[k : k + 2]
                    if end > start:
                        take = np.linspace(
                            start, end - 1, min(100, end - start), dtype=int
                        )
                        paths.append(
                            [list(tf.transform(*shp.points[j][:2])) for j in take]
                        )
            count = len(reader)
    elif path.suffix.lower() == ".geojson":
        obj = json.loads(path.read_text(encoding="utf-8-sig"))
        feats = obj.get("features", [obj])
        geoms = [f.get("geometry", f) for f in feats if f.get("geometry", f)]
        paths = vector_preview(thin(geoms, 250), identity)
        pts = np.array([p for ring in paths for p in ring])
        if not pts.size:
            raise ValueError("No supported GeoJSON geometry")
        box = [*pts.min(axis=0), *pts.max(axis=0)]
        count = len(geoms)
    else:
        import rasterio
        from rasterio.warp import transform_bounds

        with rasterio.open(path) as raster:
            box = transform_bounds(raster.crs, 4326, *raster.bounds)
            pixels = raster.read(1, out_shape=(48, 64), masked=True).astype(float)
            extra["grid"] = [
                [None if not np.isfinite(v) else float(v) for v in row]
                for row in pixels.filled(np.nan)
            ]
            count = raster.width * raster.height
        paths = []
    west, south, east, north = box
    overlaps = west <= 121.47 and east >= 120.57 and south <= 14.23 and north >= 13.59
    return dict(
        kind="map",
        bounds=list(box),
        paths=paths,
        rows=count,
        note="Intersects Batangas bounds" if overlaps else "Outside Batangas bounds",
        **extra,
    )


def inspect_files(raw, source="Local import", provenance="observed"):
    records = []
    for file in sorted(raw.iterdir()):
        ext = file.suffix.lower()
        if ext not in TABLES | LAYERS:
            continue
        work = ROOT / "staged" / uuid4().hex
        work.mkdir(parents=True)
        try:
            trusted = work / ("input" + ext)
            shutil.copyfile(file, trusted)
            members = {file.name: digest(trusted)}
            if ext == ".shp":
                for peer in raw.iterdir():
                    if (
                        peer.stem.lower() == file.stem.lower()
                        and peer.suffix.lower() in SIDECARS
                    ):
                        shutil.copyfile(peer, trusted.with_suffix(peer.suffix.lower()))
                        members[peer.name] = digest(peer)
            if ext == ".xlsx":
                from openpyxl import load_workbook

                book = load_workbook(trusted, read_only=True, data_only=True)
                try:
                    with (work / "table.csv").open(
                        "w", encoding="utf8", newline=""
                    ) as f:
                        csv.writer(f).writerows(book.active.values)
                finally:
                    book.close()
                trusted = work / "table.csv"
            detail = (
                summarize_csv(trusted, file.name) if ext in TABLES else layer(trusted)
            )
            detail.update(
                id=work.name,
                name=file.name,
                source=source,
                created=now(),
                file=trusted.name,
                hashes=members,
                sha256=digest(trusted),
                provenance=provenance,
            )
            save(work / "info.json", detail)
            records.append(detail)
        except Exception:
            shutil.rmtree(work)
            for earlier in records:
                shutil.rmtree(ROOT / "staged" / earlier["id"], ignore_errors=True)
            raise
    if not records:
        raise ValueError("Choose CSV, XLSX, a complete shapefile, GeoJSON, or GeoTIFF")
    # Detect the short export only after comparing its actual values against the full resource.
    rain = [r for r in records if r["kind"] == "rainfall"]

    def values(r):
        with (ROOT / "staged" / r["id"] / r["file"]).open(encoding="utf-8-sig") as f:
            return {
                (v["date"], v["rfh"], v["version"])
                for v in csv.DictReader(f)
                if v.get("PCODE", "PH04010") == "PH04010"
            }

    sets = {r["id"]: values(r) for r in rain} if len(rain) > 1 else {}
    for r in rain:
        for other in rain:
            if r != other and sets[r["id"]] < sets[other["id"]]:
                r["note"] += " · repeated subset of " + other["name"]
                save(ROOT / "staged" / r["id"] / "info.json", r)
    return records


def commit(key):
    src = folder("staged", key)
    info = read(src / "info.json")
    from filelock import FileLock

    dest = ROOT / "datasets" / key
    dest.parent.mkdir(parents=True, exist_ok=True)
    with FileLock(str(dest.parent / "import.lock")):
        for saved in dest.parent.glob("*/info.json"):
            previous = read(saved)
            if (
                info["name"],
                info["source"],
                info["sha256"],
                info.get("hashes"),
                info.get("provenance"),
            ) == (
                previous["name"],
                previous["source"],
                previous["sha256"],
                previous.get("hashes"),
                previous.get("provenance"),
            ):
                shutil.rmtree(src)
                return previous
        src.rename(dest)
    return info


def data(key):
    root = folder("datasets", key)
    info = read(root / "info.json")
    return root / info["file"], info


def normalize(key, cfg):
    """Convert explicit field mappings and join interval rain at exact timestamps."""
    path, info = data(key)
    if path.suffix != ".csv":
        raise ValueError("Column mapping requires a table")
    mapping = cfg["mapping"]
    zone = ZoneInfo(cfg.get("timezone", "Asia/Manila"))
    manila = ZoneInfo("Asia/Manila")

    def stamp(value):
        parsed = datetime.fromisoformat(value)
        return (
            (parsed if parsed.tzinfo else parsed.replace(tzinfo=zone))
            .astimezone(manila)
            .replace(tzinfo=None)
            .isoformat()
        )

    companion = {}
    sources = [key]
    if cfg.get("rain_dataset"):
        p, _ = data(cfg["rain_dataset"])
        sources.append(cfg["rain_dataset"])
        with p.open(encoding="utf-8-sig") as f:
            for r in csv.DictReader(f):
                t = stamp(r[cfg["rain_time_column"]])
                if t in companion:
                    raise ValueError(
                        "Rainfall join has multiple observations at one timestamp; select a single station series"
                    )
                companion[t] = r[cfg["rain_column"]]
    new = ROOT / "staged" / uuid4().hex
    new.mkdir(parents=True)
    try:
        out = new / "table.csv"
        with (
            path.open(encoding="utf-8-sig") as f,
            out.open("w", newline="", encoding="utf8") as g,
        ):
            writer = csv.DictWriter(g, fieldnames=CANON)
            writer.writeheader()
            for r in csv.DictReader(f):
                row = {c: r.get(mapping.get(c, ""), "") for c in CANON}
                row["timestamp"] = stamp(row["timestamp"])
                row["site_id"] = row["site_id"] or cfg["site"]
                row["qa_flag"] = row["qa_flag"] or cfg.get("qa_default", "VALID")
                if companion:
                    row["rain_mm"] = companion.get(row["timestamp"], "")
                for col, factor in cfg.get("factors", {}).items():
                    if row.get(col):
                        row[col] = float(row[col]) * float(factor)
                writer.writerow(row)
        result = summarize_csv(out, info["name"])
        result.update(
            id=new.name,
            name=cfg["name"],
            source=info["source"],
            created=now(),
            file=out.name,
            sha256=digest(out),
            provenance=cfg.get("provenance", "observed"),
            parents=sources,
            mapping=cfg,
        )
        save(new / "info.json", result)
        return result
    except Exception:
        shutil.rmtree(new)
        raise


def _parse_manila_stamp(raw: str, tz_name: str = "Asia/Manila") -> datetime:
    zone = ZoneInfo(tz_name)
    manila = ZoneInfo("Asia/Manila")
    parsed = datetime.fromisoformat(raw.strip())
    local = (parsed if parsed.tzinfo else parsed.replace(tzinfo=zone)).astimezone(manila)
    return local.replace(tzinfo=None, second=0, microsecond=0)


def _read_param_series(src_cfg: dict, tz_name: str = "Asia/Manila") -> tuple[list[tuple[datetime, float]], dict, dict]:
    ds_id = src_cfg["dataset_id"]
    col = src_cfg["column"]
    time_col = src_cfg.get("time_column") or ""
    site_filter = (src_cfg.get("site") or "").strip()
    path, info = data(ds_id)
    if path.suffix != ".csv":
        raise ValueError(f"Dataset {info['name']} is not a CSV table")

    pts: dict[datetime, float] = {}
    extras: dict[datetime, tuple[str, str]] = {}
    with path.open(encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        fields = reader.fieldnames or []
        t_key = time_col or ("timestamp" if "timestamp" in fields else "date")
        if t_key not in fields:
            raise ValueError(f"No timestamp column found in {info['name']}")
        if col not in fields:
            raise ValueError(f"Column '{col}' not found in {info['name']}")
        for r in reader:
            if site_filter and "site_id" in fields and (r.get("site_id") or "").strip() != site_filter:
                continue
            if "qa_flag" in fields and (r.get("qa_flag") or "VALID") not in ("VALID", "INTERPOLATED"):
                continue
            raw_val = (r.get(col) or "").strip()
            raw_t = (r.get(t_key) or "").strip()
            if not raw_val or not raw_t:
                continue
            try:
                val = float(raw_val)
                if not math.isfinite(val):
                    continue
                t = _parse_manila_stamp(raw_t, tz_name)
            except ValueError:
                continue
            pts[t] = val
            if "lat" in fields and "lon" in fields and r.get("lat") and r.get("lon"):
                extras[t] = (r["lat"], r["lon"])
    ordered = sorted(pts.items())
    if not ordered:
        raise ValueError(f"No valid observations for '{col}' in {info['name']}")
    return ordered, info, extras


def merge_datasets(cfg: dict) -> dict:
    """Merge selected dataset columns for stage_cm, rain_mm, pressure_hpa, rh_pct, temp_c onto one timeline."""
    name = (cfg.get("name") or "").strip() or "Merged 5-Parameter Dataset"
    site = (cfg.get("site") or "C2").strip() or "C2"
    tz_name = cfg.get("timezone") or "Asia/Manila"
    sources = cfg.get("sources") or {}
    params = ("stage_cm", "rain_mm", "pressure_hpa", "rh_pct", "temp_c")
    loaded = {}
    infos = {}
    spine_extras = {}

    for p in params:
        sc = sources.get(p)
        if sc and sc.get("dataset_id") and sc.get("column"):
            pts, info, extras = _read_param_series(sc, tz_name)
            loaded[p] = pts
            infos[p] = info
            if p == "stage_cm" or not spine_extras:
                spine_extras = extras

    if "stage_cm" not in loaded:
        raise ValueError("Merging requires selecting a source for Flood / Water Level (stage_cm)")

    spine_pts = loaded["stage_cm"]
    deltas = [
        int((spine_pts[i + 1][0] - spine_pts[i][0]).total_seconds())
        for i in range(min(50, len(spine_pts) - 1))
        if spine_pts[i + 1][0] > spine_pts[i][0]
    ]
    cadence_sec = Counter(deltas).most_common(1)[0][0] if deltas else 3600
    target_min = int(cfg.get("interval_minutes") or (10 if cadence_sec <= 900 else 60))
    step_td = timedelta(minutes=target_min)
    tolerance = timedelta(minutes=max(target_min, 60))

    # Build lookup structures for companion parameters
    lookups = {}
    for p, pts in loaded.items():
        ts_list = [t for t, _ in pts]
        val_list = [v for _, v in pts]
        lookups[p] = (ts_list, val_list)

    def lookup(param: str, t: datetime) -> str:
        if param not in lookups:
            return ""
        ts_list, val_list = lookups[param]
        idx = bisect_left(ts_list, t)
        best_idx = None
        best_diff = None
        for cand in (idx - 1, idx):
            if 0 <= cand < len(ts_list):
                diff = abs(ts_list[cand] - t)
                if best_diff is None or diff < best_diff:
                    best_diff = diff
                    best_idx = cand
        if best_idx is not None and best_diff is not None and best_diff <= tolerance:
            return f"{val_list[best_idx]:.4g}" if param == "rain_mm" else f"{val_list[best_idx]:.2f}"
        return ""

    # Provenance propagation
    prov_set = {info.get("provenance", "observed") for info in infos.values()}
    provenance = (
        "era5_glofas_flood_proxy"
        if "era5_glofas_flood_proxy" in prov_set
        else ("era5_stage_proxy" if "era5_stage_proxy" in prov_set else ("synthetic" if "synthetic" in prov_set else "observed"))
    )

    new_dir = ROOT / "staged" / uuid4().hex
    new_dir.mkdir(parents=True, exist_ok=True)
    try:
        safe_slug = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in name.lower()).strip("_") or "merged_dataset"
        csv_path = new_dir / f"{safe_slug}.csv"
        seen = set()
        written = 0
        with csv_path.open("w", newline="", encoding="utf8") as g:
            writer = csv.DictWriter(g, fieldnames=CANON)
            writer.writeheader()
            for t, stage_val in spine_pts:
                # Snap to aligned grid
                minute_snap = (t.minute // target_min) * target_min if target_min < 60 else 0
                t_aligned = t.replace(minute=minute_snap, second=0, microsecond=0)
                if t_aligned in seen:
                    continue
                seen.add(t_aligned)
                lat, lon = spine_extras.get(t, ("14.064146", "121.0762477"))
                writer.writerow(
                    {
                        "timestamp": t_aligned.strftime("%Y-%m-%dT%H:%M:%S"),
                        "site_id": site,
                        "qa_flag": "VALID",
                        "stage_cm": f"{stage_val:.2f}",
                        "rain_mm": lookup("rain_mm", t) or "0.0",
                        "temp_c": lookup("temp_c", t),
                        "rh_pct": lookup("rh_pct", t),
                        "pressure_hpa": lookup("pressure_hpa", t),
                        "lat": lat,
                        "lon": lon,
                    }
                )
                written += 1
        if written < 20:
            raise ValueError("Merged dataset produced too few aligned rows (need at least 20)")
        records = inspect_files(new_dir, source="Merged parameters", provenance=provenance)
        rec = records[0]
        rec["name"] = name
        rec["note"] = (
            f"Merged 5-parameter dataset ({written:,} rows at {target_min}-min cadence for {site}) · "
            f"parameters aligned: {', '.join(p for p in params if p in loaded)}."
        )
        save(ROOT / "staged" / rec["id"] / "info.json", rec)
        shutil.rmtree(new_dir, ignore_errors=True)
        committed = commit(rec["id"])
        committed["note"] = rec["note"]
        committed["name"] = name
        save(ROOT / "datasets" / committed["id"] / "info.json", committed)
        return committed
    except Exception:
        shutil.rmtree(new_dir, ignore_errors=True)
        raise


def dataset_timeline(key: str, site: str = "", limit: int = 480) -> dict:
    """Return chronological observations and statistics for 3D flood map timeline animation."""
    path, info = data(key)
    if path.suffix != ".csv":
        raise ValueError("3D timeline requires a CSV dataset")
    target_site = (site or (info.get("sites") or [""])[0] or "").strip()
    frames = []
    with path.open(encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        fields = reader.fieldnames or []
        t_col = "timestamp" if "timestamp" in fields else ("date" if "date" in fields else "")
        if not t_col:
            raise ValueError("Dataset lacks a timestamp or date column")
        for r in reader:
            if target_site and "site_id" in fields and (r.get("site_id") or "").strip() != target_site:
                continue
            if "qa_flag" in fields and (r.get("qa_flag") or "VALID") not in ("VALID", "INTERPOLATED"):
                continue

            def _num(col: str, fallback: float | None = None) -> float | None:
                raw = (r.get(col) or "").strip()
                if not raw:
                    return fallback
                try:
                    v = float(raw)
                    return v if math.isfinite(v) else fallback
                except ValueError:
                    return fallback

            stage_val = _num("stage_cm") if "stage_cm" in fields else _num("rfh")
            rain_val = _num("rain_mm") if "rain_mm" in fields else _num("rfh", 0.0)
            if stage_val is None and rain_val is None:
                continue
            frames.append(
                {
                    "timestamp": r[t_col],
                    "stage_cm": round(stage_val if stage_val is not None else 0.0, 2),
                    "rain_mm": round(rain_val if rain_val is not None else 0.0, 3),
                    "temp_c": _num("temp_c"),
                    "rh_pct": _num("rh_pct"),
                    "pressure_hpa": _num("pressure_hpa"),
                }
            )

    if not frames:
        raise ValueError("No valid chronological rows found for this dataset/site")

    frames.sort(key=lambda x: x["timestamp"])
    stages = [fr["stage_cm"] for fr in frames]
    rains = [fr["rain_mm"] for fr in frames]
    total_rows = len(frames)
    if len(frames) > limit:
        indices = sorted(set(np.linspace(0, len(frames) - 1, limit, dtype=int).tolist() + [int(np.argmax(stages))]))
        frames = [frames[i] for i in indices]

    return {
        "id": info["id"],
        "name": info["name"],
        "site": target_site or "C2",
        "provenance": info.get("provenance", "observed"),
        "interval_minutes": info.get("interval_minutes") or 60,
        "stats": {
            "total_rows": total_rows,
            "min_stage": round(float(min(stages)), 2),
            "max_stage": round(float(max(stages)), 2),
            "p90_stage": round(float(np.percentile(stages, 90)), 2),
            "max_rain": round(float(max(rains)), 2),
        },
        "frames": frames,
    }


def delete_dataset(key: str) -> dict:
    """Remove a committed dataset directory unless referenced by an active training job."""
    from .storage import catalog

    target = folder("datasets", key)
    for run in catalog("runs", "state.json"):
        if run.get("status") in ("running", "queued", "pausing"):
            cfg_path = ROOT / "runs" / run["id"] / "config.json"
            if cfg_path.exists():
                cfg = read(cfg_path)
                if key in (cfg.get("dataset"), cfg.get("warm_dataset")):
                    raise RuntimeError("Dataset is currently in use by an active training run")
    shutil.rmtree(target)
    return {"deleted": key}


def prepared_preview(key: str, limit: int = 100) -> dict:
    """Return up to `limit` rows of the prepared table (canonical columns + causal engineered features)."""
    path, info = data(key)
    if path.suffix != ".csv":
        return {
            "id": info["id"],
            "name": info["name"],
            "kind": info.get("kind", "map"),
            "stations": info.get("sites", []),
            "total_rows": info.get("rows", 0),
            "columns": info.get("columns", []),
            "rows": info.get("preview", [])[:limit],
        }

    with path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        raw_cols = reader.fieldnames or []
        raw_rows = []
        for row in reader:
            raw_rows.append(row)
            if len(raw_rows) >= max(limit * 4, 240):
                break

    if info.get("kind") != "stage" or not {"timestamp", "site_id", "stage_cm", "rain_mm"}.issubset(raw_cols):
        return {
            "id": info["id"],
            "name": info["name"],
            "kind": info.get("kind", "table"),
            "stations": info.get("sites", []),
            "total_rows": info.get("rows", len(raw_rows)),
            "columns": raw_cols,
            "rows": [{k: str(r.get(k) or "") for k in raw_cols} for r in raw_rows[:limit]],
        }

    # Add quick causal rollups (rain_6h_mm, rise_cm_per_hour) per station for prepared-table inspection
    step_hours = max(1 / 6, (info.get("interval_minutes") or 60) / 60.0)
    win_6h = max(1, int(round(6.0 / step_hours)))
    by_site_hist: dict[str, list[tuple[float, float]]] = {}
    out_cols = [c for c in CANON if c in raw_cols] + ["rain_6h_mm", "rise_cm_per_hour"]
    out_rows = []
    for r in raw_rows:
        sid = (r.get("site_id") or "").strip() or "UNKNOWN"
        try:
            st_v = float(r.get("stage_cm") or "nan")
        except ValueError:
            st_v = float("nan")
        try:
            rn_v = float(r.get("rain_mm") or "0")
        except ValueError:
            rn_v = 0.0
        hist = by_site_hist.setdefault(sid, [])
        hist.append((st_v, rn_v))
        rain_6h = sum(x[1] for x in hist[-win_6h:] if math.isfinite(x[1])) if len(hist) >= win_6h else None
        rise_hr = (
            (hist[-1][0] - hist[-2][0]) / step_hours
            if len(hist) >= 2 and math.isfinite(hist[-1][0]) and math.isfinite(hist[-2][0])
            else None
        )
        row_dict = {c: str(r.get(c) or "") for c in CANON if c in raw_cols}
        row_dict["rain_6h_mm"] = f"{rain_6h:.2f}" if rain_6h is not None else "—"
        row_dict["rise_cm_per_hour"] = f"{rise_hr:+.2f}" if rise_hr is not None else "—"
        out_rows.append(row_dict)
        if len(out_rows) >= limit:
            break

    return {
        "id": info["id"],
        "name": info["name"],
        "kind": info.get("kind", "stage"),
        "stations": info.get("sites", []),
        "total_rows": info.get("rows", len(out_rows)),
        "columns": out_cols,
        "rows": out_rows,
    }
