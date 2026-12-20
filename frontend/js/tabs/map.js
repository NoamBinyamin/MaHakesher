// ==================== Site Map Tab ====================
// Schematic (no basemap) plot of sites using raw UTM easting/northing as x/y.
// Fully offline — no map tiles, no projection math, just a fitted local grid.

// ── Module state ─────────────────────────────────────────────────────────────

let _mapView = { scale: 1, tx: 0, ty: 0 }; // interactive pan/zoom, applied on top of the fitted layout
let _mapArmedSiteId = null; // site currently being placed/moved via a map click
let _mapArmedRefCoord = null; // {zone, band, square} reused when writing the new coordinate string
let _mapDragState = null;
let _mapCurrentFit = null; // recomputed each render; needed by the click handler for inverse projection

const VBW = 1000, VBH = 620, MAP_PAD = 70;

// The default world-map background — public-domain NASA Blue Marble imagery,
// true edge-to-edge equirectangular (lon -180..180 -> x 0..W, lat -90..90 -> y H..0).
const WORLD_MAP_URL = "assets/world_map.jpg";
const WORLD_MAP_W = 2560;
const WORLD_MAP_H = 1280;

// ── Background resolution ────────────────────────────────────────────────────
// config.map_background is one of three shapes:
//   undefined/missing -> world map (default)
//   { ext, point1, point2 } -> a custom uploaded+calibrated image
//   "none" -> explicitly hidden by an admin (plain grid)

function _mapResolveBackground() {
  const raw = window.appState.config && window.appState.config.map_background;
  if (raw === "none") return { bg: null, hiddenByChoice: true };
  if (raw && typeof raw === "object") {
    return { bg: { kind: "custom", ext: raw.ext, point1: raw.point1, point2: raw.point2 }, hiddenByChoice: false };
  }
  return { bg: { kind: "world" }, hiddenByChoice: false };
}

// ── Geometry helpers ─────────────────────────────────────────────────────────

// World coordinates of an image corner (u,v in [0,1] fractions) under a
// two-point calibration — independent per-axis linear scale, no rotation.
function _mapBgCornerWorld(bg, u, v) {
  const { point1: p1, point2: p2 } = bg;
  const eastingPerU = (p2.easting - p1.easting) / (p2.px - p1.px);
  const northingPerV = (p2.northing - p1.northing) / (p2.py - p1.py);
  const easting = p1.easting + (u - p1.px) * eastingPerU;
  const northing = p1.northing + (v - p1.py) * northingPerV;
  return [easting, northing];
}

// A site's position on the default world map: real UTM -> real lat/lon ->
// equirectangular pixel of the bundled image. Everything downstream (fit,
// pan/zoom, hit-testing) treats this exactly like a local easting/northing —
// it's just a different unit.
function _mapWorldSiteCoord(coord) {
  const { lat, lon } = utmToLatLon(coord);
  return {
    easting: ((lon + 180) / 360) * WORLD_MAP_W,
    northing: ((lat + 90) / 180) * WORLD_MAP_H,
  };
}

function _mapComputeFit(placed, bg) {
  const es = placed.map((p) => p.coord.easting);
  const ns = placed.map((p) => p.coord.northing);
  if (bg) {
    if (bg.kind === "world") {
      es.push(0, WORLD_MAP_W);
      ns.push(0, WORLD_MAP_H);
    } else {
      const [e0, n0] = _mapBgCornerWorld(bg, 0, 0);
      const [e1, n1] = _mapBgCornerWorld(bg, 1, 1);
      es.push(e0, e1);
      ns.push(n0, n1);
    }
  }
  let minE = Math.min(...es), maxE = Math.max(...es);
  let minN = Math.min(...ns), maxN = Math.max(...ns);
  let rangeE = maxE - minE;
  let rangeN = maxN - minN;

  const MIN_SPAN = 150; // meters — keeps a single/near-identical point from producing a zero-size view
  if (rangeE < MIN_SPAN) {
    const c = (minE + maxE) / 2;
    minE = c - MIN_SPAN / 2;
    rangeE = MIN_SPAN;
  }
  if (rangeN < MIN_SPAN) {
    const c = (minN + maxN) / 2;
    minN = c - MIN_SPAN / 2;
    rangeN = MIN_SPAN;
  }

  const padE = rangeE * 0.12, padN = rangeN * 0.12;
  minE -= padE;
  minN -= padN;
  rangeE += padE * 2;
  rangeN += padN * 2;

  const availW = VBW - MAP_PAD * 2, availH = VBH - MAP_PAD * 2;
  const scale = Math.min(availW / rangeE, availH / rangeN);
  return { minE, minN, rangeE, rangeN, scale };
}

// World meters -> base-fit pixel space (before interactive pan/zoom)
function _mapWorldToPx(fit, easting, northing) {
  const x = MAP_PAD + (easting - fit.minE) * fit.scale;
  const y = VBH - (MAP_PAD + (northing - fit.minN) * fit.scale); // flip Y: north = up
  return [x, y];
}

// Client (mouse) coords -> outer SVG viewBox coords, accounting for CSS scaling
function _mapClientToViewBox(svgEl, clientX, clientY) {
  const pt = svgEl.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const ctm = svgEl.getScreenCTM();
  if (!ctm) return [0, 0];
  const p = pt.matrixTransform(ctm.inverse());
  return [p.x, p.y];
}

function _mapApplyTransform(groupEl) {
  groupEl.setAttribute(
    "transform",
    `translate(${_mapView.tx},${_mapView.ty}) scale(${_mapView.scale})`,
  );
}

function _niceMeters(desired) {
  if (!isFinite(desired) || desired <= 0) return 100;
  const exp = Math.floor(Math.log10(desired));
  const base = Math.pow(10, exp);
  let best = base;
  for (const m of [1, 2, 5, 10]) {
    const c = m * base;
    if (c <= desired) best = c;
  }
  return best;
}

function _formatMeters(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 1)} km` : `${m} m`;
}

// ── Sector colors ────────────────────────────────────────────────────────────

function _mapSectorColor(sectorId) {
  let hash = 0;
  const s = sectorId || "";
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  const isDark = document.documentElement.classList.contains("dark");
  return `hsl(${hue}, 65%, ${isDark ? 62 : 42}%)`;
}

// ── Tooltip (fixed-position div, mirrors _ovShowMaintenanceTooltip) ──────────

function _mapGetTooltip() {
  let tip = document.getElementById("map-site-tooltip");
  if (!tip) {
    tip = document.createElement("div");
    tip.id = "map-site-tooltip";
    tip.style.display = "none";
    document.body.appendChild(tip);
  }
  return tip;
}

function _mapShowTooltip(site, sector, coord, e) {
  const tip = _mapGetTooltip();
  const isDark = document.documentElement.classList.contains("dark");
  const bg = isDark ? "#1e2d45" : "#ffffff";
  const border = isDark ? "rgba(255,255,255,0.12)" : "var(--gray-200)";
  const textMain = isDark ? "#e2e8f0" : "var(--gray-800)";
  const textSub = isDark ? "#94a3b8" : "var(--gray-500)";
  const shadow = isDark ? "0 4px 20px rgba(0,0,0,0.5)" : "0 4px 16px rgba(0,0,0,0.15)";

  const radios = (window.appState.radios || []).filter((r) => r.site_id === site.id);
  const usable = radios.filter((r) => r.status === "Usable").length;
  const unusable = radios.filter((r) => r.status === "Unusable").length;
  const typeLabel = site.site_type === "Mobile" ? t("site.typeMobile") : t("site.typeFixed");

  tip.style.cssText = `
    position:fixed;z-index:9999;pointer-events:none;
    background:${bg};border:1px solid ${border};border-radius:10px;
    padding:0.75rem 1rem;box-shadow:${shadow};
    font-size:0.82rem;min-width:190px;max-width:260px;
    display:block;line-height:1.6;color:${textMain};
  `;
  tip.innerHTML = `
    <div style="font-weight:700;font-size:0.9rem;margin-bottom:0.5rem;
                border-inline-start:3px solid ${_mapSectorColor(site.sector_id)};padding-inline-start:0.45rem;">
      ${escapeHTML(site.name)}
    </div>
    <div style="display:grid;grid-template-columns:auto 1fr;gap:0.2rem 0.65rem;align-items:baseline;">
      <span style="color:${textSub};font-size:0.74rem;white-space:nowrap;">${escapeHTML(t("map.tooltip.sector"))}</span>
      <span>${escapeHTML(sector ? sector.name : "—")}</span>
      <span style="color:${textSub};font-size:0.74rem;white-space:nowrap;">${escapeHTML(t("map.tooltip.type"))}</span>
      <span>${escapeHTML(typeLabel)}</span>
      <span style="color:${textSub};font-size:0.74rem;white-space:nowrap;">${escapeHTML(t("map.tooltip.usable"))}</span>
      <span style="color:#059669;font-weight:600;">${usable}</span>
      <span style="color:${textSub};font-size:0.74rem;white-space:nowrap;">${escapeHTML(t("map.tooltip.unusable"))}</span>
      <span style="color:${unusable ? "#dc2626" : textSub};font-weight:600;">${unusable}</span>
      <span style="color:${textSub};font-size:0.74rem;white-space:nowrap;">${escapeHTML(t("map.tooltip.coords"))}</span>
      <span style="direction:ltr;text-align:end;">${escapeHTML(coord.raw)}</span>
    </div>
  `;
  _mapMoveTooltip(e);
}

function _mapMoveTooltip(e) {
  const tip = document.getElementById("map-site-tooltip");
  if (!tip || tip.style.display === "none") return;
  const margin = 14;
  let x = e.clientX + margin;
  let y = e.clientY - margin;
  const tipW = tip.offsetWidth || 260;
  const tipH = tip.offsetHeight || 130;
  if (x + tipW > window.innerWidth - 8) x = e.clientX - tipW - margin;
  if (y + tipH > window.innerHeight - 8) y = e.clientY - tipH - margin;
  if (y < 8) y = 8;
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

function _mapHideTooltip() {
  const tip = document.getElementById("map-site-tooltip");
  if (tip) tip.style.display = "none";
}

// ── Placement mode ───────────────────────────────────────────────────────────

function _mapMajorityRefCoord(coords) {
  const counts = {};
  coords.forEach((c) => {
    const k = utmZoneKey(c);
    counts[k] = (counts[k] || 0) + 1;
  });
  let bestKey = null, bestCount = -1;
  for (const k in counts) {
    if (counts[k] > bestCount) { bestCount = counts[k]; bestKey = k; }
  }
  return coords.find((c) => utmZoneKey(c) === bestKey);
}

function _mapArmPlacement(siteId) {
  if (guardAdminOnly()) return;
  if (guardViewMode()) return;
  if (_mapResolveBackground().bg?.kind === "world") {
    showNotification(t("map.background.placementDisabledInWorld"), "warning");
    return;
  }
  const placedCoords = (window.appState.sites || [])
    .map((s) => parseUtmCoordinates(s.coordinates_utm))
    .filter(Boolean);
  if (placedCoords.length === 0) {
    showNotification(t("map.notify.needFirstSite"), "warning");
    return;
  }
  _mapArmedRefCoord = _mapMajorityRefCoord(placedCoords);
  _mapArmedSiteId = siteId;
  renderMapTab();
}

function _mapDisarmPlacement() {
  _mapArmedSiteId = null;
  _mapArmedRefCoord = null;
  renderMapTab();
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && _mapArmedSiteId) _mapDisarmPlacement();
});

async function _mapCommitPlacement(clientX, clientY, svgEl) {
  const siteId = _mapArmedSiteId;
  const ref = _mapArmedRefCoord;
  const fit = _mapCurrentFit;
  if (!siteId || !ref || !fit) return;

  const [ox, oy] = _mapClientToViewBox(svgEl, clientX, clientY);
  const ix = (ox - _mapView.tx) / _mapView.scale;
  const iy = (oy - _mapView.ty) / _mapView.scale;
  const easting = fit.minE + (ix - MAP_PAD) / fit.scale;
  const northing = fit.minN + (VBH - iy - MAP_PAD) / fit.scale;
  const newStr = formatUtmCoordinates({
    zone: ref.zone, band: ref.band, square: ref.square, easting, northing,
  });

  _mapArmedSiteId = null;
  _mapArmedRefCoord = null;

  try {
    await apiCall(`/sites/${siteId}`, "POST", { coordinates_utm: newStr });
    showNotification(t("map.notify.placed"), "success");
    await loadAllData();
    renderMapTab();
  } catch (err) {
    showNotification(t("map.notify.placeFailed"), "error");
    renderMapTab();
  }
}

// ── Toolbar ──────────────────────────────────────────────────────────────────

function _mapBuildToolbar(allSites, bg, hiddenByChoice) {
  const bar = document.createElement("div");
  bar.className = "map-toolbar";
  const isWorldMode = bg && bg.kind === "world";

  const resetBtn = document.createElement("button");
  resetBtn.className = "btn btn-secondary btn-sm";
  resetBtn.innerHTML = `<i class="fa-solid fa-crosshairs"></i> ${escapeHTML(t("map.toolbar.resetView"))}`;
  resetBtn.addEventListener("click", () => {
    _mapView = { scale: 1, tx: 0, ty: 0 };
    renderMapTab();
  });
  bar.appendChild(resetBtn);

  if (isAdminRole()) {
    if (isWorldMode) {
      const note = document.createElement("span");
      note.className = "map-toolbar-note view-mode-hide";
      note.textContent = t("map.background.placementDisabledInWorld");
      bar.appendChild(note);
    } else {
      const placedIds = new Set(
        allSites.filter((s) => parseUtmCoordinates(s.coordinates_utm)).map((s) => s.id),
      );
      const bySector = {};
      allSites.forEach((s) => {
        const secName = getSectorName(s.sector_id);
        (bySector[secName] = bySector[secName] || []).push(s);
      });

      const select = document.createElement("select");
      select.id = "mapPlaceSiteSelect";
      select.className = "map-toolbar-select view-mode-hide";
      select.innerHTML =
        `<option value="">${escapeHTML(t("map.toolbar.placeSelectPlaceholder"))}</option>` +
        Object.keys(bySector)
          .sort()
          .map(
            (secName) =>
              `<optgroup label="${escapeHTML(secName)}">` +
              bySector[secName]
                .map(
                  (s) =>
                    `<option value="${escapeHTML(s.id)}"${s.id === _mapArmedSiteId ? " selected" : ""}>${escapeHTML(s.name)}${!placedIds.has(s.id) ? ` ${escapeHTML(t("map.toolbar.unplacedSuffix"))}` : ""}</option>`,
                )
                .join("") +
              `</optgroup>`,
          )
          .join("");
      bar.appendChild(select);

      const armBtn = document.createElement("button");
      armBtn.className = `btn btn-sm view-mode-hide ${_mapArmedSiteId ? "btn-danger" : "btn-primary"}`;
      armBtn.innerHTML = _mapArmedSiteId
        ? `<i class="fa-solid fa-xmark"></i> ${escapeHTML(t("map.toolbar.cancel"))}`
        : `<i class="fa-solid fa-location-dot"></i> ${escapeHTML(t("map.toolbar.arm"))}`;
      armBtn.addEventListener("click", () => {
        if (_mapArmedSiteId) {
          _mapDisarmPlacement();
        } else {
          const id = select.value;
          if (!id) {
            showNotification(t("map.notify.selectSiteFirst"), "warning");
            return;
          }
          _mapArmPlacement(id);
        }
      });
      bar.appendChild(armBtn);
    }

    const bgBtn = document.createElement("button");
    bgBtn.className = "btn btn-secondary btn-sm view-mode-hide";
    bgBtn.innerHTML = `<i class="fa-solid fa-image"></i> ${escapeHTML(t("map.background.setBtn"))}`;
    bgBtn.addEventListener("click", _mapOpenBackgroundModal);
    bar.appendChild(bgBtn);

    if (bg && bg.kind === "custom") {
      const rmBgBtn = document.createElement("button");
      rmBgBtn.className = "btn btn-danger btn-sm view-mode-hide";
      rmBgBtn.innerHTML = `<i class="fa-solid fa-trash"></i> ${escapeHTML(t("map.background.removeBtn"))}`;
      rmBgBtn.addEventListener("click", _mapRemoveBackground);
      bar.appendChild(rmBgBtn);
    }

    if (isWorldMode || hiddenByChoice) {
      const toggleBtn = document.createElement("button");
      toggleBtn.className = "btn btn-secondary btn-sm view-mode-hide";
      toggleBtn.innerHTML = isWorldMode
        ? `<i class="fa-solid fa-eye-slash"></i> ${escapeHTML(t("map.background.hideDefaultBtn"))}`
        : `<i class="fa-solid fa-eye"></i> ${escapeHTML(t("map.background.showDefaultBtn"))}`;
      toggleBtn.addEventListener("click", () => _mapToggleDefaultVisibility(isWorldMode));
      bar.appendChild(toggleBtn);
    }
  }

  return bar;
}

async function _mapToggleDefaultVisibility(currentlyShowingWorld) {
  if (guardAdminOnly()) return;
  if (guardViewMode()) return;
  try {
    if (currentlyShowingWorld) {
      await saveMapBackground({ disable: true });
      showNotification(t("map.background.hidden"), "success");
    } else {
      await deleteMapBackground();
      showNotification(t("map.background.shown"), "success");
    }
    await loadConfiguration();
    renderMapTab();
  } catch (err) {
    showNotification(t("map.background.toggleFailed"), "error");
  }
}

// ── Background image modal ───────────────────────────────────────────────────
// Two-point calibration: click twice on the uploaded image, then tell us what
// real-world (easting, northing) each click corresponds to — either by picking
// an already-placed site (auto-fills it) or typing a UTM string manually.

let _mapBgModalState = null; // { dataUrl, mimeType, naturalW, naturalH, points: [{px,py,easting,northing}] }

function _mapOpenBackgroundModal() {
  if (guardAdminOnly()) return;
  if (guardViewMode()) return;
  const existing = document.getElementById("mapBgModal");
  if (existing) existing.remove();

  _mapBgModalState = { dataUrl: null, mimeType: null, points: [] };

  const modal = document.createElement("div");
  modal.className = "modal";
  modal.id = "mapBgModal";
  modal.innerHTML = `
    <div class="modal-content" style="max-width: 640px;">
      <div class="modal-header">
        <h3>
          <i class="fa-solid fa-image" style="color:var(--primary-color);margin-inline-end:0.5rem;"></i>
          ${escapeHTML(t("map.background.modalTitle"))}
        </h3>
        <button class="modal-close" onclick="_mapCloseBackgroundModal()">&times;</button>
      </div>
      <div class="modal-form">
        <p class="map-bg-instructions">${escapeHTML(t("map.background.step1"))}</p>
        <input type="file" id="mapBgFileInput" accept="image/png,image/jpeg,image/webp" />
        <div id="mapBgPreviewArea" style="display:none;margin-top:0.75rem;">
          <p class="map-bg-instructions">${escapeHTML(t("map.background.step2"))}</p>
          <div id="mapBgImgWrap">
            <img id="mapBgPreviewImg" alt="" />
          </div>
          <div id="mapBgPointForms"></div>
        </div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" onclick="_mapCloseBackgroundModal()">${escapeHTML(t("btn.cancel"))}</button>
        <button class="btn btn-primary" id="mapBgSaveBtn" disabled onclick="_mapSaveBackground()">${escapeHTML(t("btn.save"))}</button>
      </div>
    </div>`;

  document.body.appendChild(modal);
  modal.addEventListener("click", (e) => { if (e.target === modal) _mapCloseBackgroundModal(); });
  disableBodyScroll();

  document.getElementById("mapBgFileInput").addEventListener("change", _mapOnBgFileChosen);
}

function _mapCloseBackgroundModal() {
  const modal = document.getElementById("mapBgModal");
  if (modal) modal.remove();
  _mapBgModalState = null;
  enableBodyScroll();
}

function _mapOnBgFileChosen(e) {
  const file = e.target.files[0];
  if (!file || !_mapBgModalState) return;

  const reader = new FileReader();
  reader.onload = (ev) => {
    _mapBgModalState.dataUrl = ev.target.result;
    _mapBgModalState.mimeType = file.type;
    _mapBgModalState.points = [];

    const img = document.getElementById("mapBgPreviewImg");
    img.onload = () => {
      _mapBgModalState.naturalW = img.naturalWidth;
      _mapBgModalState.naturalH = img.naturalHeight;
      document.getElementById("mapBgPreviewArea").style.display = "block";
      _mapRenderBgPins();
      _mapRenderBgPointForms();
      _mapUpdateBgSaveEnabled();
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);

  document.getElementById("mapBgImgWrap").onclick = _mapOnBgImageClick;
}

function _mapOnBgImageClick(e) {
  if (!_mapBgModalState || _mapBgModalState.points.length >= 2) return;
  const img = document.getElementById("mapBgPreviewImg");
  const rect = img.getBoundingClientRect();
  const px = (e.clientX - rect.left) / rect.width;
  const py = (e.clientY - rect.top) / rect.height;
  _mapBgModalState.points.push({ px, py, easting: null, northing: null });
  _mapRenderBgPins();
  _mapRenderBgPointForms();
  _mapUpdateBgSaveEnabled();
}

function _mapRenderBgPins() {
  const wrap = document.getElementById("mapBgImgWrap");
  if (!wrap) return;
  wrap.querySelectorAll(".map-bg-pin").forEach((p) => p.remove());
  _mapBgModalState.points.forEach((pt, i) => {
    const pin = document.createElement("div");
    pin.className = "map-bg-pin";
    pin.style.left = `${pt.px * 100}%`;
    pin.style.top = `${pt.py * 100}%`;
    pin.textContent = String(i + 1);
    wrap.appendChild(pin);
  });
}

function _mapRenderBgPointForms() {
  const container = document.getElementById("mapBgPointForms");
  if (!container) return;

  const placedSites = (window.appState.sites || [])
    .map((s) => ({ site: s, coord: parseUtmCoordinates(s.coordinates_utm) }))
    .filter((p) => p.coord);

  container.innerHTML = _mapBgModalState.points
    .map((pt, i) => {
      const siteOptions = placedSites
        .map(({ site }) => `<option value="${escapeHTML(site.id)}">${escapeHTML(site.name)}</option>`)
        .join("");
      return `
      <div class="map-bg-point-form">
        <strong>${escapeHTML(t("map.background.point", { n: i + 1 }))}</strong>
        <select class="map-bg-point-site" data-idx="${i}">
          <option value="">${escapeHTML(t("map.background.manualEntry"))}</option>
          ${siteOptions}
        </select>
        <input type="text" class="map-bg-point-manual pref-input" data-idx="${i}" placeholder="${escapeHTML(t("site.utmPlaceholder"))}" />
        <span class="map-bg-point-status" data-idx="${i}"><i class="fa-solid fa-circle" style="color:var(--gray-300);"></i></span>
      </div>`;
    })
    .join("");

  container.querySelectorAll(".map-bg-point-site").forEach((sel) => {
    sel.addEventListener("change", () => {
      const i = Number(sel.dataset.idx);
      const manualInput = container.querySelector(`.map-bg-point-manual[data-idx="${i}"]`);
      if (sel.value) {
        const entry = placedSites.find((p) => p.site.id === sel.value);
        if (entry) {
          _mapBgModalState.points[i].easting = entry.coord.easting;
          _mapBgModalState.points[i].northing = entry.coord.northing;
        }
        manualInput.value = "";
        manualInput.disabled = true;
      } else {
        manualInput.disabled = false;
        _mapBgModalState.points[i].easting = null;
        _mapBgModalState.points[i].northing = null;
      }
      _mapUpdateBgPointStatus(i);
      _mapUpdateBgSaveEnabled();
    });
  });

  container.querySelectorAll(".map-bg-point-manual").forEach((input) => {
    input.addEventListener("input", () => {
      const i = Number(input.dataset.idx);
      const parsed = parseUtmCoordinates(input.value);
      _mapBgModalState.points[i].easting = parsed ? parsed.easting : null;
      _mapBgModalState.points[i].northing = parsed ? parsed.northing : null;
      _mapUpdateBgPointStatus(i);
      _mapUpdateBgSaveEnabled();
    });
  });
}

function _mapUpdateBgPointStatus(i) {
  const el = document.querySelector(`.map-bg-point-status[data-idx="${i}"]`);
  if (!el || !_mapBgModalState) return;
  const pt = _mapBgModalState.points[i];
  const ok = pt.easting != null && pt.northing != null;
  el.innerHTML = ok
    ? `<i class="fa-solid fa-circle-check" style="color:var(--success-color);"></i>`
    : `<i class="fa-solid fa-circle" style="color:var(--gray-300);"></i>`;
}

function _mapUpdateBgSaveEnabled() {
  const btn = document.getElementById("mapBgSaveBtn");
  if (!btn || !_mapBgModalState) return;
  const pts = _mapBgModalState.points;
  const ready =
    pts.length === 2 &&
    pts.every((p) => p.easting != null && p.northing != null) &&
    Math.abs(pts[0].px - pts[1].px) > 0.02 &&
    Math.abs(pts[0].py - pts[1].py) > 0.02 &&
    Math.abs(pts[0].easting - pts[1].easting) > 1 &&
    Math.abs(pts[0].northing - pts[1].northing) > 1;
  btn.disabled = !ready;
}

async function _mapSaveBackground() {
  if (!_mapBgModalState || _mapBgModalState.points.length !== 2) return;
  const [p1, p2] = _mapBgModalState.points;
  const btn = document.getElementById("mapBgSaveBtn");
  btn.disabled = true;
  btn.classList.add("btn-loading");
  try {
    const base64 = _mapBgModalState.dataUrl.split(",")[1];
    await saveMapBackground({
      image_base64: base64,
      mime_type: _mapBgModalState.mimeType,
      point1: { px: p1.px, py: p1.py, easting: p1.easting, northing: p1.northing },
      point2: { px: p2.px, py: p2.py, easting: p2.easting, northing: p2.northing },
    });
    showNotification(t("map.background.saved"), "success");
    _mapCloseBackgroundModal();
    await loadConfiguration();
    renderMapTab();
  } catch (err) {
    showNotification(t("map.background.saveFailed"), "error");
    btn.disabled = false;
  } finally {
    btn.classList.remove("btn-loading");
  }
}

async function _mapRemoveBackground() {
  if (guardAdminOnly()) return;
  if (guardViewMode()) return;
  if (!confirm(t("map.background.removeConfirm"))) return;
  try {
    await deleteMapBackground();
    showNotification(t("map.background.removed"), "success");
    await loadConfiguration();
    renderMapTab();
  } catch (err) {
    showNotification(t("map.background.removeFailed"), "error");
  }
}

window._mapCloseBackgroundModal = _mapCloseBackgroundModal;
window._mapSaveBackground = _mapSaveBackground;

// ── Legend ───────────────────────────────────────────────────────────────────

function _mapBuildLegend(placed) {
  const sectorIds = [...new Set(placed.map((p) => p.site.sector_id))];
  if (sectorIds.length === 0) return null;
  const legend = document.createElement("div");
  legend.className = "map-legend";
  legend.innerHTML =
    `<span class="map-legend-title">${escapeHTML(t("map.legend.title"))}</span>` +
    sectorIds
      .map((id) => {
        const name = getSectorName(id);
        return `<span class="map-legend-item"><span class="map-legend-swatch" style="background:${_mapSectorColor(id)}"></span>${escapeHTML(name)}</span>`;
      })
      .join("");
  return legend;
}

// ── Unplaced sites panel ─────────────────────────────────────────────────────

function _mapBuildUnplacedPanel(unplaced, canPlace) {
  const panel = document.createElement("div");
  panel.className = "map-unplaced-panel";
  panel.innerHTML = `<div class="map-unplaced-title">${escapeHTML(t("map.unplaced.title", { count: unplaced.length }))}</div>`;

  const list = document.createElement("div");
  list.className = "map-unplaced-list";
  unplaced.forEach(({ site }) => {
    const hasText = !!(site.coordinates_utm && site.coordinates_utm.trim());
    const row = document.createElement("div");
    row.className = "map-unplaced-row";
    row.innerHTML = `
      <span class="map-unplaced-name">${escapeHTML(site.name)}</span>
      <span class="map-unplaced-sector">${escapeHTML(getSectorName(site.sector_id))}</span>
      <span class="map-unplaced-badge ${hasText ? "map-badge-warning" : "map-badge-neutral"}">
        ${escapeHTML(t(hasText ? "map.unplaced.invalidBadge" : "map.unplaced.emptyBadge"))}
      </span>
    `;
    if (canPlace && isAdminRole()) {
      const btn = document.createElement("button");
      btn.className = "btn btn-sm btn-primary view-mode-hide";
      btn.innerHTML = `<i class="fa-solid fa-location-dot"></i> ${escapeHTML(t("map.unplaced.placeBtn"))}`;
      btn.addEventListener("click", () => _mapArmPlacement(site.id));
      row.appendChild(btn);
    }
    list.appendChild(row);
  });
  panel.appendChild(list);
  return panel;
}

// ── Canvas (SVG) ──────────────────────────────────────────────────────────────

function _mapBuildCanvas(placed, bg) {
  const isWorld = bg && bg.kind === "world";

  // Sites plotted in whatever world-space is active: raw local UTM meters
  // normally, or the world map's equirectangular pixel space in world mode.
  // rawCoord is kept for display (tooltip, click math) — coord is for position only.
  const plot = placed.map((p) => ({
    site: p.site,
    rawCoord: p.coord,
    coord: isWorld ? _mapWorldSiteCoord(p.coord) : p.coord,
  }));

  const fit = _mapComputeFit(plot, bg);
  _mapCurrentFit = fit;

  const wrapper = document.createElement("div");
  wrapper.className = "map-svg-wrapper";
  if (_mapArmedSiteId) wrapper.classList.add("map-placing");

  // Background image (world-space, sits inside the zoom group so it pans/zooms
  // with everything else, behind the grid and markers). No rotation/shear — the
  // two-point calibration (or, in world mode, the map's fixed pixel extent) is a
  // pure independent-axis scale+offset, so opposite corners fully define the placement.
  let bgImageMarkup = "";
  if (bg) {
    let e0, n0, e1, n1, href;
    if (isWorld) {
      [e0, n0] = [0, 0];
      [e1, n1] = [WORLD_MAP_W, WORLD_MAP_H];
      href = WORLD_MAP_URL;
    } else {
      [e0, n0] = _mapBgCornerWorld(bg, 0, 0);
      [e1, n1] = _mapBgCornerWorld(bg, 1, 1);
      const cacheKey = encodeURIComponent(`${bg.point1.easting}-${bg.point1.northing}-${bg.ext}`);
      href = `/api/map_background_image?v=${cacheKey}`;
    }
    const [x0, y0] = _mapWorldToPx(fit, e0, n0);
    const [x1, y1] = _mapWorldToPx(fit, e1, n1);
    const bx = Math.min(x0, x1), by = Math.min(y0, y1);
    const bw = Math.abs(x1 - x0), bh = Math.abs(y1 - y0);
    bgImageMarkup = `<image href="${href}" x="${bx}" y="${by}" width="${bw}" height="${bh}" preserveAspectRatio="none" />`;
  }

  // Grid lines + scale bar are in real meters, so they're meaningless at world-map
  // scale and are skipped entirely there (not just dimmed, like for a custom image).
  let gridLines = "";
  if (!isWorld) {
    const gridSpacingE = _niceMeters(fit.rangeE / 6);
    const gridSpacingN = _niceMeters(fit.rangeN / 6);
    for (
      let ge = Math.ceil(fit.minE / gridSpacingE) * gridSpacingE;
      ge <= fit.minE + fit.rangeE;
      ge += gridSpacingE
    ) {
      const [x] = _mapWorldToPx(fit, ge, fit.minN);
      gridLines += `<line x1="${x}" y1="0" x2="${x}" y2="${VBH}" class="map-grid-line" />`;
    }
    for (
      let gn = Math.ceil(fit.minN / gridSpacingN) * gridSpacingN;
      gn <= fit.minN + fit.rangeN;
      gn += gridSpacingN
    ) {
      const [, y] = _mapWorldToPx(fit, fit.minE, gn);
      gridLines += `<line x1="0" y1="${y}" x2="${VBW}" y2="${y}" class="map-grid-line" />`;
    }
    gridLines = `<g class="${bg ? "map-grid-dim" : ""}">${gridLines}</g>`;
  }

  // Markers
  let markers = "";
  plot.forEach(({ site, coord }) => {
    const [cx, cy] = _mapWorldToPx(fit, coord.easting, coord.northing);
    const color = _mapSectorColor(site.sector_id);
    const radios = (window.appState.radios || []).filter((r) => r.site_id === site.id);
    const unusable = radios.filter((r) => r.status === "Unusable").length;
    const shape =
      site.site_type === "Mobile"
        ? `<rect x="${cx - 7}" y="${cy - 7}" width="14" height="14" transform="rotate(45 ${cx} ${cy})" class="map-marker-shape" fill="${color}" />`
        : `<circle cx="${cx}" cy="${cy}" r="8" class="map-marker-shape" fill="${color}" />`;
    const badge = unusable
      ? `<circle cx="${cx + 8}" cy="${cy - 8}" r="3.5" fill="#dc2626" stroke="var(--gray-50)" stroke-width="1" />`
      : "";
    markers += `
      <g class="map-marker" data-site-id="${escapeHTML(site.id)}">
        ${shape}
        ${badge}
        <text x="${cx}" y="${cy + 20}" class="map-marker-label" text-anchor="middle">${escapeHTML(site.name)}</text>
      </g>`;
  });

  // Scale bar (HUD, outside the zoom group — recomputed on every zoom step too).
  // Not meaningful in world mode (meters don't apply at world scale), so omitted there.
  const scaleBarId = "mapScaleBar";
  const scaleTextId = "mapScaleText";
  const scaleBarMarkup = isWorld
    ? ""
    : `<g class="map-scale-bar" transform="translate(${MAP_PAD},${VBH - 24})">
        <rect id="${scaleBarId}" x="0" y="-4" width="0" height="4" fill="currentColor" />
        <text id="${scaleTextId}" x="0" y="14" class="map-hud-text"></text>
      </g>`;

  wrapper.innerHTML = `
    <svg id="mapSvg" viewBox="0 0 ${VBW} ${VBH}" preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;direction:ltr;">
      <g id="mapZoomGroup">
        ${bgImageMarkup}
        ${gridLines}
        ${markers}
      </g>
      <g class="map-north-arrow" transform="translate(30,42)">
        <path d="M0,-16 L7,8 L0,3 L-7,8 Z" fill="currentColor" />
        <text x="0" y="24" text-anchor="middle" class="map-hud-text">N</text>
      </g>
      ${scaleBarMarkup}
    </svg>
  `;

  const svgEl = wrapper.querySelector("#mapSvg");
  const groupEl = wrapper.querySelector("#mapZoomGroup");
  const scaleBarEl = wrapper.querySelector("#" + scaleBarId);
  const scaleTextEl = wrapper.querySelector("#" + scaleTextId);
  _mapApplyTransform(groupEl);
  if (!isWorld) _mapUpdateScaleBar(fit, scaleBarEl, scaleTextEl);

  // ── Pan ──
  svgEl.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    _mapDragState = { x: e.clientX, y: e.clientY, tx: _mapView.tx, ty: _mapView.ty, moved: false };
    const onMove = (ev) => {
      if (!_mapDragState) return;
      const dx = ev.clientX - _mapDragState.x;
      const dy = ev.clientY - _mapDragState.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) _mapDragState.moved = true;
      if (!_mapDragState.moved) return;
      const ctm = svgEl.getScreenCTM();
      if (!ctm || !ctm.a) return;
      _mapView.tx = _mapDragState.tx + dx / ctm.a;
      _mapView.ty = _mapDragState.ty + dy / ctm.d;
      _mapApplyTransform(groupEl);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      if (_mapDragState && _mapDragState.moved) svgEl.dataset.justDragged = "1";
      _mapDragState = null;
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });

  // ── Zoom ──
  svgEl.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const [mx, my] = _mapClientToViewBox(svgEl, e.clientX, e.clientY);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const newScale = Math.min(6, Math.max(0.4, _mapView.scale * factor));
      const worldX = (mx - _mapView.tx) / _mapView.scale;
      const worldY = (my - _mapView.ty) / _mapView.scale;
      _mapView.tx = mx - worldX * newScale;
      _mapView.ty = my - worldY * newScale;
      _mapView.scale = newScale;
      _mapApplyTransform(groupEl);
      if (!isWorld) _mapUpdateScaleBar(fit, scaleBarEl, scaleTextEl);
    },
    { passive: false },
  );

  // ── Click: open site modal, or commit a placement ──
  svgEl.addEventListener("click", (e) => {
    if (svgEl.dataset.justDragged) {
      delete svgEl.dataset.justDragged;
      return;
    }
    if (_mapArmedSiteId) {
      _mapCommitPlacement(e.clientX, e.clientY, svgEl);
      return;
    }
    const markerEl = e.target.closest("[data-site-id]");
    if (markerEl) openSiteModal(markerEl.dataset.siteId);
  });

  // ── Hover tooltip ──
  svgEl.addEventListener("mousemove", (e) => {
    const markerEl = e.target.closest("[data-site-id]");
    if (!markerEl) { _mapHideTooltip(); return; }
    const entry = plot.find((p) => p.site.id === markerEl.dataset.siteId);
    if (!entry) { _mapHideTooltip(); return; }
    const sector = (window.appState.sectors || []).find((s) => s.id === entry.site.sector_id);
    _mapShowTooltip(entry.site, sector, entry.rawCoord, e);
  });
  svgEl.addEventListener("mouseleave", _mapHideTooltip);

  return wrapper;
}

function _mapUpdateScaleBar(fit, bar, text) {
  if (!bar || !text) return;
  const effectivePxPerMeter = fit.scale * _mapView.scale;
  const desiredMeters = 140 / effectivePxPerMeter;
  const niceMeters = _niceMeters(desiredMeters);
  bar.setAttribute("width", String(niceMeters * effectivePxPerMeter));
  text.textContent = _formatMeters(niceMeters);
}

// ── Main render ───────────────────────────────────────────────────────────────

function renderMapTab() {
  const container = document.getElementById("mapContent");
  if (!container) return;
  _mapHideTooltip();
  container.innerHTML = "";

  const sites = window.appState.sites || [];
  const parsed = sites.map((site) => ({ site, coord: parseUtmCoordinates(site.coordinates_utm) }));
  const placed = parsed.filter((p) => p.coord);
  const unplaced = parsed.filter((p) => !p.coord);
  const { bg, hiddenByChoice } = _mapResolveBackground();

  // Safety net: if a custom background was removed (falling back to the world
  // map default) while a placement was armed, world mode doesn't support
  // click-to-place — disarm rather than leave stale, non-functional UI state.
  if (_mapArmedSiteId && bg && bg.kind === "world") {
    _mapArmedSiteId = null;
    _mapArmedRefCoord = null;
  }

  container.appendChild(_mapBuildToolbar(sites, bg, hiddenByChoice));

  if (_mapArmedSiteId) {
    const site = sites.find((s) => s.id === _mapArmedSiteId);
    const hint = document.createElement("div");
    hint.className = "map-placement-hint";
    hint.innerHTML = `<i class="fa-solid fa-hand-pointer"></i> ${escapeHTML(t("map.placementHint", { name: site ? site.name : "" }))}`;
    container.appendChild(hint);
  }

  const zoneKeys = [...new Set(placed.map((p) => utmZoneKey(p.coord)))];
  if (zoneKeys.length > 1) {
    const banner = document.createElement("div");
    banner.className = "map-zone-warning";
    banner.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${escapeHTML(t("map.zoneMismatch", { zones: zoneKeys.join(", ") }))}`;
    container.appendChild(banner);
  }

  if (placed.length === 0 && !bg) {
    const empty = document.createElement("div");
    empty.className = "map-empty-state";
    empty.innerHTML = `
      <i class="fa-solid fa-map-location-dot"></i>
      <div class="map-empty-title">${escapeHTML(t("map.empty.title"))}</div>
      <div class="map-empty-hint">${escapeHTML(t("map.empty.hint"))}</div>
    `;
    container.appendChild(empty);
  } else {
    if (placed.length > 0) {
      const legend = _mapBuildLegend(placed);
      if (legend) container.appendChild(legend);
    }
    container.appendChild(_mapBuildCanvas(placed, bg));
  }

  if (unplaced.length > 0) {
    const canPlace = placed.length > 0 && !(bg && bg.kind === "world");
    container.appendChild(_mapBuildUnplacedPanel(unplaced, canPlace));
  }
}

window.renderMapTab = renderMapTab;

// ── Scoped styles (mirrors preferences.js's injectPrefStyles pattern) ────────

(function injectMapStyles() {
  if (document.getElementById("map-styles")) return;
  const style = document.createElement("style");
  style.id = "map-styles";
  style.textContent = `
    .map-toolbar {
      display: flex;
      align-items: center;
      gap: 0.6rem;
      flex-wrap: wrap;
      margin-bottom: 0.9rem;
    }
    .map-toolbar-select {
      padding: 0.35rem 0.6rem;
      border: 1px solid var(--gray-300);
      border-radius: var(--border-radius-sm);
      background: var(--gray-50);
      color: var(--gray-900);
      font-size: 0.85rem;
      max-width: 260px;
    }
    .map-toolbar-note {
      font-size: 0.8rem;
      color: var(--gray-500);
      font-style: italic;
    }
    .map-placement-hint {
      background: rgba(37,99,235,0.1);
      border: 1px solid var(--primary-color);
      color: var(--primary-color);
      border-radius: var(--border-radius-sm);
      padding: 0.5rem 0.85rem;
      font-size: 0.85rem;
      font-weight: 600;
      margin-bottom: 0.75rem;
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .map-zone-warning {
      background: rgba(217,119,6,0.1);
      border: 1px solid var(--warning-color);
      color: var(--warning-color);
      border-radius: var(--border-radius-sm);
      padding: 0.5rem 0.85rem;
      font-size: 0.82rem;
      font-weight: 600;
      margin-bottom: 0.75rem;
      display: flex;
      align-items: center;
      gap: 0.5rem;
    }
    .map-legend {
      display: flex;
      align-items: center;
      gap: 0.9rem;
      flex-wrap: wrap;
      margin-bottom: 0.6rem;
      font-size: 0.8rem;
      color: var(--gray-600);
    }
    .map-legend-title { font-weight: 700; color: var(--gray-500); text-transform: uppercase; font-size: 0.72rem; letter-spacing: 0.4px; }
    .map-legend-item { display: inline-flex; align-items: center; gap: 0.35rem; }
    .map-legend-swatch { width: 11px; height: 11px; border-radius: 50%; display: inline-block; }
    .map-svg-wrapper {
      height: min(62vh, 620px);
      min-height: 380px;
      border: 1px solid var(--gray-200);
      border-radius: var(--border-radius-sm);
      background: var(--gray-50);
      overflow: hidden;
      cursor: grab;
    }
    .map-svg-wrapper.map-placing { cursor: crosshair; }
    .map-svg-wrapper svg { display: block; user-select: none; }
    .map-grid-line { stroke: var(--gray-200); stroke-width: 1; }
    html.dark .map-grid-line { stroke: rgba(255,255,255,0.07); }
    .map-grid-dim { opacity: 0.35; }
    .map-marker-shape { stroke: var(--gray-50); stroke-width: 2; cursor: pointer; }
    .map-marker { cursor: pointer; }
    .map-marker-label {
      fill: var(--gray-700);
      font-size: 10.5px;
      font-weight: 600;
      pointer-events: none;
    }
    .map-north-arrow { color: var(--gray-500); }
    .map-scale-bar { color: var(--gray-600); }
    .map-hud-text { fill: currentColor; font-size: 11px; font-weight: 600; }
    .map-empty-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.5rem;
      padding: 3rem 1rem;
      border: 2px dashed var(--gray-200);
      border-radius: var(--border-radius-sm);
      color: var(--gray-500);
      background: var(--gray-50);
    }
    .map-empty-state i { font-size: 2rem; opacity: 0.5; }
    .map-empty-title { font-weight: 700; color: var(--gray-600); }
    .map-empty-hint { font-size: 0.85rem; max-width: 380px; text-align: center; }
    .map-unplaced-panel { margin-top: 1.25rem; }
    .map-unplaced-title { font-weight: 700; color: var(--gray-600); font-size: 0.85rem; margin-bottom: 0.5rem; }
    .map-unplaced-list { display: flex; flex-direction: column; gap: 0.4rem; }
    .map-unplaced-row {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 0.45rem 0.75rem;
      background: var(--gray-50);
      border: 1px solid var(--gray-200);
      border-radius: var(--border-radius-sm);
      font-size: 0.85rem;
    }
    .map-unplaced-name { font-weight: 600; color: var(--gray-900); }
    .map-unplaced-sector { color: var(--gray-500); font-size: 0.8rem; }
    .map-unplaced-badge {
      margin-inline-start: auto;
      font-size: 0.7rem;
      font-weight: 700;
      padding: 1px 8px;
      border-radius: 99px;
    }
    .map-badge-neutral { background: var(--gray-200); color: var(--gray-600); }
    .map-badge-warning { background: rgba(217,119,6,0.15); color: var(--warning-color); }
    .map-bg-instructions { font-size: 0.85rem; color: var(--gray-600); margin: 0 0 0.5rem; }
    #mapBgImgWrap { position: relative; display: inline-block; max-width: 100%; cursor: crosshair; line-height: 0; }
    #mapBgPreviewImg { max-width: 100%; max-height: 45vh; display: block; border-radius: var(--border-radius-sm); border: 1px solid var(--gray-200); }
    .map-bg-pin {
      position: absolute;
      transform: translate(-50%, -50%);
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: var(--primary-color);
      color: white;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 0.75rem;
      font-weight: 700;
      border: 2px solid white;
      box-shadow: 0 1px 4px rgba(0,0,0,0.4);
      pointer-events: none;
    }
    .map-bg-point-form {
      display: flex;
      align-items: center;
      gap: 0.6rem;
      flex-wrap: wrap;
      margin-top: 0.6rem;
      padding: 0.5rem 0.75rem;
      background: var(--gray-50);
      border: 1px solid var(--gray-200);
      border-radius: var(--border-radius-sm);
    }
    .map-bg-point-form select,
    .map-bg-point-form .map-bg-point-manual {
      padding: 0.3rem 0.5rem;
      border: 1px solid var(--gray-300);
      border-radius: var(--border-radius-sm);
      background: var(--gray-50);
      color: var(--gray-900);
      font-size: 0.82rem;
    }
    .map-bg-point-form .map-bg-point-manual:disabled { opacity: 0.5; }
    .map-bg-point-status { margin-inline-start: auto; font-size: 1rem; }
  `;
  document.head.appendChild(style);
})();
