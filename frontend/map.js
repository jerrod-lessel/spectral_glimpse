/* ============================================================
   Spectral Glimpse: map.js
   VERSION: 2026-12-03.a

   - The newest composite is painted across California as a map layer
     (colored PNGs the pipeline writes, served through the API's /overlays).
   - One index at a time: the switcher changes the map layer, legend,
     point readout and trend chart together.
   - Clicking a point samples all five indices (/sample), then loads the
     two-year history (/history), which is slow, so it shows progress.
============================================================ */

// ── CONFIG ────────────────────────────────────────────────────
const API_URL = window.location.hostname === "localhost"
  ? "http://localhost:8080"
  : "https://spectral-glimpse-api-1087489116508.us-west1.run.app";

const ORDER = ["ndvi", "evi2", "ndmi", "ndsi", "bsi"];

// Text, stretch and palette per index. The palette and stretch match the
// pipeline's INDEX_META, so the legend matches the map layer.
const INDEX = {
  "ndvi": {
    "label": "NDVI",
    "color": "#4ade80",
    "min": 0.0,
    "max": 0.9,
    "palette": [
      "FFFFFF",
      "CE7E45",
      "DF923D",
      "F1B555",
      "FCD163",
      "99B718",
      "74A901",
      "66A000",
      "529400",
      "3E8601",
      "207401",
      "056201",
      "004C00",
      "023B01",
      "012E01",
      "011301"
    ],
    "short": "Vegetation greenness. Higher values indicate healthier, denser vegetation.",
    "what": "Compares how much red light plants absorb versus how much near-infrared they reflect. Healthy vegetation absorbs red for photosynthesis and strongly reflects NIR, the bigger that gap, the greener and healthier the canopy.",
    "equation": "(NIR - Red) / (NIR + Red)",
    "trend_context": "A declining NDVI trend can signal drought stress, seasonal senescence, post-fire recovery lag, or land cover change. A rising trend often reflects rainfall response, crop growth, or vegetation recovery after disturbance.",
    "name": "Normalized Difference Vegetation Index"
  },
  "evi2": {
    "label": "EVI2",
    "color": "#86efac",
    "min": -0.1,
    "max": 0.7,
    "palette": [
      "FFFFFF",
      "f5f5b0",
      "c8e370",
      "8dc653",
      "4da832",
      "1a7a1a",
      "004d00"
    ],
    "short": "Enhanced Vegetation Index. Similar to NDVI but less sensitive to atmospheric noise.",
    "what": "A refinement of NDVI that reduces atmospheric interference and soil background effects. More reliable than NDVI in dense canopy or hazy conditions, both common in California's Central Valley and coastal fog zones.",
    "equation": "2.5 x (NIR - Red) / (NIR + 2.4 x Red + 1)",
    "trend_context": "EVI2 trends often track seasonal agricultural cycles in the Central Valley. A divergence between EVI2 and NDVI can suggest changing atmospheric conditions or shifts in canopy density.",
    "name": "Enhanced Vegetation Index 2"
  },
  "ndmi": {
    "label": "NDMI",
    "color": "#38bdf8",
    "min": -0.3,
    "max": 0.5,
    "palette": [
      "8c510a",
      "d8b365",
      "f6e8c3",
      "f5f5f5",
      "c7eae5",
      "5ab4ac",
      "01665e"
    ],
    "short": "Normalized Difference Moisture Index. Measures canopy water content. Higher values indicate wetter vegetation.",
    "what": "Tracks liquid water held in vegetation canopy. SWIR wavelengths are absorbed by water, so when vegetation dries out, SWIR reflectance rises and NDMI drops. A reliable early indicator of drought stress and elevated fire weather risk.",
    "equation": "(NIR - SWIR) / (NIR + SWIR)",
    "trend_context": "NDMI typically drops through California's dry season (June-October) and recovers after winter rains. A trend that fails to recover after the wet season can signal multi-year drought stress accumulating in the landscape.",
    "name": "Normalized Difference Moisture Index"
  },
  "ndsi": {
    "label": "NDSI",
    "color": "#cbd5e1",
    "min": -0.5,
    "max": 0.8,
    "palette": [
      "1a1a1a",
      "4d4d4d",
      "999999",
      "cccccc",
      "ffffff"
    ],
    "short": "Normalized Difference Snow Index. Detects snow and ice. Values above 0.4 generally indicate snow cover.",
    "what": "Snow and ice strongly absorb SWIR wavelengths while reflecting visible light, making the contrast between visible and SWIR a reliable snow detector. Values above 0.4 generally indicate snow-covered ground.",
    "equation": "(Red - SWIR) / (Red + SWIR)",
    "trend_context": "Sierra Nevada snowpack is California's largest freshwater reservoir. Declining NDSI in winter months or earlier spring melt timing are important climate signals. Note: the standard NDSI uses a Green band rather than Red; VIIRS VNP09H1 lacks a green I-band so Red is used as a substitute.",
    "name": "Normalized Difference Snow Index"
  },
  "bsi": {
    "label": "BSI",
    "color": "#fb923c",
    "min": -0.5,
    "max": 0.3,
    "palette": [
      "1a9641",
      "a6d96a",
      "ffffbf",
      "fdae61",
      "d7191c"
    ],
    "short": "Bare Soil Index. Indicates exposed soil or urban surfaces. Rises sharply after fire removes vegetation cover.",
    "what": "Combines SWIR, Red, and NIR to isolate bare mineral soil from vegetated surfaces. Bare soil has high SWIR and Red reflectance but low NIR, the inverse of healthy vegetation. Rises sharply after fire removes ground cover.",
    "equation": "((SWIR + Red) - NIR) / ((SWIR + Red) + NIR)",
    "trend_context": "A rising BSI trend after a stable period can indicate post-fire soil exposure, drought-driven vegetation loss, or agricultural harvest cycles. Elevated BSI increases erosion and runoff risk, particularly on steep terrain.",
    "name": "Bare Soil Index"
  }
};

const CA_BBOX = { south: 32.5, north: 42.1, west: -124.5, east: -114.1 };
const OVERLAY_OPACITY = 0.85;

// ── STATE ─────────────────────────────────────────────────────
const state = {
  index: "ndvi",
  overlays: null,     // /overlays response
  overlayStatus: "loading",   // loading | ok | failed
  overlayLayer: null,
  point: null,        // { lat, lng, place, sample, history }
  clickToken: 0,
};

// ── MAP ───────────────────────────────────────────────────────
const map = L.map("map", {
  center: [37.3, -119.4],
  zoom: 6,
  minZoom: 5,
  maxZoom: 13,
  zoomControl: false,
  attributionControl: true,
});
map.attributionControl.setPrefix(false);

// Place names sit above the data layer, so they stay readable.
map.createPane("labels");
map.getPane("labels").style.zIndex = 450;
map.getPane("labels").style.pointerEvents = "none";

// Esri's dark canvas with hillshade, the same basemap as Scar Threshold.
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/";
L.tileLayer(ESRI + "Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 16, attribution: 'Basemap &copy; <a href="https://www.esri.com/">Esri</a> · Data NASA VIIRS',
}).addTo(map);
// Hillshade is blended with "multiply" (see style.css) so it only darkens:
// terrain shadows show, but its flat light gray over the ocean disappears.
L.tileLayer(ESRI + "Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 16, opacity: 0.6, className: "sg-hillshade",
}).addTo(map);
L.tileLayer(ESRI + "Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
  maxZoom: 16, pane: "labels",
}).addTo(map);

L.control.scale({ position: "bottomleft", maxWidth: 110 }).addTo(map);

// Frame California beside the panel on wide screens.
function frameCalifornia() {
  const wide = window.innerWidth > 720;
  map.fitBounds(
    [[CA_BBOX.south, CA_BBOX.west], [CA_BBOX.north, CA_BBOX.east]],
    wide ? { paddingTopLeft: [390, 90], paddingBottomRight: [40, 30] }
         : { paddingTopLeft: [10, 70], paddingBottomRight: [10, Math.round(window.innerHeight * 0.4)] }
  );
}
frameCalifornia();

document.getElementById("zoomIn").addEventListener("click", () => map.zoomIn());
document.getElementById("zoomOut").addEventListener("click", () => map.zoomOut());

// ── ELEMENTS ──────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);

// ── OVERLAYS ──────────────────────────────────────────────────
async function loadOverlays() {
  try {
    const resp = await fetchWithTimeout(`${API_URL}/overlays`, 30000);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    state.overlays = await resp.json();
    state.overlayStatus = "ok";
    drawOverlay();
  } catch (err) {
    console.warn("Overlay load failed:", err);
    state.overlays = null;
    state.overlayStatus = "failed";
  }
  updateIndexPanel();
}

function drawOverlay() {
  const info = state.overlays;
  const entry = info?.indices?.[state.index];
  if (!info || !entry || !info.bounds) return;
  if (state.overlayLayer) {
    state.overlayLayer.setUrl(entry.url);
  } else {
    state.overlayLayer = L.imageOverlay(entry.url, info.bounds, {
      opacity: OVERLAY_OPACITY,
      interactive: false,
      alt: `${INDEX[state.index].label} across California`,
    }).addTo(map);
  }
}

// ── INDEX SWITCHER ────────────────────────────────────────────
document.querySelectorAll("#indexButtons button").forEach((btn) => {
  btn.addEventListener("click", () => setIndex(btn.dataset.index));
});

function setIndex(key) {
  if (!INDEX[key]) return;
  state.index = key;
  document.querySelectorAll("#indexButtons button").forEach((b) => {
    const on = b.dataset.index === key;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  });
  drawOverlay();
  updateIndexPanel();
  renderReadout();
}

function updateIndexPanel() {
  const cfg = INDEX[state.index];
  const date = state.overlays?.date_label;
  $("indexMeta").textContent = date
    ? `${cfg.short} 8-day composite starting ${prettyDate(date)}. NOAA-20 VIIRS, 500 m.`
    : state.overlayStatus === "failed"
      ? `${cfg.short} The map layer could not load right now, but clicking a point still works.`
      : `${cfg.short} Loading the latest satellite layer...`;

  $("legendBar").style.background = `linear-gradient(to right, ${cfg.palette.map((c) => "#" + c).join(", ")})`;
  $("legendMin").textContent = fmt(cfg.min, 1);
  $("legendMid").textContent = fmt((cfg.min + cfg.max) / 2, 2);
  $("legendMax").textContent = fmt(cfg.max, 1);

  $("indexAboutTitle").textContent = `About ${cfg.label}`;
  $("indexWhat").textContent = cfg.what;
  $("indexEquation").textContent = `${cfg.label} = ${cfg.equation}`;
  $("indexTrend").textContent = cfg.trend_context;
}

// ── CLICK TO SAMPLE ───────────────────────────────────────────
const ringIcon = L.divIcon({ className: "", html: '<div class="click-ring"></div>', iconSize: [22, 22], iconAnchor: [11, 11] });
let marker = null;

map.on("click", async (e) => {
  const { lat, lng } = e.latlng;
  if (lat < CA_BBOX.south || lat > CA_BBOX.north || lng < CA_BBOX.west || lng > CA_BBOX.east) return;

  const token = ++state.clickToken;
  if (marker) map.removeLayer(marker);
  marker = L.marker(e.latlng, { icon: ringIcon, keyboard: false, interactive: false }).addTo(map);
  openPanelOnPhone();

  state.point = { lat, lng, place: null, sample: null, history: null };
  showReadoutState("loading");
  $("coords").textContent = formatCoords(lat, lng);
  $("place").textContent = "";

  const [place, sample] = await Promise.all([reverseGeocode(lat, lng), fetchSample(lat, lng)]);
  if (token !== state.clickToken) return;          // a newer click won

  state.point.place = place;
  $("place").textContent = place;
  if (!sample) {
    showReadoutState("error", "Could not sample this spot. It may be offshore or outside California, or the server is waking up. Try again in a moment.");
    return;
  }
  state.point.sample = sample;
  showReadoutState("value");
  renderReadout();

  startHistoryWait();
  const history = await fetchHistory(lat, lng);
  if (token !== state.clickToken) return;
  stopHistoryWait(!!history);
  state.point.history = history;
  renderReadout();
});

function showReadoutState(mode, message) {
  $("readoutEmpty").classList.add("hidden");
  $("readoutBody").classList.remove("hidden");
  $("readoutLoading").classList.toggle("hidden", mode !== "loading");
  $("readoutError").classList.toggle("hidden", mode !== "error");
  $("readoutValue").classList.toggle("hidden", mode !== "value");
  if (mode === "error") $("readoutError").textContent = message;
}

// ── READOUT ───────────────────────────────────────────────────
let trendChart = null;

function renderReadout() {
  const p = state.point;
  if (!p || !p.sample) return;
  const key = state.index;
  const cfg = INDEX[key];
  const idx = p.sample.indices?.[key];
  const value = idx?.value;

  $("bigValue").textContent = value == null ? "No data" : value.toFixed(2);
  $("bigLabel").textContent = value == null ? "" : cfg.label;
  $("interp").textContent = idx?.interpretation || "No reading for this composite here, often cloud or water.";

  const hist = p.history?.[key] || [];
  const values = hist.map((h) => h.value);
  const s = summarize(values, cfg);
  $("gauges").innerHTML = [
    gaugeSVG(value, cfg, "Now"),
    gaugeSVG(s.avgNum, cfg, "2-yr avg"),
    gaugeSVG(s.loNum, cfg, "Low"),
    gaugeSVG(s.hiNum, cfg, "High"),
  ].join("");
  $("statTrend").textContent = p.history ? s.trend : "-";
  $("trendStart").textContent = hist.length ? shortDate(hist[0].date) : "";
  $("trendEnd").textContent = hist.length ? shortDate(hist[hist.length - 1].date) : "";

  if (trendChart) { trendChart.destroy(); trendChart = null; }
  if (hist.length) {
    trendChart = lineChart($("trendChart"), hist, cfg, true);
  }

  $("pdfBtn").disabled = !p.history;
  $("pdfBtn").title = p.history ? "Download a PDF report for this point" : "Available once the 2-year history loads";
}

// History takes a while (two years of pixels), so show honest progress.
const WAIT_LINES = [
  "Pulling two years of satellite data",
  "Reading about 90 composites, one pixel at a time",
  "Free data takes a moment",
  "Still faster than waiting for the next overpass",
];
let waitTimer = null;

function startHistoryWait() {
  let pct = 0;
  $("trendWait").classList.remove("hidden");
  $("trendWaitMsg").textContent = WAIT_LINES[Math.floor(Math.random() * WAIT_LINES.length)];
  $("trendBar").style.width = "0%";
  clearInterval(waitTimer);
  waitTimer = setInterval(() => {
    pct = Math.min(90, pct + Math.max(0.5, (90 - pct) * 0.08));
    $("trendBar").style.width = `${pct.toFixed(1)}%`;
  }, 1000);
}

function stopHistoryWait(ok) {
  clearInterval(waitTimer);
  if (ok) {
    $("trendWait").classList.add("hidden");
  } else {
    $("trendWaitMsg").textContent = "History timed out. Click the point again to retry.";
  }
}

// ── ALL FIVE INDICES ──────────────────────────────────────────
const allCharts = [];

$("allBtn").addEventListener("click", openAll);
$("allClose").addEventListener("click", closeAll);
$("allModal").addEventListener("click", (e) => { if (e.target.id === "allModal") closeAll(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("allModal").classList.contains("hidden")) closeAll(); });

function openAll() {
  const p = state.point;
  if (!p?.sample) return;
  $("allMeta").textContent = `${p.place || "This point"} · ${formatCoords(p.lat, p.lng)} · composite starting ${prettyDate(p.sample.composite_date || "")}`;
  const rows = $("allRows");
  rows.replaceChildren();
  allCharts.splice(0).forEach((c) => c.destroy());

  ORDER.forEach((key) => {
    const cfg = INDEX[key];
    const idx = p.sample.indices?.[key];
    const row = document.createElement("button");
    row.className = "all-row";
    row.setAttribute("aria-label", `Show ${cfg.label} on the map`);

    const k = document.createElement("span"); k.className = "k"; k.textContent = cfg.label;
    const v = document.createElement("span"); v.className = "v"; v.innerHTML = gaugeSVG(idx?.value ?? null, cfg, "");
    const t = document.createElement("span"); t.className = "t"; t.textContent = idx?.interpretation || "No data";
    row.append(k, v, t);

    const hist = p.history?.[key] || [];
    if (hist.length) {
      const box = document.createElement("span");
      box.className = "spark";
      const c = document.createElement("canvas");
      box.append(c);
      row.append(box);
      allCharts.push(lineChart(c, hist, cfg, false));
    }
    row.addEventListener("click", () => { setIndex(key); closeAll(); });
    rows.append(row);
  });

  $("allModal").classList.remove("hidden");
  $("allClose").focus();
}

function closeAll() {
  $("allModal").classList.add("hidden");
  $("allBtn").focus();
}

// ── PDF REPORT ────────────────────────────────────────────────
$("pdfBtn").addEventListener("click", () => {
  const p = state.point;
  if (!p?.sample || !p.history) return;
  const btn = $("pdfBtn");
  btn.disabled = true;
  btn.textContent = "Building PDF...";

  const el = document.createElement("div");
  el.style.cssText = "font-family:Georgia,serif;color:#111;background:#fff;padding:24px;max-width:680px;";
  const head = document.createElement("div");
  head.innerHTML = `
    <h1 style="margin:0 0 4px;font-size:20px;font-weight:400;">Spectral Glimpse: point report</h1>
    <p style="margin:0;font:12px monospace;color:#444;"></p>
    <p style="margin:2px 0 0;font:11px monospace;color:#666;"></p>
    <p style="margin:2px 0 14px;font:11px monospace;color:#666;"></p>
    <hr style="border:none;border-top:1px solid #ccc;margin:0 0 14px;">`;
  const ps = head.querySelectorAll("p");
  ps[0].textContent = p.place || "California";
  ps[1].textContent = formatCoords(p.lat, p.lng);
  ps[2].textContent = `Composite starting ${prettyDate(p.sample.composite_date || "")} · generated ${new Date().toLocaleString()}`;
  el.append(head);

  ORDER.forEach((key) => {
    const cfg = INDEX[key];
    const idx = p.sample.indices?.[key];
    const s = summarize((p.history[key] || []).map((h) => h.value), cfg);
    const sec = document.createElement("div");
    sec.style.cssText = "margin-bottom:14px;padding:12px;border:1px solid #ddd;page-break-inside:avoid;";
    sec.innerHTML = `
      <div style="font:600 11px monospace;color:#555;"></div>
      <div style="font-size:15px;margin:2px 0 8px;"></div>
      <div style="font:12px monospace;margin-bottom:6px;"></div>
      <p style="font-size:11px;margin:0 0 6px;font-style:italic;"></p>
      <p style="font-size:11px;margin:0 0 4px;color:#333;line-height:1.5;"></p>
      <p style="font:10px monospace;margin:0;color:#555;"></p>`;
    const [a, b, c, d, e2, f] = sec.children;
    a.textContent = cfg.label;
    b.textContent = cfg.name;
    c.textContent = `Current ${idx?.value == null ? "N/A" : idx.value.toFixed(3)} · 2-yr avg ${s.avg} · low ${s.lo} · high ${s.hi} · ${s.trend}`;
    d.textContent = idx?.interpretation || "";
    e2.textContent = cfg.what;
    f.textContent = `${cfg.label} = ${cfg.equation}`;
    el.append(sec);
  });

  const foot = document.createElement("p");
  foot.style.cssText = "font:10px monospace;color:#777;margin-top:10px;";
  foot.textContent = "NASA VIIRS 8-day surface reflectance, 500 m. Portfolio project by Lessel Geospatial Labs, not for professional decisions.";
  el.append(foot);

  html2pdf().set({
    margin: [10, 10, 10, 10],
    filename: `spectral-glimpse-${p.lat.toFixed(3)}_${p.lng.toFixed(3)}.pdf`,
    image: { type: "jpeg", quality: 0.92 },
    html2canvas: { scale: 2, backgroundColor: "#ffffff" },
    jsPDF: { unit: "mm", format: "a4", orientation: "portrait" },
  }).from(el).save().finally(() => {
    btn.disabled = false;
    btn.textContent = "Export PDF";
  });
});

// ── PHONE PANEL TOGGLE ────────────────────────────────────────
$("panelToggle").addEventListener("click", () => {
  const collapsed = $("panel").classList.toggle("collapsed");
  $("panelToggle").setAttribute("aria-expanded", collapsed ? "false" : "true");
  $("panelToggleLabel").textContent = collapsed ? "Show panel" : "Hide panel";
});

function openPanelOnPhone() {
  if ($("panel").classList.contains("collapsed")) $("panelToggle").click();
}

// ── API ───────────────────────────────────────────────────────
function fetchWithTimeout(url, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  return fetch(url, { signal: ctl.signal }).finally(() => clearTimeout(t));
}

async function fetchSample(lat, lng) {
  try {
    const r = await fetchWithTimeout(`${API_URL}/sample?lat=${lat.toFixed(5)}&lon=${lng.toFixed(5)}`, 45000);
    return r.ok ? await r.json() : null;
  } catch (err) {
    console.error("Sample error:", err);
    return null;
  }
}

async function fetchHistory(lat, lng) {
  try {
    const r = await fetchWithTimeout(`${API_URL}/history?lat=${lat.toFixed(5)}&lon=${lng.toFixed(5)}&limit=91`, 90000);
    if (!r.ok) return null;
    return (await r.json()).history || null;
  } catch (err) {
    console.error("History error:", err);
    return null;
  }
}

async function reverseGeocode(lat, lng) {
  try {
    const r = await fetchWithTimeout(
      `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&zoom=12`, 8000);
    const a = (await r.json()).address || {};
    return a.city || a.town || a.village || a.hamlet || a.county || "California";
  } catch {
    return "California";
  }
}

// ── HELPERS ───────────────────────────────────────────────────
function lineChart(canvas, hist, cfg, withAxes) {
  return new Chart(canvas, {
    type: "line",
    data: {
      labels: hist.map((h) => h.date),
      datasets: [{
        data: hist.map((h) => h.value),
        borderColor: cfg.color, borderWidth: 1.6,
        pointRadius: 0, pointHoverRadius: 4, pointHoverBackgroundColor: cfg.color,
        fill: false, tension: 0.3,
      }],
    },
    plugins: [hoverLine],
    options: {
      responsive: true, maintainAspectRatio: false, animation: { duration: 300 },
      // Snap to the nearest date anywhere along the chart, at any height,
      // so the mouse doesn't have to sit exactly on the line.
      interaction: { mode: "index", intersect: false, axis: "x" },
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: true,
          caretSize: 0, padding: 8,
          backgroundColor: "rgba(14,21,27,.95)", borderColor: "#2a3b48", borderWidth: 1,
          titleColor: "#93a7b5", bodyColor: "#e6edf2",
          titleFont: { family: "DM Mono", size: 10 }, bodyFont: { family: "DM Mono", size: 11 },
          displayColors: false,
          callbacks: { label: (i) => `${cfg.label} ${i.parsed.y.toFixed(3)}` },
        },
      },
      scales: {
        x: { display: false },
        y: {
          display: withAxes,
          min: cfg.min - (cfg.max - cfg.min) * 0.05,
          max: cfg.max + (cfg.max - cfg.min) * 0.05,
          ticks: {
            color: "#93a7b5", font: { family: "DM Mono", size: 9 }, maxTicksLimit: 3,
            callback: (v) => { const r = Math.round(v * 10) / 10; return (r === 0 ? 0 : r).toFixed(1); },
          },
          grid: { color: "rgba(255,255,255,.04)" },
          border: { display: false },
        },
      },
    },
  });
}

// A thin vertical line at the hovered date, so it's clear which point the
// tooltip is reading.
const hoverLine = {
  id: "hoverLine",
  afterDatasetsDraw(chart) {
    const active = chart.tooltip?.getActiveElements?.() || [];
    if (!active.length) return;
    const x = active[0].element.x;
    const { top, bottom } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = "rgba(230,237,242,.35)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
    ctx.restore();
  },
};

// ── DIALS ─────────────────────────────────────────────────────
// A 250-degree speedometer arc, open at the bottom: low on the left,
// high on the right. The filled part ends where the value sits on the
// index's scale, and it takes the same color the map uses for that value.
function gaugeSVG(value, cfg, caption) {
  const W = 76, H = 56, cx = 38, cy = 32, r = 25;
  const start = -125, sweep = 250;
  const has = value != null && isFinite(value);
  const pct = has ? Math.max(0, Math.min(1, (value - cfg.min) / (cfg.max - cfg.min))) : 0;
  const pt = (deg) => {
    const rad = (deg - 90) * Math.PI / 180;
    return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
  };
  const arc = (a1, a2) => {
    const [x1, y1] = pt(a1), [x2, y2] = pt(a2);
    return `M${x1.toFixed(2)} ${y1.toFixed(2)} A${r} ${r} 0 ${a2 - a1 > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
  };
  const color = paletteColor(cfg.palette, pct);
  const end = start + Math.max(sweep * pct, 2);
  const [nx, ny] = pt(end);
  const fill = has
    ? `<path d="${arc(start, end)}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round"/>
       <circle cx="${nx.toFixed(2)}" cy="${ny.toFixed(2)}" r="3.2" fill="#e6edf2"/>`
    : "";
  const label = has ? value.toFixed(2) : "-";
  return `<span class="gauge"><svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
      <path d="${arc(start, start + sweep)}" fill="none" stroke="#2a3b48" stroke-width="5" stroke-linecap="round"/>
      ${fill}
      <text x="${cx}" y="${cy + 5}" text-anchor="middle" font-family="DM Mono, monospace" font-size="12" fill="#e6edf2">${label}</text>
    </svg>${caption ? `<span class="cap">${caption}</span>` : ""}</span>`;
}

// Color from the index palette at a 0..1 position (matches the map layer).
function paletteColor(palette, t) {
  const n = palette.length - 1;
  const i = Math.min(n - 1, Math.floor(t * n));
  const f = t * n - i;
  const a = palette[i], b = palette[i + 1];
  const mix = (k) => parseInt(a.slice(k, k + 2), 16) * (1 - f) + parseInt(b.slice(k, k + 2), 16) * f;
  let rgb = [mix(0), mix(2), mix(4)];
  // The darkest palette ends (deep green, deep blue) would vanish on the
  // dark panel, so lift them toward the text color just enough to show.
  const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  if (lum < 0.22) {
    const k = (0.22 - lum) / 0.22 * 0.55;
    rgb = rgb.map((c, j) => c * (1 - k) + [230, 237, 242][j] * k);
  }
  return `rgb(${rgb.map(Math.round).join(",")})`;
}

function summarize(values, cfg) {
  if (!values.length) return { avg: "-", hi: "-", lo: "-", trend: "-", avgNum: null, hiNum: null, loNum: null };
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  let trend = "Steady";
  if (values.length >= 6) {
    const third = Math.floor(values.length / 3);
    const early = values.slice(0, third).reduce((a, b) => a + b, 0) / third;
    const late = values.slice(-third).reduce((a, b) => a + b, 0) / third;
    const delta = late - early;
    const band = (cfg.max - cfg.min) * 0.04;
    if (delta > band) trend = "Rising";
    else if (delta < -band) trend = "Falling";
  }
  const hiNum = Math.max(...values), loNum = Math.min(...values);
  return { avg: avg.toFixed(2), hi: hiNum.toFixed(2), lo: loNum.toFixed(2), trend, avgNum: avg, hiNum, loNum };
}

function formatCoords(lat, lng) {
  return `${Math.abs(lat).toFixed(4)}° ${lat >= 0 ? "N" : "S"} · ${Math.abs(lng).toFixed(4)}° ${lng >= 0 ? "E" : "W"}`;
}

// "Nov 09 2026" -> "Nov 9, 2026"
function prettyDate(label) {
  const m = /^([A-Za-z]{3}) (\d{1,2}) (\d{4})$/.exec(label || "");
  return m ? `${m[1]} ${parseInt(m[2], 10)}, ${m[3]}` : label;
}
// "Nov 09 2026" -> "Nov 2026"
function shortDate(label) {
  const m = /^([A-Za-z]{3}) \d{1,2} (\d{4})$/.exec(label || "");
  return m ? `${m[1]} ${m[2]}` : label;
}

function fmt(v, digits) {
  return Number(v).toFixed(digits);
}

// ── START ─────────────────────────────────────────────────────
updateIndexPanel();
loadOverlays();
