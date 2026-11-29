import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { api, num, Tag } from "./common";
import { ResponsiveTable } from "./webStandards";

const WORLD_SIZE = 24;
const ELEV_SCALE = 4.6;

function projectLatLon(lat, lon, bounds) {
  const u = (lon - bounds.west) / Math.max(1e-6, bounds.east - bounds.west);
  const v = (bounds.north - lat) / Math.max(1e-6, bounds.north - bounds.south);
  return {
    x: (u - 0.5) * WORLD_SIZE,
    z: (v - 0.5) * WORLD_SIZE,
    u: Math.max(0, Math.min(1, u)),
    v: Math.max(0, Math.min(1, v)),
  };
}

function unprojectWorldXZ(x, z, bounds) {
  const u = Math.max(0, Math.min(1, x / WORLD_SIZE + 0.5));
  const v = Math.max(0, Math.min(1, z / WORLD_SIZE + 0.5));
  return {
    lat: bounds.north - v * (bounds.north - bounds.south),
    lon: bounds.west + u * (bounds.east - bounds.west),
  };
}

function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(Math.max(0, Math.min(1, h))));
}

function sampleElevationRaw(dem, u, v) {
  const g = dem.grid_size;
  const gx = Math.max(0, Math.min(1, u)) * (g - 1);
  const gz = Math.max(0, Math.min(1, v)) * (g - 1);
  const c0 = Math.floor(gx);
  const r0 = Math.floor(gz);
  const c1 = Math.min(g - 1, c0 + 1);
  const r1 = Math.min(g - 1, r0 + 1);
  const tx = gx - c0;
  const tz = gz - r0;
  const e00 = dem.elevations[r0][c0];
  const e10 = dem.elevations[r0][c1];
  const e01 = dem.elevations[r1][c0];
  const e11 = dem.elevations[r1][c1];
  return (e00 * (1 - tx) + e10 * tx) * (1 - tz) + (e01 * (1 - tx) + e11 * tx) * tz;
}

function sampleElevation(dem, u, v) {
  const e = sampleElevationRaw(dem, u, v);
  return ((e - dem.min_elev) / Math.max(1, dem.max_elev - dem.min_elev)) * ELEV_SCALE;
}

function buildNodesGroupContent(nodesGroup, dem, activeNodes, activeSite, selectedNodeId, manualMode) {
  const disposedMaterials = new Set();
  while (nodesGroup.children.length > 0) {
    const child = nodesGroup.children.pop();
    if (child.geometry) child.geometry.dispose();
    if (child.material && !disposedMaterials.has(child.material)) {
      disposedMaterials.add(child.material);
      child.material.dispose();
    }
  }
  const nodeMats = {};
  if (!dem || !activeNodes) return nodeMats;

  const nodePts = {};
  Object.entries(activeNodes).forEach(([nid, info]) => {
    const pt = projectLatLon(Number(info.lat), Number(info.lon), dem.bounds);
    const terrainY = sampleElevation(dem, pt.u, pt.v);
    nodePts[nid] = { pt, terrainY };
    const isHQ = nid === "HQ" || nid === "BASE_STATION";
    const isSelected = manualMode && nid === selectedNodeId;
    const isPrimary = activeSite === "ALL" || nid === activeSite;
    const color = isSelected ? 0xffffff : isHQ ? 0xf59e0b : isPrimary ? 0x5eead4 : 0x38bdf8;

    const mastGeo = new THREE.CylinderGeometry(isHQ ? 0.16 : 0.11, isHQ ? 0.22 : 0.11, isHQ ? 2.1 : 1.35, 12);
    const mastMat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: isSelected ? 0.85 : isHQ || isPrimary ? 0.55 : 0.28,
    });
    nodeMats[nid] = mastMat;
    const mast = new THREE.Mesh(mastGeo, mastMat);
    mast.position.set(pt.x, terrainY + (isHQ ? 1.05 : 0.67), pt.z);
    nodesGroup.add(mast);

    const capGeo = new THREE.SphereGeometry(isHQ ? 0.36 : 0.24, 16, 16);
    const cap = new THREE.Mesh(capGeo, mastMat);
    cap.position.set(pt.x, terrainY + (isHQ ? 2.18 : 1.4), pt.z);
    nodesGroup.add(cap);

    if (isHQ || nid === activeSite || isSelected) {
      const ringGeo = new THREE.RingGeometry(isSelected ? 0.52 : 0.45, isSelected ? 0.92 : 0.78, 28);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: isSelected ? 0x5eead4 : color,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: isSelected ? 0.95 : 0.82,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.set(pt.x, terrainY + 0.14, pt.z);
      nodesGroup.add(ring);
    }
  });

  const linkPairs = Array.isArray(dem.links) && dem.links.length
    ? dem.links
    : [
        ["HQ", "C1"],
        ["HQ", "C2"],
        ["C2", "C3"],
        ["HQ", "C4"],
      ];
  const linkMat = new THREE.LineBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.72,
  });
  linkPairs.forEach(([fromId, toId]) => {
    const a = nodePts[fromId];
    const b = nodePts[toId];
    if (!a || !b) return;
    const pts = [
      new THREE.Vector3(a.pt.x, a.terrainY + (fromId === "HQ" ? 1.9 : 1.3), a.pt.z),
      new THREE.Vector3(
        (a.pt.x + b.pt.x) * 0.5,
        Math.max(a.terrainY, b.terrainY) + 1.85,
        (a.pt.z + b.pt.z) * 0.5,
      ),
      new THREE.Vector3(b.pt.x, b.terrainY + 1.3, b.pt.z),
    ];
    const curve = new THREE.QuadraticBezierCurve3(pts[0], pts[1], pts[2]);
    const lineGeo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(18));
    nodesGroup.add(new THREE.Line(lineGeo, linkMat));
  });
  return nodeMats;
}

function lakeSurfaceCalibration(dem, stageCm, minStageCm) {
  const elevSpan = Math.max(12, dem.max_elev - dem.min_elev);
  const unitsPerMeter = ELEV_SCALE / elevSpan;
  // Default baseline rests at Taal Lake's true natural waterline (~0.35 m above lakebed DEM datum)
  const shoreLiftMeters = 0.35;
  const shoreBaseY = shoreLiftMeters * unitsPerMeter;
  const surgeMeters = Math.max(0, (Number(stageCm || 0) - Number(minStageCm || 0)) / 100);
  const waterY = shoreBaseY + surgeMeters * 1.15 * unitsPerMeter;
  return { waterY, surgeMeters, shoreBaseY };
}

const WATER_VERTEX_SHADER = `
  uniform sampler2D uTerrainTex;
  uniform float uTime;
  uniform float uWaterY;
  uniform float uWaveAmp;

  varying float vWaveHeight;
  varying vec3 vWorldPos;
  varying vec2 vTerrainUv;

  void main() {
    // Flip V to match canvas-top -> DataTexture row 0 orientation
    vec2 tUv = vec2(uv.x, 1.0 - uv.y);
    vTerrainUv = tUv;
    float terrainH = texture2D(uTerrainTex, tUv).r * ${ELEV_SCALE.toFixed(1)};

    float depth = max(0.0, uWaterY - terrainH);
    float shallowAtten = smoothstep(0.0, 0.22, depth);

    // Multi-directional swells rolling shoreward from west (Taal Lake) to east (Barangay Wawa)
    float w1 = sin(position.x * 1.15 - uTime * 1.85 + position.z * 0.35);
    float w2 = cos(position.z * 1.55 + position.x * 0.65 - uTime * 1.35);
    float w3 = sin((position.x - position.z) * 2.4 - uTime * 2.4);
    float ripple = (0.50 * w1 + 0.32 * w2 + 0.18 * w3) * uWaveAmp * mix(0.20, 1.0, shallowAtten);

    vec3 displaced = position;
    displaced.y = uWaterY + ripple;
    vWaveHeight = ripple;

    vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const WATER_FRAGMENT_SHADER = `
  uniform sampler2D uTerrainTex;
  uniform float uTime;
  uniform float uWaterY;
  uniform float uRiskMix;
  uniform vec3 uSunDir;

  varying float vWaveHeight;
  varying vec3 vWorldPos;
  varying vec2 vTerrainUv;

  void main() {
    // Sample smooth bilinear heightmap per-pixel -> zero triangle sawtooth edges along the shoreline
    float terrainH = texture2D(uTerrainTex, vTerrainUv).r * ${ELEV_SCALE.toFixed(1)};
    float depth = (uWaterY + vWaveHeight) - terrainH;
    if (depth <= 0.002) discard;

    // Analytical dual-wave normal perturbation for realistic moving water facets & glints
    vec2 p = vWorldPos.xz;
    float d1 = cos(p.x * 2.4 - uTime * 2.2 + p.y * 0.7);
    float d2 = sin(p.y * 3.0 + p.x * 0.9 - uTime * 1.7);
    float d3 = cos((p.x + p.y) * 4.4 - uTime * 3.0);
    vec3 N = normalize(vec3(
      -(d1 * 0.12 + d3 * 0.05),
      1.0,
      -(d2 * 0.12 - d3 * 0.05)
    ));

    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);
    vec3 H = normalize(L + V);

    float ndotl = max(dot(N, L), 0.0);
    float spec = pow(max(dot(N, H), 0.0), 80.0) * 0.95;
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.8);

    // Realistic aquatic Taal Lake palette (deep sapphire-teal -> turquoise shallows -> choppy storm blue-teal)
    vec3 calmShallow  = vec3(0.10, 0.64, 0.74);
    vec3 calmDeep     = vec3(0.02, 0.21, 0.38);
    vec3 surgeShallow = vec3(0.08, 0.52, 0.58);
    vec3 surgeDeep    = vec3(0.03, 0.17, 0.28);

    vec3 shallowCol = mix(calmShallow, surgeShallow, uRiskMix);
    vec3 deepCol    = mix(calmDeep, surgeDeep, uRiskMix);

    float depthFactor = clamp(depth * 1.65, 0.0, 1.0);
    vec3 waterCol = mix(shallowCol, deepCol, depthFactor);

    vec3 skyCol = mix(vec3(0.46, 0.74, 0.92), vec3(0.54, 0.68, 0.78), uRiskMix * 0.6);
    float crest = smoothstep(0.015, 0.065, vWaveHeight) * (0.25 + 0.55 * uRiskMix);
    waterCol = waterCol * (0.64 + 0.42 * ndotl) + skyCol * fresnel * 0.50 + vec3(0.96, 0.99, 1.0) * (spec + crest * 0.35);

    // Smooth sub-pixel animated shoreline foam ribbon
    float foamWave = 0.5 + 0.5 * sin(p.x * 4.8 + p.y * 4.0 - uTime * 2.5);
    float shoreEdge = 1.0 - smoothstep(0.0, 0.065 + 0.025 * foamWave, depth);
    float innerRipple = smoothstep(0.012, 0.032, depth) * (1.0 - smoothstep(0.04, 0.10, depth));
    float foam = clamp(shoreEdge * (0.62 + 0.35 * foamWave) + innerRipple * foamWave * 0.42, 0.0, 1.0);
    waterCol = mix(waterCol, vec3(0.90, 0.97, 1.0), foam * 0.74);

    float alpha = smoothstep(0.0, 0.022, depth) * mix(0.64, 0.90, clamp(depthFactor + foam * 0.25, 0.0, 1.0));
    gl_FragColor = vec4(waterCol, alpha);
  }
`;

export function WawaMap3D({
  frames = [],
  floodThresholdCm = 120,
  showNodes = false,
  allowManualPlot = false,
  activeSite = "C2",
  title = "Barangay Wawa 3D Flood Terrain",
  subtitle = "",
}) {
  const mountRef = useRef(null);
  const [dem, setDem] = useState(null);
  const [demErr, setDemErr] = useState("");
  const [webglErr, setWebglErr] = useState("");
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(4);
  const [resetTick, setResetTick] = useState(0);
  const [nodesVisible, setNodesVisible] = useState(Boolean(showNodes));
  const [nodes, setNodes] = useState(null);
  const [isCustomNodes, setIsCustomNodes] = useState(false);
  const [manualMode, setManualMode] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState("C1");
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveMsg, setSaveMsg] = useState("");
  const [saveErr, setSaveErr] = useState("");

  useEffect(() => {
    setNodesVisible(Boolean(showNodes));
  }, [showNodes]);

  useEffect(() => {
    if (dem?.nodes) {
      setNodes(dem.nodes);
      setIsCustomNodes(Boolean(dem.is_custom_nodes));
    }
  }, [dem]);

  const manualStateRef = useRef({ manualMode: false, selectedNodeId: "C1", dem: null });
  manualStateRef.current = { manualMode, selectedNodeId, dem };

  const plotNodeAtLatLon = (nodeId, latVal, lonVal) => {
    if (!dem?.bounds) return;
    const lat = Math.max(dem.bounds.south, Math.min(dem.bounds.north, Number(latVal)));
    const lon = Math.max(dem.bounds.west, Math.min(dem.bounds.east, Number(lonVal)));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    setNodes((prev) => {
      if (!prev || !prev[nodeId]) return prev;
      const updated = {
        ...prev,
        [nodeId]: {
          ...prev[nodeId],
          lat: Number(lat.toFixed(7)),
          lon: Number(lon.toFixed(7)),
        },
      };
      // Recompute elev_m and hop_distance_m across all nodes for instant UI feedback
      const next = {};
      Object.entries(updated).forEach(([nid, info]) => {
        const pt = projectLatLon(Number(info.lat), Number(info.lon), dem.bounds);
        const elev_m = Number(sampleElevationRaw(dem, pt.u, pt.v).toFixed(1));
        const pId = info.parent;
        const hop_distance_m =
          pId && updated[pId]
            ? Number(haversineM(Number(info.lat), Number(info.lon), Number(updated[pId].lat), Number(updated[pId].lon)).toFixed(1))
            : 0;
        next[nid] = { ...info, elev_m, hop_distance_m };
      });
      return next;
    });
    setSaveMsg("");
    setSaveErr("");
  };

  const sceneRefs = useRef({
    waterMesh: null,
    waterMat: null,
    rainPoints: null,
    rainMat: null,
    camera: null,
    controls: null,
    nodesGroup: null,
    nodeMats: {},
  });

  useEffect(() => {
    let ok = true;
    api("terrain/wawa?grid_size=32")
      .then((d) => ok && setDem(d))
      .catch((e) => ok && setDemErr(e.message));
    return () => {
      ok = false;
    };
  }, []);

  useEffect(() => {
    setIndex(0);
    setPlaying(frames.length > 1);
  }, [frames]);

  // Timeline playback timer
  useEffect(() => {
    if (!playing || frames.length <= 1) return undefined;
    const ms = Math.max(60, Math.round(480 / speed));
    const timer = setInterval(() => {
      setIndex((i) => (i + 1 >= frames.length ? 0 : i + 1));
    }, ms);
    return () => clearInterval(timer);
  }, [playing, speed, frames.length]);

  const frame = frames[index] || frames[0] || null;
  const stageStats = useMemo(() => {
    if (!frames.length) return { min: 20, max: 180 };
    const vals = frames.map((f) => Number(f.stage_cm) || 0);
    return {
      min: Math.min(...vals),
      max: Math.max(...vals, floodThresholdCm || 120),
    };
  }, [frames, floodThresholdCm]);

  // Initialize Three.js WebGL scene once DEM loads
  useEffect(() => {
    const container = mountRef.current;
    if (!container || !dem) return undefined;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    } catch {
      try {
        renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, powerPreference: "default" });
      } catch {
        setWebglErr("WebGL 3D context could not initialize in this browser.");
        return undefined;
      }
    }
    setWebglErr("");

    const onContextLost = (e) => {
      e.preventDefault();
      setWebglErr("WebGL context paused by OS graphics driver. Waiting to restore…");
    };
    const onContextRestored = () => {
      setWebglErr("");
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored);

    const width = container.clientWidth || 680;
    const height = container.clientHeight || 400;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#0b1417");
    scene.fog = new THREE.FogExp2("#0b1417", 0.015);

    const camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 200);
    camera.position.set(-10, 14, 18.5);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.maxPolarAngle = Math.PI * 0.46;
    controls.minDistance = 7;
    controls.maxDistance = 42;
    controls.target.set(0.4, 0.8, 0);
    controls.update();

    // Lighting
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.95);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfffbeb, 1.25);
    sun.position.set(14, 24, 10);
    scene.add(sun);

    // Terrain Geometry from Copernicus DEM + Draped Satellite Mosaic
    const g = dem.grid_size;
    const geo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, g - 1, g - 1);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let r = 0; r < g; r++) {
      for (let c = 0; c < g; c++) {
        const idx = r * g + c;
        const elev = dem.elevations[r][c];
        const y = ((elev - dem.min_elev) / Math.max(1, dem.max_elev - dem.min_elev)) * ELEV_SCALE;
        pos.setY(idx, y);
      }
    }
    geo.computeVertexNormals();

    const texLoader = new THREE.TextureLoader();
    const satTex = texLoader.load("/api/terrain/wawa/texture");
    satTex.colorSpace = THREE.SRGBColorSpace;
    const terrainMat = new THREE.MeshStandardMaterial({
      map: satTex,
      roughness: 0.88,
      metalness: 0.04,
    });
    const terrainMesh = new THREE.Mesh(geo, terrainMat);
    scene.add(terrainMesh);

    // Smooth 128x128 bilinear DataTexture heightmap so water shoreline renders pixel-smooth
    const texSize = 128;
    const hData = new Uint8Array(texSize * texSize * 4);
    for (let y = 0; y < texSize; y++) {
      const v = y / (texSize - 1);
      for (let x = 0; x < texSize; x++) {
        const u = x / (texSize - 1);
        const hNorm = Math.max(0, Math.min(255, Math.round((sampleElevation(dem, u, v) / ELEV_SCALE) * 255)));
        const idx = (y * texSize + x) * 4;
        hData[idx] = hNorm;
        hData[idx + 1] = hNorm;
        hData[idx + 2] = hNorm;
        hData[idx + 3] = 255;
      }
    }
    const terrainTex = new THREE.DataTexture(hData, texSize, texSize, THREE.RGBAFormat);
    terrainTex.minFilter = THREE.LinearFilter;
    terrainTex.magFilter = THREE.LinearFilter;
    terrainTex.wrapS = THREE.ClampToEdgeWrapping;
    terrainTex.wrapT = THREE.ClampToEdgeWrapping;
    terrainTex.needsUpdate = true;

    const waterSegs = 96;
    const waterGeo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, waterSegs, waterSegs);
    waterGeo.rotateX(-Math.PI / 2);

    const initCal = lakeSurfaceCalibration(dem, stageStats.min, stageStats.min);
    const waterMat = new THREE.ShaderMaterial({
      vertexShader: WATER_VERTEX_SHADER,
      fragmentShader: WATER_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTerrainTex: { value: terrainTex },
        uTime: { value: 0 },
        uWaterY: { value: initCal.waterY },
        uWaveAmp: { value: 0.045 },
        uRiskMix: { value: 0.0 },
        uSunDir: { value: new THREE.Vector3(14, 24, 10).normalize() },
      },
    });
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    scene.add(waterMesh);

    // Rainfall Particle System
    const rainCount = 900;
    const rainPos = new Float32Array(rainCount * 3);
    for (let i = 0; i < rainCount; i++) {
      rainPos[i * 3] = (Math.random() - 0.5) * WORLD_SIZE;
      rainPos[i * 3 + 1] = Math.random() * 11 + 1.0;
      rainPos[i * 3 + 2] = (Math.random() - 0.5) * WORLD_SIZE;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPos, 3));
    const rainMat = new THREE.PointsMaterial({
      color: 0x7dd3fc,
      size: 0.14,
      transparent: true,
      opacity: 0.0,
    });
    const rainPoints = new THREE.Points(rainGeo, rainMat);
    scene.add(rainPoints);

    // Sensor Nodes Group — populated & updated dynamically from live nodes state
    const nodesGroup = new THREE.Group();
    nodesGroup.visible = Boolean(nodesVisible);
    const nodeMats = buildNodesGroupContent(
      nodesGroup,
      dem,
      nodes || dem.nodes,
      activeSite,
      selectedNodeId,
      manualMode,
    );
    scene.add(nodesGroup);

    // Click-to-Plot Raycaster on terrainMesh when manualMode is active (distinguishes click vs orbit drag)
    const raycaster = new THREE.Raycaster();
    let pointerDownXY = null;
    const onCanvasPointerDown = (e) => {
      if (e.button === 0) pointerDownXY = { x: e.clientX, y: e.clientY };
      else pointerDownXY = null;
    };
    const onCanvasPointerUp = (e) => {
      if (!pointerDownXY || e.button !== 0) return;
      const moved = Math.hypot(e.clientX - pointerDownXY.x, e.clientY - pointerDownXY.y);
      pointerDownXY = null;
      const curState = manualStateRef.current;
      if (!curState.manualMode || !curState.dem || moved > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const hits = raycaster.intersectObject(terrainMesh, false);
      if (hits.length > 0) {
        const pt = hits[0].point;
        const coords = unprojectWorldXZ(pt.x, pt.z, curState.dem.bounds);
        plotNodeAtLatLon(curState.selectedNodeId, coords.lat, coords.lon);
      }
    };
    renderer.domElement.addEventListener("pointerdown", onCanvasPointerDown);
    renderer.domElement.addEventListener("pointerup", onCanvasPointerUp);

    sceneRefs.current = { waterMesh, waterMat, rainPoints, rainMat, camera, controls, nodesGroup, nodeMats };

    let raf = 0;
    const prefersReducedMotion = Boolean(
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches,
    );
    const clock = new THREE.Clock();
    const animate = () => {
      raf = requestAnimationFrame(animate);
      const dt = clock.getDelta();
      if (!prefersReducedMotion && waterMat.uniforms?.uTime) {
        waterMat.uniforms.uTime.value += dt;
      }
      // Animate raindrops if visible
      if (rainMat.opacity > 0.02) {
        const arr = rainGeo.attributes.position.array;
        const fall = 0.12 + rainMat.opacity * 0.28;
        for (let i = 0; i < rainCount; i++) {
          arr[i * 3 + 1] -= fall;
          if (arr[i * 3 + 1] < 0.2) arr[i * 3 + 1] = 11.5;
        }
        rainGeo.attributes.position.needsUpdate = true;
      }
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth || 680;
      const h = container.clientHeight || 400;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
      renderer.domElement.removeEventListener("pointerdown", onCanvasPointerDown);
      renderer.domElement.removeEventListener("pointerup", onCanvasPointerUp);
      controls.dispose();
      geo.dispose();
      terrainMat.dispose();
      satTex.dispose();
      terrainTex.dispose();
      waterGeo.dispose();
      waterMat.dispose();
      rainGeo.dispose();
      rainMat.dispose();
      renderer.dispose();
      if (container) container.innerHTML = "";
    };
  }, [dem]);

  // Rebuild 3D beacons & HQ links cleanly at 60 fps when nodes or selection changes
  useEffect(() => {
    const { nodesGroup } = sceneRefs.current;
    if (!nodesGroup || !dem) return;
    sceneRefs.current.nodeMats = buildNodesGroupContent(
      nodesGroup,
      dem,
      nodes || dem.nodes,
      activeSite,
      selectedNodeId,
      manualMode,
    );
  }, [dem, nodes, activeSite, selectedNodeId, manualMode]);

  useEffect(() => {
    if (sceneRefs.current.nodesGroup) {
      sceneRefs.current.nodesGroup.visible = Boolean(nodesVisible);
    }
  }, [nodesVisible]);

  // Synchronize calibrated Taal Lake water surface, wave energy, storm tint, rain, and node colors
  useEffect(() => {
    const { waterMesh, waterMat, rainMat, nodeMats } = sceneRefs.current;
    if (!waterMesh || !waterMat || !frame || !dem) return;

    const st = Number(frame.stage_cm) || stageStats.min;
    const cal = lakeSurfaceCalibration(dem, st, stageStats.min);

    const pct =
      frame.flood_pct != null
        ? Number(frame.flood_pct)
        : Math.min(
            100,
            Math.max(
              0,
              ((st - (floodThresholdCm * 0.72)) / Math.max(10, floodThresholdCm - (floodThresholdCm * 0.72))) * 75,
            ),
          );

    const rn = Number(frame.rain_mm) || 0;
    if (waterMat.uniforms) {
      waterMat.uniforms.uWaterY.value = cal.waterY;
      waterMat.uniforms.uRiskMix.value = Math.max(0, Math.min(1, (pct - 25) / 60));
      waterMat.uniforms.uWaveAmp.value = 0.032 + Math.min(0.06, rn * 0.008 + (pct / 100) * 0.025);
    }

    if (nodeMats) {
      const stationPcts = frame.station_flood_pcts || {};
      Object.entries(nodeMats).forEach(([nid, mat]) => {
        if (!mat) return;
        const stPct = stationPcts[nid];
        const hex =
          stPct != null
            ? stPct >= 70
              ? 0xef4444
              : stPct >= 35
                ? 0xf59e0b
                : nid === "HQ"
                  ? 0xfbbf24
                  : 0x2dd4bf
            : nid === "HQ" || nid === "BASE_STATION"
              ? 0xf59e0b
              : 0x5eead4;
        mat.color.setHex(hex);
        mat.emissive.setHex(hex);
      });
    }

    if (rainMat) {
      rainMat.opacity = rn > 0.05 ? Math.min(0.88, 0.2 + rn * 0.14) : 0.0;
    }
  }, [frame, stageStats, floodThresholdCm, dem]);

  const resetCamera = () => {
    const { camera, controls } = sceneRefs.current;
    if (camera && controls) {
      camera.position.set(-10, 14, 18.5);
      controls.target.set(0.4, 0.8, 0);
      controls.update();
    }
    setResetTick((t) => t + 1);
  };

  const surgeMeters = useMemo(() => {
    if (!frame || !dem) return 0;
    return lakeSurfaceCalibration(dem, frame.stage_cm, stageStats.min).surgeMeters;
  }, [frame, dem, stageStats.min]);

  const activeNodes = nodes || dem?.nodes || {};
  const selectedNode = activeNodes[selectedNodeId] || activeNodes.C1 || Object.values(activeNodes)[0];

  const saveCustomNodeLayout = async () => {
    if (!nodes) return;
    setSaveBusy(true);
    setSaveErr("");
    setSaveMsg("");
    try {
      const res = await api("terrain/wawa/nodes", { nodes }, "PUT");
      setNodes(res.nodes);
      setIsCustomNodes(true);
      setDem((d) => (d ? { ...d, nodes: res.nodes, is_custom_nodes: true } : d));
      setSaveMsg("Saved custom node layout.");
    } catch (e) {
      setSaveErr(e.message);
    } finally {
      setSaveBusy(false);
    }
  };

  const resetToOptimalLayout = async () => {
    setSaveBusy(true);
    setSaveErr("");
    setSaveMsg("");
    try {
      const res = await api("terrain/wawa/nodes/reset", {}, "POST");
      setNodes(res.nodes);
      setIsCustomNodes(false);
      setDem((d) => (d ? { ...d, nodes: res.nodes, is_custom_nodes: false } : d));
      setSaveMsg("Restored researched optimal Barangay Wawa points.");
    } catch (e) {
      setSaveErr(e.message);
    } finally {
      setSaveBusy(false);
    }
  };

  return (
    <section
      className="panel map3d-shell"
      data-show-nodes={String(Boolean(nodesVisible))}
      data-node-count={nodesVisible ? Object.keys(activeNodes).length : 0}
      data-manual-plot={String(Boolean(manualMode))}
      data-camera-reset={resetTick}
    >
      <div className="panelHead">
        <div>
          <h2>{title}</h2>
          <small>
            {subtitle ||
              `${dem?.source || "Loading terrain…"} · ${
                nodesVisible
                  ? `Anchored at Barangay Hall HQ → C1–C4 (${isCustomNodes ? "Custom Plotted" : "Researched Optimal"})`
                  : "Dataset projection mode (terrain & Taal Lake water level — toggle or plot nodes optionally)"
              }`}
          </small>
        </div>
        <div className="actions">
          {frame && (
            <Tag>
              {frame.is_forecast
                ? `FORECAST ${frame.lead_label || ""}`
                : frame.lead_label || "OBSERVED"}
            </Tag>
          )}
          <button
            type="button"
            className={nodesVisible ? "" : "secondary"}
            aria-pressed={nodesVisible}
            onClick={() => setNodesVisible((v) => !v)}
          >
            {nodesVisible ? "Hide Apparatus Nodes" : "Plot Apparatus Nodes"}
          </button>
          {allowManualPlot && (
            <button
              type="button"
              className={manualMode ? "" : "secondary"}
              aria-pressed={manualMode}
              onClick={() => {
                setManualMode((m) => {
                  const next = !m;
                  if (next) setNodesVisible(true);
                  return next;
                });
              }}
            >
              {manualMode ? "Done Plotting" : "Manual Plot Nodes"}
            </button>
          )}
          <button type="button" className="secondary" onClick={resetCamera}>
            Reset View
          </button>
        </div>
      </div>

      {demErr && <p className="notice">{demErr}</p>}
      {webglErr ? (
        <p className="notice">{webglErr}</p>
      ) : (
        <div
          ref={mountRef}
          className={manualMode ? "map3d-canvas is-plotting" : "map3d-canvas"}
          role="img"
          aria-label="Interactive 3D Three.js flood map of Barangay Hall of Wawa"
        />
      )}

      {allowManualPlot && manualMode && dem && (
        <div className="manual-plot-panel">
          <div className="panelHead" style={{ marginBlockEnd: "8px" }}>
            <div>
              <strong>Manual Apparatus Node Plotting (Click 3D Terrain or Edit GPS)</strong>
              <p className="hint" style={{ marginBlock: "2px 0" }}>
                Select a node below and click anywhere on the 3D Barangay Wawa terrain to move it (drag still orbits).
              </p>
            </div>
            <div className="actions">
              <button type="button" disabled={saveBusy} onClick={saveCustomNodeLayout}>
                {saveBusy ? "Saving…" : "Save Node Layout"}
              </button>
              <button type="button" className="secondary" disabled={saveBusy} onClick={resetToOptimalLayout}>
                Reset to Optimal Points
              </button>
            </div>
          </div>

          <div className="actions" style={{ marginBlockEnd: "10px" }}>
            {Object.entries(activeNodes).map(([nid, info]) => {
              const hop = Number(info.hop_distance_m || 0);
              const rfWarn = nid !== "HQ" && hop > 250;
              return (
                <button
                  key={nid}
                  type="button"
                  className={selectedNodeId === nid ? "" : "secondary"}
                  aria-pressed={selectedNodeId === nid}
                  onClick={() => setSelectedNodeId(nid)}
                >
                  {nid} · {num(info.elev_m, 1)}m ASL{nid !== "HQ" ? ` · ${num(hop, 0)}m hop` : " · Hub"}
                  {rfWarn ? " (!)" : ""}
                </button>
              );
            })}
          </div>

          {selectedNode && (
            <div className="formGrid" style={{ marginBlockEnd: "8px" }}>
              <label className="field">
                <span>{selectedNodeId} Latitude</span>
                <input
                  type="number"
                  step="0.00001"
                  value={selectedNode.lat}
                  onChange={(e) => plotNodeAtLatLon(selectedNodeId, Number(e.target.value), selectedNode.lon)}
                />
              </label>
              <label className="field">
                <span>{selectedNodeId} Longitude</span>
                <input
                  type="number"
                  step="0.00001"
                  value={selectedNode.lon}
                  onChange={(e) => plotNodeAtLatLon(selectedNodeId, selectedNode.lat, Number(e.target.value))}
                />
              </label>
            </div>
          )}

          {saveErr && <p role="alert" className="notice">{saveErr}</p>}
          {saveMsg && <p className="hint" style={{ color: "var(--ok)", fontWeight: 600 }}>{saveMsg}</p>}

          {dem.optimal_nodes && (
            <details>
              <summary>Researched Optimal Node Coordinates &amp; Hydrological/RF Rationale</summary>
              <ResponsiveTable
                caption="Optimal Barangay Wawa node coordinates derived from Copernicus GLO-30 DEM and ESP-NOW range constraints"
                headers={["Node", "Site & Role", "Coordinates (Lat, Lon)", "Elev (m ASL)", "Parent & Hop", "Placement Rationale"]}
                rows={Object.entries(dem.optimal_nodes).map(([nid, info]) => [
                  nid,
                  info.label,
                  `${num(info.lat, 6)}, ${num(info.lon, 6)}`,
                  `${num(info.elev_m, 1)} m`,
                  info.parent ? `${info.parent} (${num(info.hop_distance_m, 0)} m)` : "Central Hub",
                  info.rationale || "",
                ])}
              />
            </details>
          )}
        </div>
      )}

      {nodesVisible && Object.keys(activeNodes).length > 0 && (
        <div className="node-legend-strip">
          {Object.entries(activeNodes).map(([nid, info]) => {
            const stPct = frame?.station_flood_pcts?.[nid];
            return (
              <span
                key={nid}
                className={`tag ${
                  nid === "HQ" || nid === activeSite ? "active-node-tag" : ""
                }`}
              >
                {info.label} · {num(info.elev_m, 1)}m
                {stPct != null ? ` (${num(stPct, 0)}%)` : ""}
              </span>
            );
          })}
        </div>
      )}

      {frames.length > 0 && frame && (
        <>
          <div className="map3d-controls">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              disabled={frames.length <= 1}
            >
              {playing ? "Pause" : "Play Timeline"}
            </button>
            <label className="scrubber-wrap">
              <span>
                {String(frame.timestamp).slice(0, 16).replace("T", " ")}
              </span>
              <input
                type="range"
                aria-label="Timeline frame scrubber"
                min={0}
                max={Math.max(0, frames.length - 1)}
                value={index}
                onChange={(e) => {
                  setPlaying(false);
                  setIndex(Number(e.target.value));
                }}
              />
            </label>
            <div className="actions">
              {[1, 4, 12, 48].map((s) => (
                <button
                  key={s}
                  type="button"
                  className={speed === s ? "" : "secondary"}
                  onClick={() => setSpeed(s)}
                >
                  {s}×
                </button>
              ))}
            </div>
          </div>

          <div className="miniStats" style={{ marginBlockStart: "10px" }}>
            <span>
              Water Level
              <b>{num(frame.stage_cm, 1)} cm</b>
            </span>
            <span>
              Taal Lake Surge
              <b>+{num(surgeMeters, 2)} m</b>
            </span>
            <span>
              Rainfall Rate
              <b>{num(frame.rain_mm, 2)} mm</b>
            </span>
            <span>
              Pressure
              <b>{frame.pressure_hpa != null ? `${num(frame.pressure_hpa, 1)} hPa` : "—"}</b>
            </span>
            <span>
              Humidity
              <b>{frame.rh_pct != null ? `${num(frame.rh_pct, 1)}%` : "—"}</b>
            </span>
            <span>
              Temperature
              <b>{frame.temp_c != null ? `${num(frame.temp_c, 1)} °C` : "—"}</b>
            </span>
            {frame.flood_pct != null && (
              <span>
                Flood Risk
                <b>{num(frame.flood_pct, 1)}%</b>
              </span>
            )}
            {frame.confidence_pct != null && (
              <span>
                Confidence
                <b>{num(frame.confidence_pct, 1)}%</b>
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
}
