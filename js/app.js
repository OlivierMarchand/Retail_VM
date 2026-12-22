import { SCENES, DEMO_VISUALS } from "./scenes.js";
import { warpImageToQuad, isPointInQuad } from "./perspective.js";
import { generateCampaignPDF } from "./pdf-export.js";

// Clone helper for corner arrays
const cloneCorners = (corners) => corners.map((c) => ({ x: c.x, y: c.y }));

// Build initial runtime state from SCENES catalog
function createZoneState(zoneDef) {
  return {
    id: zoneDef.id,
    label: zoneDef.label,
    format: zoneDef.format,
    orientation: zoneDef.orientation || "landscape",
    defaultCorners: cloneCorners(zoneDef.corners),
    corners: cloneCorners(zoneDef.corners),
    image: null,
    imageSrc: null,
    fileName: "",
    demoIndex: -1,
    zoom: 100,
    panX: 0,
    panY: 0,
    brightness: 100,
    supportMode: zoneDef.defaultSupport || "neutral",
  };
}

function createSceneState(sceneDef, isCustom = false) {
  return {
    id: sceneDef.id,
    name: sceneDef.name,
    badge: sceneDef.badge,
    imageSrc: sceneDef.image,
    image: null,
    description: sceneDef.description || "",
    isCustom,
    zones: sceneDef.zones.map(createZoneState),
    activeZoneIndex: 0,
  };
}

const state = {
  scenes: SCENES.map((s) => createSceneState(s, false)),
  activeSceneId: SCENES[0].id,
  showZones: true,
  editCorners: false,
  draggingCorner: null, // { zoneIndex, cornerIndex, pointerId }
  hoveredCorner: null,
  hoveredZoneIndex: -1,
};

const imageCache = new Map();

function loadImage(src) {
  if (imageCache.has(src)) {
    return imageCache.get(src);
  }
  const promise = new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Impossible de charger l'image : ${src}`));
    img.src = src;
  });
  imageCache.set(src, promise);
  return promise;
}

// DOM references
const els = {
  sceneStrip: document.getElementById("sceneStrip"),
  activeSceneBadge: document.getElementById("activeSceneBadge"),
  importStoreBtn: document.getElementById("importStoreBtn"),
  importStoreInput: document.getElementById("importStoreInput"),
  stageViewport: document.getElementById("stageViewport"),
  stageCanvas: document.getElementById("stageCanvas"),
  dropOverlay: document.getElementById("dropOverlay"),
  dropOverlayTarget: document.getElementById("dropOverlayTarget"),
  loadingOverlay: document.getElementById("loadingOverlay"),
  showZonesToggle: document.getElementById("showZonesToggle"),
  stageMeta: document.getElementById("stageMeta"),
  stageFootnote: document.querySelector(".stage-footnote"),
  slotButtons: document.getElementById("slotButtons"),
  removeZoneBtn: document.getElementById("removeZoneBtn"),
  zoneTitle: document.getElementById("zoneTitle"),
  zoneSubtitle: document.getElementById("zoneSubtitle"),
  editCornersBtn: document.getElementById("editCornersBtn"),
  resetCornersBtn: document.getElementById("resetCornersBtn"),
  visualFileInput: document.getElementById("visualFileInput"),
  fileNameLabel: document.getElementById("fileNameLabel"),
  visualStatusLabel: document.getElementById("visualStatusLabel"),
  demoVisualBtn: document.getElementById("demoVisualBtn"),
  removeVisualBtn: document.getElementById("removeVisualBtn"),
  zoomSlider: document.getElementById("zoomSlider"),
  zoomValue: document.getElementById("zoomValue"),
  panXSlider: document.getElementById("panXSlider"),
  panXValue: document.getElementById("panXValue"),
  panYSlider: document.getElementById("panYSlider"),
  panYValue: document.getElementById("panYValue"),
  brightnessSlider: document.getElementById("brightnessSlider"),
  brightnessValue: document.getElementById("brightnessValue"),
  supportModeSelect: document.getElementById("supportModeSelect"),
  exportBtn: document.getElementById("exportBtn"),
  exportPdfBtn: document.getElementById("exportPdfBtn"),
  footerSummary: document.getElementById("footerSummary"),
  pdfModal: document.getElementById("pdfModal"),
  closePdfModalBtn: document.getElementById("closePdfModalBtn"),
  cancelPdfExportBtn: document.getElementById("cancelPdfExportBtn"),
  confirmPdfExportBtn: document.getElementById("confirmPdfExportBtn"),
  pdfTitleInput: document.getElementById("pdfTitleInput"),
  pdfSubtitleInput: document.getElementById("pdfSubtitleInput"),
  pdfSceneList: document.getElementById("pdfSceneList"),
  pdfIncludeCover: document.getElementById("pdfIncludeCover"),
  pdfIncludeMarkers: document.getElementById("pdfIncludeMarkers"),
  pdfErrorMsg: document.getElementById("pdfErrorMsg"),
};

const ctx = els.stageCanvas.getContext("2d");

// Reusable offscreen canvas holding the clean composited scene for the magnifying loupe
const loupeSnapshotCanvas = document.createElement("canvas");
const loupeSnapshotCtx = loupeSnapshotCanvas.getContext("2d");

function drawPrecisionLoupe(targetCtx, sourceCanvas, quad, cornerIndex, w, h, scaleFactor) {
  const cornerLabels = ["HG", "HD", "BD", "BG"];
  const zoom = 3.5;
  const pt = quad[cornerIndex];
  const radius = Math.round(Math.max(66, Math.min(115, 86 * scaleFactor)));
  const margin = 16 * scaleFactor;
  const offsetDist = radius + 34 * scaleFactor;

  // Smart positioning: prefer opposite/open side away from the corner, clamp cleanly inside canvas
  let lx = pt.x + (cornerIndex === 0 || cornerIndex === 3 ? offsetDist : -offsetDist);
  let ly = pt.y + (cornerIndex === 0 || cornerIndex === 1 ? -offsetDist * 0.45 : offsetDist * 0.45);

  if (lx + radius + margin > w) lx = pt.x - offsetDist;
  if (lx - radius - margin < 0) lx = pt.x + offsetDist;
  if (ly - radius - margin < 0) ly = pt.y + offsetDist * 0.85;
  if (ly + radius + margin > h) ly = pt.y - offsetDist * 0.85;

  lx = Math.max(radius + margin, Math.min(w - radius - margin, lx));
  ly = Math.max(radius + margin, Math.min(h - radius - margin, ly));

  // Source rectangle in native pixels centered on exact corner point
  const srcHalf = radius / zoom;
  const sx = pt.x - srcHalf;
  const sy = pt.y - srcHalf;
  const sSize = srcHalf * 2;

  // Draw connector hairline from corner to loupe edge
  const dx = lx - pt.x;
  const dy = ly - pt.y;
  const dist = Math.hypot(dx, dy) || 1;
  if (dist > radius + 14 * scaleFactor) {
    targetCtx.save();
    targetCtx.beginPath();
    targetCtx.moveTo(pt.x + (dx / dist) * (12 * scaleFactor), pt.y + (dy / dist) * (12 * scaleFactor));
    targetCtx.lineTo(lx - (dx / dist) * radius, ly - (dy / dist) * radius);
    targetCtx.strokeStyle = "rgba(255, 255, 255, 0.85)";
    targetCtx.lineWidth = 2.6 * scaleFactor;
    targetCtx.stroke();
    targetCtx.strokeStyle = "rgba(143, 29, 56, 0.8)";
    targetCtx.lineWidth = 1.2 * scaleFactor;
    targetCtx.stroke();
    targetCtx.restore();
  }

  // Drop shadow behind loupe ring
  targetCtx.save();
  targetCtx.shadowColor = "rgba(0, 0, 0, 0.28)";
  targetCtx.shadowBlur = 18 * scaleFactor;
  targetCtx.shadowOffsetY = 6 * scaleFactor;
  targetCtx.beginPath();
  targetCtx.arc(lx, ly, radius, 0, Math.PI * 2);
  targetCtx.fillStyle = "#161616";
  targetCtx.fill();
  targetCtx.restore();

  // Magnified content inside clipped circle
  targetCtx.save();
  targetCtx.beginPath();
  targetCtx.arc(lx, ly, radius, 0, Math.PI * 2);
  targetCtx.clip();

  // Subtle neutral backdrop if corner is close to image border
  targetCtx.fillStyle = "#222224";
  targetCtx.fillRect(lx - radius, ly - radius, radius * 2, radius * 2);

  // Draw magnified clean scene + warped visual (handle/badge do not obscure corner pixel)
  targetCtx.imageSmoothingEnabled = true;
  targetCtx.imageSmoothingQuality = "high";
  targetCtx.drawImage(sourceCanvas, sx, sy, sSize, sSize, lx - radius, ly - radius, radius * 2, radius * 2);

  // Draw the two converging quad edges meeting at the center of the loupe
  const prevPt = quad[(cornerIndex + 3) % 4];
  const nextPt = quad[(cornerIndex + 1) % 4];
  const toLoupe = (p) => ({
    x: lx + (p.x - pt.x) * zoom,
    y: ly + (p.y - pt.y) * zoom,
  });
  const lpPrev = toLoupe(prevPt);
  const lpNext = toLoupe(nextPt);

  targetCtx.beginPath();
  targetCtx.moveTo(lpPrev.x, lpPrev.y);
  targetCtx.lineTo(lx, ly);
  targetCtx.lineTo(lpNext.x, lpNext.y);
  targetCtx.strokeStyle = "rgba(255, 255, 255, 0.65)";
  targetCtx.lineWidth = 3.0;
  targetCtx.stroke();
  targetCtx.strokeStyle = "#8f1d38";
  targetCtx.lineWidth = 1.6;
  targetCtx.stroke();

  // Precision crosshair with open center gap around the exact corner pixel
  const gap = 5 * scaleFactor;
  const arm = 18 * scaleFactor;
  targetCtx.beginPath();
  targetCtx.moveTo(lx - arm, ly);
  targetCtx.lineTo(lx - gap, ly);
  targetCtx.moveTo(lx + gap, ly);
  targetCtx.lineTo(lx + arm, ly);
  targetCtx.moveTo(lx, ly - arm);
  targetCtx.lineTo(lx, ly - gap);
  targetCtx.moveTo(lx, ly + gap);
  targetCtx.lineTo(lx, ly + arm);
  targetCtx.strokeStyle = "rgba(255, 255, 255, 0.9)";
  targetCtx.lineWidth = 2.8;
  targetCtx.stroke();
  targetCtx.strokeStyle = "#161616";
  targetCtx.lineWidth = 1.2;
  targetCtx.stroke();

  // Exact center dot
  targetCtx.beginPath();
  targetCtx.arc(lx, ly, 1.8, 0, Math.PI * 2);
  targetCtx.fillStyle = "#8f1d38";
  targetCtx.fill();

  // Bottom dark pill label inside the loupe
  const labelText = `${cornerLabels[cornerIndex]} · ×3.5`;
  const fontSize = Math.round(10.5 * scaleFactor);
  targetCtx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
  const tw = targetCtx.measureText(labelText).width;
  const pw = tw + 14 * scaleFactor;
  const ph = fontSize + 8 * scaleFactor;
  const px = lx - pw * 0.5;
  const py = ly + radius - ph - 10 * scaleFactor;

  targetCtx.fillStyle = "rgba(17, 17, 17, 0.82)";
  targetCtx.beginPath();
  targetCtx.roundRect(px, py, pw, ph, ph * 0.5);
  targetCtx.fill();

  targetCtx.fillStyle = "#ffffff";
  targetCtx.textAlign = "center";
  targetCtx.textBaseline = "middle";
  targetCtx.fillText(labelText, lx, py + ph * 0.5 + 0.5);

  targetCtx.restore();

  // Crisp outer rings
  targetCtx.save();
  targetCtx.beginPath();
  targetCtx.arc(lx, ly, radius, 0, Math.PI * 2);
  targetCtx.strokeStyle = "#ffffff";
  targetCtx.lineWidth = 4 * scaleFactor;
  targetCtx.stroke();

  targetCtx.beginPath();
  targetCtx.arc(lx, ly, radius + 2 * scaleFactor, 0, Math.PI * 2);
  targetCtx.strokeStyle = "#8f1d38";
  targetCtx.lineWidth = 1.4 * scaleFactor;
  targetCtx.stroke();
  targetCtx.restore();
}

function getActiveScene() {
  return state.scenes.find((s) => s.id === state.activeSceneId) || state.scenes[0];
}

function getActiveZone() {
  const scene = getActiveScene();
  return scene.zones[scene.activeZoneIndex] || scene.zones[0];
}

function toPixelQuad(corners, w, h) {
  return corners.map((c) => ({ x: c.x * w, y: c.y * h }));
}

function cornersDiffer(a, b) {
  for (let i = 0; i < 4; i++) {
    if (Math.abs(a[i].x - b[i].x) > 0.0005 || Math.abs(a[i].y - b[i].y) > 0.0005) {
      return true;
    }
  }
  return false;
}

// Rendering
let rafId = null;

function requestRender() {
  if (rafId !== null) return;
  rafId = requestAnimationFrame(() => {
    rafId = null;
    renderStage(ctx, getActiveScene(), { showOverlays: state.showZones });
  });
}

function renderStage(targetCtx, scene, { showOverlays = true } = {}) {
  const bg = scene.image;
  if (!bg) return;

  const w = bg.naturalWidth;
  const h = bg.naturalHeight;
  const canvas = targetCtx.canvas;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  targetCtx.clearRect(0, 0, w, h);
  targetCtx.drawImage(bg, 0, 0, w, h);

  // Render every zone that has an uploaded/demo visual
  for (let i = 0; i < scene.zones.length; i++) {
    const zone = scene.zones[i];
    if (!zone.image) continue;
    const quad = toPixelQuad(zone.corners, w, h);
    warpImageToQuad(
      targetCtx,
      zone.image,
      quad,
      {
        zoom: zone.zoom,
        panX: zone.panX,
        panY: zone.panY,
        brightness: zone.brightness,
        supportMode: zone.supportMode,
      },
      w,
      h
    );
  }

  if (!showOverlays) return;

  // Capture clean composited frame before drawing overlays when loupe is active
  const loupeTarget =
    state.editCorners ? (state.draggingCorner || state.hoveredCorner) : null;
  if (loupeTarget) {
    if (loupeSnapshotCanvas.width !== w || loupeSnapshotCanvas.height !== h) {
      loupeSnapshotCanvas.width = w;
      loupeSnapshotCanvas.height = h;
    }
    loupeSnapshotCtx.clearRect(0, 0, w, h);
    loupeSnapshotCtx.drawImage(canvas, 0, 0);
  }

  // Draw crisp zone overlays & numbered badges
  const scaleFactor = Math.max(0.7, Math.min(2.2, w / 1200));
  const strokeW = 2.0 * scaleFactor;
  const badgeRadius = 15 * scaleFactor;

  for (let i = 0; i < scene.zones.length; i++) {
    const zone = scene.zones[i];
    const isActive = i === scene.activeZoneIndex;
    const isHovered = i === state.hoveredZoneIndex;
    const quad = toPixelQuad(zone.corners, w, h);

    // Subtle fill highlight on hover or active edit
    targetCtx.save();
    targetCtx.beginPath();
    targetCtx.moveTo(quad[0].x, quad[0].y);
    targetCtx.lineTo(quad[1].x, quad[1].y);
    targetCtx.lineTo(quad[2].x, quad[2].y);
    targetCtx.lineTo(quad[3].x, quad[3].y);
    targetCtx.closePath();

    if (isActive && state.editCorners) {
      targetCtx.fillStyle = "rgba(143, 29, 56, 0.10)";
      targetCtx.fill();
    } else if (isHovered && !isActive) {
      targetCtx.fillStyle = "rgba(143, 29, 56, 0.06)";
      targetCtx.fill();
    }

    targetCtx.lineWidth = isActive ? strokeW * 1.25 : strokeW * 0.9;
    if (isActive) {
      targetCtx.strokeStyle = "rgba(143, 29, 56, 0.92)";
    } else {
      targetCtx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      targetCtx.stroke();
      targetCtx.strokeStyle = "rgba(22, 22, 24, 0.55)";
      targetCtx.lineWidth = strokeW * 0.55;
    }
    targetCtx.stroke();
    targetCtx.restore();

    // Numbered badge: move gently to centroid while editing 4 corners so HG handle is never obstructed
    let bx;
    let by;
    const isEditingActive = isActive && state.editCorners;
    if (isEditingActive) {
      bx = (quad[0].x + quad[1].x + quad[2].x + quad[3].x) * 0.25;
      by = (quad[0].y + quad[1].y + quad[2].y + quad[3].y) * 0.25;
    } else {
      const diagX = quad[2].x - quad[0].x;
      const diagY = quad[2].y - quad[0].y;
      const diagLen = Math.hypot(diagX, diagY) || 1;
      const inset = Math.min(badgeRadius * 1.55, diagLen * 0.28);
      bx = quad[0].x + (diagX / diagLen) * inset;
      by = quad[0].y + (diagY / diagLen) * inset;
    }

    targetCtx.save();
    if (isEditingActive) {
      targetCtx.globalAlpha = 0.5;
    }
    targetCtx.beginPath();
    targetCtx.arc(bx, by, badgeRadius, 0, Math.PI * 2);
    targetCtx.fillStyle = isActive ? "#8f1d38" : "rgba(28, 28, 30, 0.88)";
    targetCtx.fill();
    targetCtx.lineWidth = 1.8 * scaleFactor;
    targetCtx.strokeStyle = "#ffffff";
    targetCtx.stroke();

    targetCtx.fillStyle = "#ffffff";
    targetCtx.font = `600 ${Math.round(13.5 * scaleFactor)}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
    targetCtx.textAlign = "center";
    targetCtx.textBaseline = "middle";
    targetCtx.fillText(String(i + 1), bx, by + 0.5 * scaleFactor);
    targetCtx.restore();

    // Draggable 4-corner handles when editing active zone
    if (isEditingActive) {
      const handleRadius = 8.5 * scaleFactor;
      const cornerLabels = ["HG", "HD", "BD", "BG"];
      for (let c = 0; c < 4; c++) {
        const pt = quad[c];
        const isDragging =
          state.draggingCorner &&
          state.draggingCorner.zoneIndex === i &&
          state.draggingCorner.cornerIndex === c;
        const isHandleHover =
          state.hoveredCorner &&
          state.hoveredCorner.zoneIndex === i &&
          state.hoveredCorner.cornerIndex === c;

        targetCtx.save();
        targetCtx.beginPath();
        targetCtx.arc(pt.x, pt.y, isDragging || isHandleHover ? handleRadius * 1.2 : handleRadius, 0, Math.PI * 2);
        targetCtx.fillStyle = isDragging ? "#8f1d38" : "#ffffff";
        targetCtx.fill();
        targetCtx.lineWidth = 2.4 * scaleFactor;
        targetCtx.strokeStyle = "#8f1d38";
        targetCtx.stroke();

        // Tiny inner dot
        targetCtx.beginPath();
        targetCtx.arc(pt.x, pt.y, 2.2 * scaleFactor, 0, Math.PI * 2);
        targetCtx.fillStyle = isDragging ? "#ffffff" : "#8f1d38";
        targetCtx.fill();

        // Readable pill label next to handle
        const fontSize = Math.round(9.5 * scaleFactor);
        targetCtx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", sans-serif`;
        const lbl = cornerLabels[c];
        const lw = targetCtx.measureText(lbl).width;
        const pw = lw + 8 * scaleFactor;
        const ph = fontSize + 5 * scaleFactor;
        const isLeft = c === 0 || c === 3;
        const isTop = c === 0 || c === 1;
        const px = isLeft
          ? pt.x - handleRadius - 6 * scaleFactor - pw
          : pt.x + handleRadius + 6 * scaleFactor;
        const py = isTop
          ? pt.y - ph * 0.5 - 2 * scaleFactor
          : pt.y - ph * 0.5 + 2 * scaleFactor;

        targetCtx.fillStyle = "rgba(255, 255, 255, 0.9)";
        targetCtx.beginPath();
        targetCtx.roundRect(px, py, pw, ph, 3 * scaleFactor);
        targetCtx.fill();
        targetCtx.strokeStyle = "rgba(17, 17, 17, 0.14)";
        targetCtx.lineWidth = 1;
        targetCtx.stroke();

        targetCtx.fillStyle = "#161616";
        targetCtx.textAlign = "center";
        targetCtx.textBaseline = "middle";
        targetCtx.fillText(lbl, px + pw * 0.5, py + ph * 0.5 + 0.5);
        targetCtx.restore();
      }
    }
  }

  // Render magnifying loupe on top of everything when hovering/dragging a corner
  if (loupeTarget) {
    const targetZone = scene.zones[loupeTarget.zoneIndex];
    if (targetZone) {
      const targetQuad = toPixelQuad(targetZone.corners, w, h);
      drawPrecisionLoupe(
        targetCtx,
        loupeSnapshotCanvas,
        targetQuad,
        loupeTarget.cornerIndex,
        w,
        h,
        scaleFactor
      );
    }
  }
}

// UI Sync
function renderSceneStrip() {
  els.sceneStrip.innerHTML = "";
  for (const scene of state.scenes) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "scene-card" + (scene.id === state.activeSceneId ? " is-active" : "");
    card.setAttribute("aria-pressed", scene.id === state.activeSceneId ? "true" : "false");

    const countLabel =
      scene.zones.length > 1
        ? `${scene.zones.length} emplacements`
        : `${scene.zones.length} emplacement`;

    card.innerHTML = `
      <div class="scene-thumb-wrap">
        <img src="${scene.imageSrc}" alt="${scene.name}" loading="lazy" />
      </div>
      <div class="scene-card-title">${scene.name}</div>
      <div class="scene-card-meta">${countLabel}</div>
    `;

    card.addEventListener("click", () => {
      if (scene.id !== state.activeSceneId) {
        switchScene(scene.id);
      }
    });
    els.sceneStrip.appendChild(card);
  }
}

function renderSlotButtons() {
  const scene = getActiveScene();
  els.slotButtons.innerHTML = "";

  scene.zones.forEach((zone, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className =
      "slot-btn" +
      (idx === scene.activeZoneIndex ? " is-active" : "") +
      (zone.image ? " has-visual" : "");
    btn.textContent = String(idx + 1);
    btn.title = zone.label;
    btn.addEventListener("click", () => {
      scene.activeZoneIndex = idx;
      syncInspector();
      requestRender();
    });
    els.slotButtons.appendChild(btn);
  });

  if (scene.isCustom) {
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "slot-btn slot-add";
    addBtn.textContent = "+";
    addBtn.title = "Ajouter une zone d'affichage";
    addBtn.addEventListener("click", addCustomZone);
    els.slotButtons.appendChild(addBtn);
  }

  els.removeZoneBtn.hidden = !(scene.isCustom && scene.zones.length > 1);
}

function syncInspector() {
  const scene = getActiveScene();
  const zone = getActiveZone();

  els.activeSceneBadge.textContent = scene.badge;
  renderSlotButtons();

  els.zoneTitle.textContent = zone.label;
  els.zoneSubtitle.textContent = zone.format;

  els.editCornersBtn.classList.toggle("is-active", state.editCorners);
  els.editCornersBtn.textContent = state.editCorners
    ? "Terminer l'ajustement des coins"
    : "Ajuster les 4 coins de la zone";

  const modified = cornersDiffer(zone.corners, zone.defaultCorners);
  els.resetCornersBtn.hidden = !(state.editCorners || modified);

  if (zone.image) {
    els.fileNameLabel.textContent = zone.fileName || "Visuel importé";
    els.visualStatusLabel.textContent = `Visuel appliqué sur ${zone.label.split("—")[0].trim()}`;
    els.removeVisualBtn.disabled = false;
  } else {
    els.fileNameLabel.textContent = "Aucun fichier choisi";
    els.visualStatusLabel.textContent = "Visuel original de la boutique";
    els.removeVisualBtn.disabled = true;
  }

  els.zoomSlider.value = String(zone.zoom);
  els.zoomValue.textContent = `${zone.zoom} %`;
  els.panXSlider.value = String(zone.panX);
  els.panXValue.textContent = String(zone.panX);
  els.panYSlider.value = String(zone.panY);
  els.panYValue.textContent = String(zone.panY);
  els.brightnessSlider.value = String(zone.brightness);
  els.brightnessValue.textContent = `${zone.brightness} %`;
  els.supportModeSelect.value = zone.supportMode;

  const zoneWord = scene.zones.length > 1 ? "zones" : "zone";
  const empWord = scene.zones.length > 1 ? "emplacements" : "emplacement";
  const dims = scene.image ? `${scene.image.naturalWidth} × ${scene.image.naturalHeight} px` : "— × — px";
  els.stageMeta.textContent = `Contours lissés · ${scene.zones.length} ${zoneWord} · Export ${dims}`;
  els.footerSummary.textContent = `${scene.name} — ${scene.zones.length} ${empWord}.`;
  if (scene.description) {
    els.stageFootnote.textContent = scene.description;
  }

  els.stageCanvas.classList.toggle("mode-edit", state.editCorners);
}

// Actions
async function switchScene(sceneId) {
  state.activeSceneId = sceneId;
  state.editCorners = false;
  state.draggingCorner = null;
  state.hoveredCorner = null;
  state.hoveredZoneIndex = -1;

  renderSceneStrip();
  const scene = getActiveScene();

  if (!scene.image) {
    els.loadingOverlay.classList.add("is-visible");
    try {
      scene.image = await loadImage(scene.imageSrc);
    } catch (err) {
      console.error(err);
    } finally {
      els.loadingOverlay.classList.remove("is-visible");
    }
  }

  syncInspector();
  requestRender();
}

function addCustomZone() {
  const scene = getActiveScene();
  const nextNum = scene.zones.length + 1;
  const padded = String(nextNum).padStart(2, "0");
  const offset = ((nextNum - 1) % 4) * 0.04;
  const newZone = createZoneState({
    id: Date.now(),
    label: `${padded} — Zone personnalisée`,
    format: "Format libre · cadrage ajustable",
    orientation: "landscape",
    defaultSupport: "neutral",
    corners: [
      { x: Math.min(0.75, 0.30 + offset), y: Math.min(0.70, 0.28 + offset * 0.5) },
      { x: Math.min(0.92, 0.56 + offset), y: Math.min(0.70, 0.28 + offset * 0.5) },
      { x: Math.min(0.92, 0.56 + offset), y: Math.min(0.90, 0.58 + offset * 0.5) },
      { x: Math.min(0.75, 0.30 + offset), y: Math.min(0.90, 0.58 + offset * 0.5) },
    ],
  });
  scene.zones.push(newZone);
  scene.activeZoneIndex = scene.zones.length - 1;
  state.editCorners = true;
  renderSceneStrip();
  syncInspector();
  requestRender();
}

function removeActiveCustomZone() {
  const scene = getActiveScene();
  if (!scene.isCustom || scene.zones.length <= 1) return;
  scene.zones.splice(scene.activeZoneIndex, 1);
  // Renumber labels cleanly
  scene.zones.forEach((z, idx) => {
    const padded = String(idx + 1).padStart(2, "0");
    z.label = z.label.replace(/^\d+/, padded);
  });
  scene.activeZoneIndex = Math.max(0, scene.activeZoneIndex - 1);
  renderSceneStrip();
  syncInspector();
  requestRender();
}

async function applyVisualFile(file, zoneIndexOverride = null) {
  if (!file || !file.type.startsWith("image/")) return;
  const scene = getActiveScene();
  const idx = zoneIndexOverride !== null ? zoneIndexOverride : scene.activeZoneIndex;
  const zone = scene.zones[idx];
  if (!zone) return;

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    if (zone.imageSrc && zone.imageSrc.startsWith("blob:")) {
      URL.revokeObjectURL(zone.imageSrc);
      imageCache.delete(zone.imageSrc);
    }
    zone.image = img;
    zone.imageSrc = objectUrl;
    zone.fileName = file.name;
    zone.demoIndex = -1;
    scene.activeZoneIndex = idx;
    syncInspector();
    requestRender();
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    console.error(err);
  }
}

async function applyDemoVisual() {
  const zone = getActiveZone();
  // Smartly pick an orientation-matched demo on first click, then cycle
  let nextIdx;
  if (zone.demoIndex === -1) {
    const preferred = DEMO_VISUALS.findIndex((d) => d.orientation === zone.orientation);
    nextIdx = preferred >= 0 ? preferred : 0;
  } else {
    nextIdx = (zone.demoIndex + 1) % DEMO_VISUALS.length;
  }

  const demo = DEMO_VISUALS[nextIdx];
  try {
    const img = await loadImage(demo.src);
    if (zone.imageSrc && zone.imageSrc.startsWith("blob:")) {
      URL.revokeObjectURL(zone.imageSrc);
      imageCache.delete(zone.imageSrc);
    }
    zone.image = img;
    zone.imageSrc = demo.src;
    zone.fileName = demo.name;
    zone.demoIndex = nextIdx;
    syncInspector();
    requestRender();
  } catch (err) {
    console.error(err);
  }
}

function removeVisual() {
  const zone = getActiveZone();
  if (zone.imageSrc && zone.imageSrc.startsWith("blob:")) {
    URL.revokeObjectURL(zone.imageSrc);
    imageCache.delete(zone.imageSrc);
  }
  zone.image = null;
  zone.imageSrc = null;
  zone.fileName = "";
  zone.demoIndex = -1;
  els.visualFileInput.value = "";
  syncInspector();
  requestRender();
}

async function handleImportStore(file) {
  if (!file || !file.type.startsWith("image/")) return;
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    const cleanName = file.name.replace(/\.[^.]+$/, "").slice(0, 28) || "Magasin importé";
    const sceneDef = {
      id: `custom-${Date.now()}`,
      name: cleanName,
      badge: cleanName.toUpperCase(),
      image: objectUrl,
      description: "Magasin importé localement. Utilisez « Ajuster les 4 coins de la zone » pour aligner votre support, et « + » pour ajouter d'autres zones.",
      zones: [
        {
          id: 1,
          label: "01 — Zone principale",
          format: "Format libre · cadrage ajustable",
          orientation: img.naturalWidth >= img.naturalHeight ? "landscape" : "portrait",
          defaultSupport: "neutral",
          corners: [
            { x: 0.30, y: 0.25 },
            { x: 0.70, y: 0.25 },
            { x: 0.70, y: 0.72 },
            { x: 0.30, y: 0.72 },
          ],
        },
      ],
    };
    const newScene = createSceneState(sceneDef, true);
    newScene.image = img;
    state.scenes.push(newScene);
    state.activeSceneId = newScene.id;
    state.editCorners = true;
    renderSceneStrip();
    syncInspector();
    requestRender();
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    console.error(err);
  }
}

function exportCompositionPNG() {
  const scene = getActiveScene();
  if (!scene.image) return;

  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = scene.image.naturalWidth;
  exportCanvas.height = scene.image.naturalHeight;
  const exportCtx = exportCanvas.getContext("2d");

  renderStage(exportCtx, scene, { showOverlays: false });

  exportCanvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug = scene.id.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
    a.href = url;
    a.download = `campagne-${slug}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}

// Canvas coordinate mapping
function getCanvasPoint(event) {
  const rect = els.stageCanvas.getBoundingClientRect();
  const scaleX = els.stageCanvas.width / Math.max(1, rect.width);
  const scaleY = els.stageCanvas.height / Math.max(1, rect.height);
  return {
    x: (event.clientX - rect.left) * scaleX,
    y: (event.clientY - rect.top) * scaleY,
  };
}

function findCornerHit(px, py) {
  if (!state.editCorners) return null;
  const scene = getActiveScene();
  const zone = scene.zones[scene.activeZoneIndex];
  const w = els.stageCanvas.width;
  const h = els.stageCanvas.height;
  const quad = toPixelQuad(zone.corners, w, h);
  const hitRadius = Math.max(16, (w / 1200) * 18);

  for (let c = 0; c < 4; c++) {
    if (Math.hypot(px - quad[c].x, py - quad[c].y) <= hitRadius) {
      return { zoneIndex: scene.activeZoneIndex, cornerIndex: c };
    }
  }
  return null;
}

function findZoneHit(px, py) {
  const scene = getActiveScene();
  const w = els.stageCanvas.width;
  const h = els.stageCanvas.height;
  // Check active zone last or top-most; iterate reversed for intuitive overlap selection
  for (let i = scene.zones.length - 1; i >= 0; i--) {
    const quad = toPixelQuad(scene.zones[i].corners, w, h);
    if (isPointInQuad(px, py, quad)) {
      return i;
    }
  }
  return -1;
}

// Wire events
els.showZonesToggle.addEventListener("change", (e) => {
  state.showZones = e.target.checked;
  if (!state.showZones && state.editCorners) {
    state.editCorners = false;
    syncInspector();
  }
  requestRender();
});

els.editCornersBtn.addEventListener("click", () => {
  state.editCorners = !state.editCorners;
  if (state.editCorners && !state.showZones) {
    state.showZones = true;
    els.showZonesToggle.checked = true;
  }
  syncInspector();
  requestRender();
});

els.resetCornersBtn.addEventListener("click", () => {
  const zone = getActiveZone();
  zone.corners = cloneCorners(zone.defaultCorners);
  syncInspector();
  requestRender();
});

els.removeZoneBtn.addEventListener("click", removeActiveCustomZone);

els.visualFileInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (file) applyVisualFile(file);
});

els.demoVisualBtn.addEventListener("click", applyDemoVisual);
els.removeVisualBtn.addEventListener("click", removeVisual);

els.importStoreBtn.addEventListener("click", () => els.importStoreInput.click());
els.importStoreInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (file) handleImportStore(file);
  e.target.value = "";
});

// Sliders & select
els.zoomSlider.addEventListener("input", (e) => {
  const zone = getActiveZone();
  zone.zoom = Number(e.target.value);
  els.zoomValue.textContent = `${zone.zoom} %`;
  requestRender();
});

els.panXSlider.addEventListener("input", (e) => {
  const zone = getActiveZone();
  zone.panX = Number(e.target.value);
  els.panXValue.textContent = String(zone.panX);
  requestRender();
});

els.panYSlider.addEventListener("input", (e) => {
  const zone = getActiveZone();
  zone.panY = Number(e.target.value);
  els.panYValue.textContent = String(zone.panY);
  requestRender();
});

els.brightnessSlider.addEventListener("input", (e) => {
  const zone = getActiveZone();
  zone.brightness = Number(e.target.value);
  els.brightnessValue.textContent = `${zone.brightness} %`;
  requestRender();
});

els.supportModeSelect.addEventListener("change", (e) => {
  const zone = getActiveZone();
  zone.supportMode = e.target.value;
  requestRender();
});

els.exportBtn.addEventListener("click", exportCompositionPNG);

// PDF Export Modal logic
function openPdfModal() {
  els.pdfErrorMsg.hidden = true;
  els.pdfErrorMsg.textContent = "";
  els.pdfSceneList.innerHTML = "";

  const anyHasVisuals = state.scenes.some((s) => s.zones.some((z) => Boolean(z.image)));

  state.scenes.forEach((scene) => {
    const applied = scene.zones.filter((z) => Boolean(z.image)).length;
    const isChecked = anyHasVisuals ? applied > 0 : true;

    const row = document.createElement("label");
    row.className = "pdf-scene-row";
    row.innerHTML = `
      <span class="pdf-scene-row-left">
        <input type="checkbox" data-scene-id="${scene.id}" ${isChecked ? "checked" : ""} />
        <span>${scene.name}</span>
      </span>
      <span class="pdf-scene-pill ${applied > 0 ? "has-visuals" : ""}">
        ${applied} / ${scene.zones.length} visuel${scene.zones.length > 1 ? "s" : ""}
      </span>
    `;
    els.pdfSceneList.appendChild(row);
  });

  els.pdfModal.hidden = false;
  els.pdfTitleInput.focus();
}

function closePdfModal() {
  els.pdfModal.hidden = true;
}

async function handleConfirmPdfExport() {
  const checkedIds = Array.from(
    els.pdfSceneList.querySelectorAll('input[type="checkbox"]:checked')
  ).map((input) => input.getAttribute("data-scene-id"));

  const selectedScenes = state.scenes.filter((s) => checkedIds.includes(s.id));
  if (selectedScenes.length === 0) {
    els.pdfErrorMsg.textContent = "Sélectionnez au moins un décor à inclure dans le dossier PDF.";
    els.pdfErrorMsg.hidden = false;
    return;
  }

  els.pdfErrorMsg.hidden = true;
  els.confirmPdfExportBtn.disabled = true;
  const originalLabel = els.confirmPdfExportBtn.textContent;
  els.confirmPdfExportBtn.textContent = "Génération du PDF…";

  try {
    // Ensure all selected scene base photos are loaded
    for (const scene of selectedScenes) {
      if (!scene.image) {
        scene.image = await loadImage(scene.imageSrc);
      }
    }

    const title = els.pdfTitleInput.value.trim() || "Campagne Boutique";
    const subtitle = els.pdfSubtitleInput.value.trim();
    const pdfBlob = await generateCampaignPDF({
      title,
      subtitle,
      scenes: selectedScenes,
      includeCover: els.pdfIncludeCover.checked,
      includeZoneMarkers: els.pdfIncludeMarkers.checked,
      renderSceneFn: renderStage,
    });

    const url = URL.createObjectURL(pdfBlob);
    const a = document.createElement("a");
    const slug =
      title
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "campagne-boutique";
    a.href = url;
    a.download = `dossier-${slug}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);

    closePdfModal();
  } catch (err) {
    console.error(err);
    els.pdfErrorMsg.textContent = err.message || "Erreur lors de la génération du PDF.";
    els.pdfErrorMsg.hidden = false;
  } finally {
    els.confirmPdfExportBtn.disabled = false;
    els.confirmPdfExportBtn.textContent = originalLabel;
  }
}

els.exportPdfBtn.addEventListener("click", openPdfModal);
els.closePdfModalBtn.addEventListener("click", closePdfModal);
els.cancelPdfExportBtn.addEventListener("click", closePdfModal);
els.confirmPdfExportBtn.addEventListener("click", handleConfirmPdfExport);

els.pdfModal.addEventListener("click", (e) => {
  if (e.target === els.pdfModal) {
    closePdfModal();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.pdfModal.hidden) {
    closePdfModal();
  }
});

// Pointer interactions on canvas
els.stageCanvas.addEventListener("pointerdown", (e) => {
  const pt = getCanvasPoint(e);
  const cornerHit = findCornerHit(pt.x, pt.y);
  if (cornerHit) {
    state.draggingCorner = { ...cornerHit, pointerId: e.pointerId };
    els.stageCanvas.setPointerCapture(e.pointerId);
    els.stageCanvas.classList.add("mode-drag");
    requestRender();
    return;
  }

  const zoneIdx = findZoneHit(pt.x, pt.y);
  if (zoneIdx >= 0) {
    const scene = getActiveScene();
    scene.activeZoneIndex = zoneIdx;
    syncInspector();
    requestRender();
  }
});

els.stageCanvas.addEventListener("pointermove", (e) => {
  const pt = getCanvasPoint(e);

  if (state.draggingCorner) {
    const scene = getActiveScene();
    const zone = scene.zones[state.draggingCorner.zoneIndex];
    const w = els.stageCanvas.width;
    const h = els.stageCanvas.height;
    zone.corners[state.draggingCorner.cornerIndex] = {
      x: Math.max(0.002, Math.min(0.998, pt.x / w)),
      y: Math.max(0.002, Math.min(0.998, pt.y / h)),
    };
    requestRender();
    return;
  }

  const prevHoverCorner = state.hoveredCorner;
  const prevHoverZone = state.hoveredZoneIndex;

  state.hoveredCorner = findCornerHit(pt.x, pt.y);
  state.hoveredZoneIndex = state.hoveredCorner ? state.hoveredCorner.zoneIndex : findZoneHit(pt.x, pt.y);

  if (state.hoveredCorner) {
    els.stageCanvas.style.cursor = "grab";
  } else if (state.editCorners) {
    els.stageCanvas.style.cursor = "crosshair";
  } else if (state.hoveredZoneIndex >= 0) {
    els.stageCanvas.style.cursor = "pointer";
  } else {
    els.stageCanvas.style.cursor = "default";
  }

  const cornerChanged =
    (prevHoverCorner?.cornerIndex ?? -1) !== (state.hoveredCorner?.cornerIndex ?? -1) ||
    (prevHoverCorner?.zoneIndex ?? -1) !== (state.hoveredCorner?.zoneIndex ?? -1);
  if (cornerChanged || prevHoverZone !== state.hoveredZoneIndex) {
    requestRender();
  }
});

function endCornerDrag(e) {
  if (!state.draggingCorner) return;
  if (e && els.stageCanvas.hasPointerCapture?.(e.pointerId)) {
    els.stageCanvas.releasePointerCapture(e.pointerId);
  }
  state.draggingCorner = null;
  els.stageCanvas.classList.remove("mode-drag");
  syncInspector();
  requestRender();
}

els.stageCanvas.addEventListener("pointerup", endCornerDrag);
els.stageCanvas.addEventListener("pointercancel", endCornerDrag);
els.stageCanvas.addEventListener("pointerleave", () => {
  if (!state.draggingCorner) {
    state.hoveredZoneIndex = -1;
    state.hoveredCorner = null;
    requestRender();
  }
});

// Drag & drop image upload directly onto the store stage
let dragDepth = 0;

els.stageViewport.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth++;
  const zone = getActiveZone();
  els.dropOverlayTarget.textContent = zone.label;
  els.dropOverlay.classList.add("is-visible");
});

els.stageViewport.addEventListener("dragover", (e) => {
  e.preventDefault();
  const pt = getCanvasPoint(e);
  const hitIdx = findZoneHit(pt.x, pt.y);
  const scene = getActiveScene();
  const targetZone = hitIdx >= 0 ? scene.zones[hitIdx] : getActiveZone();
  els.dropOverlayTarget.textContent = targetZone.label;
});

els.stageViewport.addEventListener("dragleave", (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    els.dropOverlay.classList.remove("is-visible");
  }
});

els.stageViewport.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropOverlay.classList.remove("is-visible");

  const file = e.dataTransfer?.files?.[0];
  if (!file || !file.type.startsWith("image/")) return;

  const pt = getCanvasPoint(e);
  const hitIdx = findZoneHit(pt.x, pt.y);
  applyVisualFile(file, hitIdx >= 0 ? hitIdx : null);
});

// Initialize app
switchScene(state.activeSceneId);
