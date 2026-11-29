"""Barangay Wawa 3D DEM topography & satellite imagery provider for Three.js WebGL."""

from __future__ import annotations

import io
import json
import math
import os
from pathlib import Path
from urllib.parse import urlencode

from PIL import Image, ImageDraw

from . import storage
from .sources import fetch

WAWA_CENTER_LAT = 14.064146
WAWA_CENTER_LON = 121.0762477
TERRAIN_VERSION = "wawa_hq_z17"

TILE_ZOOM = 17
CENTER_TX = 109618
CENTER_TY = 60363
GRID_RADIUS = 2  # 5x5 mosaic -> 1280x1280 px centered on Barangay Hall of Wawa (HQ) & Taal shoreline

OPTIMAL_WAWA_NODES = {
    "HQ": {
        "lat": 14.064146,
        "lon": 121.0762477,
        "role": "hq",
        "parent": None,
        "label": "HQ · Barangay Hall of Wawa",
        "rationale": "Elevated central command hub (+6.0–7.6 m above shoreline); <230 m direct LOS to C1, C2, and C4.",
    },
    "C1": {
        "lat": 14.064824,
        "lon": 121.0746520,
        "role": "lakeshore",
        "parent": "HQ",
        "label": "C1 · Wawa Baywalk Mouth",
        "rationale": "Taal Lake storm-surge and seiche entry point along Baywalk seawall (188 m direct hop to HQ).",
    },
    "C2": {
        "lat": 14.065254,
        "lon": 121.0755380,
        "role": "mid_channel",
        "parent": "HQ",
        "label": "C2 · River Park Mid-Channel",
        "rationale": "Lowest mid-channel river confluence + ESP-NOW relay bridge for C3 (145 m direct hop to HQ).",
    },
    "C3": {
        "lat": 14.066543,
        "lon": 121.0768670,
        "role": "upper_tributary",
        "parent": "C2",
        "label": "C3 · Bente Bente Tributary",
        "rationale": "Upstream tributary sentinel (+2.8 m hydraulic drop into C2) giving earliest runoff lead time (203 m relay via C2).",
    },
    "C4": {
        "lat": 14.063535,
        "lon": 121.0742090,
        "role": "south_lowland",
        "parent": "HQ",
        "label": "C4 · Ka Polly's Lowland",
        "rationale": "Lowest populated lakeshore pocket (+1.6 m above Taal Lake) catching earliest south ponding (230 m hop to HQ).",
    },
}

WAWA_NODES = OPTIMAL_WAWA_NODES

WAWA_LINKS = [
    ["HQ", "C1"],
    ["HQ", "C2"],
    ["C2", "C3"],
    ["HQ", "C4"],
]


def _haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    h = math.sin(dp / 2.0) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2.0) ** 2
    return 2.0 * r * math.asin(math.sqrt(max(0.0, min(1.0, h))))


def _sample_dem_elev_m(elevations: list[list[float]], bounds: dict[str, float], lat: float, lon: float) -> float:
    g = len(elevations)
    if not g:
        return 10.0
    u = max(0.0, min(1.0, (lon - bounds["west"]) / max(1e-6, bounds["east"] - bounds["west"])))
    v = max(0.0, min(1.0, (bounds["north"] - lat) / max(1e-6, bounds["north"] - bounds["south"])))
    gx = u * (g - 1)
    gz = v * (g - 1)
    c0, r0 = int(gx), int(gz)
    c1, r1 = min(g - 1, c0 + 1), min(g - 1, r0 + 1)
    tx, tz = gx - c0, gz - r0
    val = (
        (elevations[r0][c0] * (1.0 - tx) + elevations[r0][c1] * tx) * (1.0 - tz)
        + (elevations[r1][c0] * (1.0 - tx) + elevations[r1][c1] * tx) * tz
    )
    return round(float(val), 1)


def _enrich_nodes(nodes: dict, elevations: list[list[float]], bounds: dict[str, float]) -> dict:
    out: dict[str, dict] = {}
    for nid, info in nodes.items():
        lat = float(info["lat"])
        lon = float(info["lon"])
        parent_id = info.get("parent")
        hop_m = 0.0
        if parent_id and parent_id in nodes:
            p = nodes[parent_id]
            hop_m = round(_haversine_m(lat, lon, float(p["lat"]), float(p["lon"])), 1)
        out[nid] = {
            **info,
            "lat": round(lat, 7),
            "lon": round(lon, 7),
            "elev_m": _sample_dem_elev_m(elevations, bounds, lat, lon),
            "hop_distance_m": hop_m,
        }
    return out


def _custom_nodes_path() -> Path:
    return _terrain_dir() / "custom_nodes.json"


def get_active_nodes(elevations: list[list[float]], bounds: dict[str, float]) -> tuple[dict, bool]:
    path = _custom_nodes_path()
    is_custom = False
    merged = {k: dict(v) for k, v in OPTIMAL_WAWA_NODES.items()}
    if path.exists():
        saved = storage.read(path)
        if isinstance(saved, dict):
            for nid, base in merged.items():
                if nid in saved and isinstance(saved[nid], dict):
                    lat = float(saved[nid].get("lat", base["lat"]))
                    lon = float(saved[nid].get("lon", base["lon"]))
                    merged[nid]["lat"] = lat
                    merged[nid]["lon"] = lon
                    if saved[nid].get("label"):
                        merged[nid]["label"] = str(saved[nid]["label"])[:80]
                    is_custom = True
    return _enrich_nodes(merged, elevations, bounds), is_custom


def save_custom_nodes(payload: dict) -> dict:
    raw_nodes = payload.get("nodes") if isinstance(payload, dict) and "nodes" in payload else payload
    if not isinstance(raw_nodes, dict):
        raise ValueError("Expected a nodes mapping keyed by HQ, C1–C4")
    b = WAWA_BOUNDS
    clean: dict[str, dict] = {}
    for nid, base in OPTIMAL_WAWA_NODES.items():
        item = raw_nodes.get(nid)
        if isinstance(item, dict):
            lat = float(item.get("lat", base["lat"]))
            lon = float(item.get("lon", base["lon"]))
            if not (math.isfinite(lat) and math.isfinite(lon)):
                raise ValueError(f"Non-finite coordinates for {nid}")
            if not (b["south"] <= lat <= b["north"] and b["west"] <= lon <= b["east"]):
                raise ValueError(f"Coordinates for {nid} fall outside the Barangay Wawa 3D map bounds")
            clean[nid] = {
                **base,
                "lat": round(lat, 7),
                "lon": round(lon, 7),
                "label": str(item.get("label") or base["label"])[:80],
            }
        else:
            clean[nid] = dict(base)
    storage.save(_custom_nodes_path(), clean)
    dem = get_wawa_dem(32)
    return {
        "nodes": dem["nodes"],
        "optimal_nodes": dem["optimal_nodes"],
        "links": dem["links"],
        "is_custom_nodes": True,
    }


def reset_optimal_nodes() -> dict:
    path = _custom_nodes_path()
    if path.exists():
        path.unlink()
    dem = get_wawa_dem(32)
    return {
        "nodes": dem["nodes"],
        "optimal_nodes": dem["optimal_nodes"],
        "links": dem["links"],
        "is_custom_nodes": False,
    }


def _tile_bounds(z: int, tx_min: int, tx_max: int, ty_min: int, ty_max: int) -> dict[str, float]:
    n = 2**z

    def to_lat(ty: float) -> float:
        return math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * ty / n))))

    def to_lon(tx: float) -> float:
        return (tx / n) * 360.0 - 180.0

    return {
        "west": to_lon(tx_min),
        "east": to_lon(tx_max + 1),
        "north": to_lat(ty_min),
        "south": to_lat(ty_max + 1),
    }


WAWA_BOUNDS = _tile_bounds(
    TILE_ZOOM,
    CENTER_TX - GRID_RADIUS,
    CENTER_TX + GRID_RADIUS,
    CENTER_TY - GRID_RADIUS,
    CENTER_TY + GRID_RADIUS,
)


def _terrain_dir() -> Path:
    d = storage.ROOT / "terrain"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _fetch_elevation_chunk(lats: list[float], lons: list[float]) -> list[float]:
    url = "https://api.open-meteo.com/v1/elevation?" + urlencode(
        {
            "latitude": ",".join(f"{v:.5f}" for v in lats),
            "longitude": ",".join(f"{v:.5f}" for v in lons),
        }
    )
    with fetch(url) as resp:
        data = json.load(resp)
    vals = data.get("elevation") or []
    if len(vals) != len(lats):
        raise ValueError("Elevation grid response length mismatch")
    return [float(v) for v in vals]


def _fallback_dem(grid_size: int) -> list[list[float]]:
    elevations = []
    for r in range(grid_size):
        row = []
        # Taal Lake lies on the west (col_frac < 0.35 ~3 m ASL) rising east across Wawa Road to ~38 m ASL
        row_frac = r / max(1, grid_size - 1)
        for c in range(grid_size):
            col_frac = c / max(1, grid_size - 1)
            shore_t = max(0.0, (col_frac - 0.32) / 0.68)
            elev = 3.0 + 35.0 * (shore_t ** 1.35) + 2.5 * (1.0 - row_frac) * shore_t
            elev += 1.2 * math.sin(col_frac * math.pi * 2.0) * math.cos(row_frac * math.pi)
            row.append(round(elev, 1))
        elevations.append(row)
    return elevations


def get_wawa_dem(grid_size: int = 32) -> dict:
    import time

    cache_path = _terrain_dir() / "wawa_hq_z17_dem.json"
    if cache_path.exists():
        cached = storage.read(cache_path)
        if (
            cached.get("version") == TERRAIN_VERSION
            and cached.get("grid_size") == grid_size
            and cached.get("elevations")
            and "Fallback" not in str(cached.get("source", ""))
        ):
            active_nodes, is_custom = get_active_nodes(cached["elevations"], cached["bounds"])
            return {
                **cached,
                "nodes": active_nodes,
                "optimal_nodes": _enrich_nodes(OPTIMAL_WAWA_NODES, cached["elevations"], cached["bounds"]),
                "links": WAWA_LINKS,
                "is_custom_nodes": is_custom,
            }

    bounds = WAWA_BOUNDS
    sample_n = min(grid_size, 16)
    lats, lons = [], []
    for r in range(sample_n):
        lat = bounds["north"] - (r / max(1, sample_n - 1)) * (bounds["north"] - bounds["south"])
        for c in range(sample_n):
            lon = bounds["west"] + (c / max(1, sample_n - 1)) * (bounds["east"] - bounds["west"])
            lats.append(lat)
            lons.append(lon)

    source = "Open-Meteo Copernicus GLO-30 (30 m DEM · Barangay Hall of Wawa)"
    try:
        flat: list[float] = []
        chunk = 96
        for i in range(0, len(lats), chunk):
            if i > 0:
                time.sleep(0.15)
            flat.extend(_fetch_elevation_chunk(lats[i : i + chunk], lons[i : i + chunk]))
        coarse = [
            [float(flat[r * sample_n + c]) for c in range(sample_n)]
            for r in range(sample_n)
        ]
        # Bilinearly upsample to target grid_size
        elevations = []
        for r in range(grid_size):
            v = (r / max(1, grid_size - 1)) * (sample_n - 1)
            r0 = int(v)
            r1 = min(sample_n - 1, r0 + 1)
            tr = v - r0
            row = []
            for c in range(grid_size):
                u = (c / max(1, grid_size - 1)) * (sample_n - 1)
                c0 = int(u)
                c1 = min(sample_n - 1, c0 + 1)
                tu = u - c0
                val = (
                    (coarse[r0][c0] * (1 - tu) + coarse[r0][c1] * tu) * (1 - tr)
                    + (coarse[r1][c0] * (1 - tu) + coarse[r1][c1] * tu) * tr
                )
                row.append(round(val, 1))
            elevations.append(row)
    except Exception:
        source = "Analytical Barangay Wawa Shoreline Fallback"
        elevations = _fallback_dem(grid_size)

    flat_vals = [v for row in elevations for v in row]
    active_nodes, is_custom = get_active_nodes(elevations, bounds)
    payload = {
        "version": TERRAIN_VERSION,
        "center": {"lat": WAWA_CENTER_LAT, "lon": WAWA_CENTER_LON, "label": "Barangay Hall of Wawa (HQ)"},
        "zoom": TILE_ZOOM,
        "grid_size": grid_size,
        "bounds": bounds,
        "min_elev": round(min(flat_vals), 1),
        "max_elev": round(max(flat_vals), 1),
        "elevations": elevations,
        "source": source,
        "nodes": active_nodes,
        "optimal_nodes": _enrich_nodes(OPTIMAL_WAWA_NODES, elevations, bounds),
        "links": WAWA_LINKS,
        "is_custom_nodes": is_custom,
    }
    if "Fallback" not in source:
        storage.save(cache_path, payload)
    return payload


def _fetch_tile_bytes(z: int, tx: int, ty: int) -> bytes:
    url = f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{ty}/{tx}"
    with fetch(url) as resp:
        return resp.read()


def _fallback_texture(out_path: Path) -> Path:
    size = 1280
    img = Image.new("RGB", (size, size), (24, 46, 42))
    draw = ImageDraw.Draw(img)
    for y in range(0, size, 40):
        draw.line([(0, y), (size, y)], fill=(36, 68, 62), width=1)
    for x in range(0, size, 40):
        draw.line([(x, 0), (x, size)], fill=(36, 68, 62), width=1)
    img.save(out_path, format="JPEG", quality=88)
    return out_path


def get_wawa_texture() -> Path:
    cache_path = _terrain_dir() / "wawa_hq_z17_satellite.jpg"
    if cache_path.exists() and cache_path.stat().st_size > 2000:
        return cache_path

    gmaps_key = os.environ.get("GOOGLE_MAPS_API_KEY", "").strip()
    if gmaps_key:
        try:
            url = "https://maps.googleapis.com/maps/api/staticmap?" + urlencode(
                {
                    "center": f"{WAWA_CENTER_LAT},{WAWA_CENTER_LON}",
                    "zoom": TILE_ZOOM,
                    "size": "640x640",
                    "scale": 2,
                    "maptype": "satellite",
                    "key": gmaps_key,
                }
            )
            with fetch(url) as resp:
                img = Image.open(io.BytesIO(resp.read())).convert("RGB").resize((1280, 1280))
                img.save(cache_path, format="JPEG", quality=90)
                return cache_path
        except Exception:
            pass

    try:
        span = 2 * GRID_RADIUS + 1
        mosaic = Image.new("RGB", (256 * span, 256 * span))
        for dy in range(-GRID_RADIUS, GRID_RADIUS + 1):
            for dx in range(-GRID_RADIUS, GRID_RADIUS + 1):
                raw = _fetch_tile_bytes(TILE_ZOOM, CENTER_TX + dx, CENTER_TY + dy)
                tile_img = Image.open(io.BytesIO(raw)).convert("RGB")
                px = (dx + GRID_RADIUS) * 256
                py = (dy + GRID_RADIUS) * 256
                mosaic.paste(tile_img, (px, py))
        mosaic.save(cache_path, format="JPEG", quality=90)
        return cache_path
    except Exception:
        return _fallback_texture(cache_path)
