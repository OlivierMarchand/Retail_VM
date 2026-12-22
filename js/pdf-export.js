/**
 * Zero-dependency client-side PDF 1.4 generator for C-level 16:9 presentations.
 * Renders luxury editorial slides onto a 1920x1080 Canvas, encodes each as JPEG,
 * and packs them into a valid multi-page PDF using DCTDecode Image XObjects.
 */

const SLIDE_W = 1920;
const SLIDE_H = 1080;
const PAGE_W_PT = 842; // Landscape A4 width in pt
const PAGE_H_PT = 474; // Exact 16:9 ratio matching 1920x1080

const COLORS = {
  bg: "#f5f5f3",
  card: "#ffffff",
  stage: "#eaeae7",
  border: "#dfdfd9",
  text: "#161616",
  secondary: "#686864",
  muted: "#93938d",
  accent: "#8f1d38",
};

const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

const encoder = new TextEncoder();

function encodeStr(str) {
  return encoder.encode(str);
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatFrenchDate(date = new Date()) {
  return new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

function drawRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawContained(ctx, sourceCanvas, boxX, boxY, boxW, boxH) {
  const sw = sourceCanvas.width || 1;
  const sh = sourceCanvas.height || 1;
  const scale = Math.min(boxW / sw, boxH / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  const dx = boxX + (boxW - dw) * 0.5;
  const dy = boxY + (boxH - dh) * 0.5;
  ctx.drawImage(sourceCanvas, dx, dy, dw, dh);
  return { dx, dy, dw, dh };
}

function drawCover(ctx, sourceCanvas, boxX, boxY, boxW, boxH) {
  const sw = sourceCanvas.width || 1;
  const sh = sourceCanvas.height || 1;
  const srcRatio = sw / sh;
  const dstRatio = boxW / boxH;
  let sx = 0;
  let sy = 0;
  let sWidth = sw;
  let sHeight = sh;

  if (srcRatio > dstRatio) {
    sWidth = sh * dstRatio;
    sx = (sw - sWidth) * 0.5;
  } else {
    sHeight = sw / dstRatio;
    sy = (sh - sHeight) * 0.5;
  }
  ctx.drawImage(sourceCanvas, sx, sy, sWidth, sHeight, boxX, boxY, boxW, boxH);
}

function truncateText(ctx, text, maxWidth) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(out + "…").width > maxWidth) {
    out = out.slice(0, -1);
  }
  return out + "…";
}

function canvasToJpegBytes(canvas, quality = 0.9) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error("Échec de l'encodage JPEG de la diapositive."));
          return;
        }
        const buf = await blob.arrayBuffer();
        resolve(new Uint8Array(buf));
      },
      "image/jpeg",
      quality
    );
  });
}

function renderSceneToCanvas(scene, renderSceneFn, showOverlays) {
  const off = document.createElement("canvas");
  off.width = scene.image.naturalWidth;
  off.height = scene.image.naturalHeight;
  const octx = off.getContext("2d");
  renderSceneFn(octx, scene, { showOverlays });
  return off;
}

function drawCoverSlide({ title, subtitle, scenes, renderedThumbs, dateLabel, totalSlides }) {
  const canvas = document.createElement("canvas");
  canvas.width = SLIDE_W;
  canvas.height = SLIDE_H;
  const ctx = canvas.getContext("2d");

  // Background
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, SLIDE_W, SLIDE_H);

  // Subtle top burgundy accent bar
  ctx.fillStyle = COLORS.accent;
  ctx.fillRect(0, 0, SLIDE_W, 10);

  // Outer editorial hairline frame
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(56, 56, SLIDE_W - 112, SLIDE_H - 112);

  // Eyebrow
  ctx.fillStyle = COLORS.accent;
  ctx.font = `600 18px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.textAlign = "left";
  ctx.fillText("PRÉSENTATION DE CAMPAGNE  ·  MISE EN SITUATION RETAIL", 112, 128);

  // Subtle right slide counter
  ctx.fillStyle = COLORS.muted;
  ctx.font = `500 18px ${FONT_STACK}`;
  ctx.textAlign = "right";
  ctx.fillText(`01 / ${pad2(totalSlides)}`, SLIDE_W - 112, 128);

  // Divider line under eyebrow
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(112, 174);
  ctx.lineTo(SLIDE_W - 112, 174);
  ctx.stroke();

  // Main Title
  const cleanTitle = (title || "Campagne Boutique").trim();
  ctx.fillStyle = COLORS.text;
  ctx.textAlign = "left";
  ctx.font = `500 84px ${FONT_STACK}`;
  const displayTitle = truncateText(ctx, cleanTitle, SLIDE_W - 224);
  ctx.fillText(displayTitle, 112, 232);

  // Subtitle
  const cleanSubtitle = (subtitle || "").trim();
  let metaY = 356;
  if (cleanSubtitle) {
    ctx.fillStyle = COLORS.secondary;
    ctx.font = `400 32px ${FONT_STACK}`;
    ctx.fillText(truncateText(ctx, cleanSubtitle, SLIDE_W - 224), 112, 344);
    metaY = 414;
  }

  // Date & KPI line
  const totalApplied = scenes.reduce(
    (sum, s) => sum + s.zones.filter((z) => Boolean(z.image)).length,
    0
  );
  const sceneWord = scenes.length > 1 ? "décors sélectionnés" : "décor sélectionné";
  const visualWord = totalApplied > 1 ? "visuels appliqués" : "visuel appliqué";

  ctx.fillStyle = COLORS.text;
  ctx.font = `600 22px ${FONT_STACK}`;
  ctx.fillText(dateLabel, 112, metaY);

  ctx.fillStyle = COLORS.secondary;
  ctx.font = `400 22px ${FONT_STACK}`;
  const dateWidth = ctx.measureText(dateLabel).width;
  ctx.fillText(
    `   ·   ${scenes.length} ${sceneWord}   ·   ${totalApplied} ${visualWord}`,
    112 + dateWidth,
    metaY
  );

  // Bottom thumbnail preview strip (up to 4 scenes)
  const previewCount = Math.min(4, scenes.length);
  if (previewCount > 0) {
    const stripX = 112;
    const stripW = SLIDE_W - 224;
    const gap = 28;
    const cardW = (stripW - gap * (previewCount - 1)) / previewCount;
    const cardH = 310;
    const stripY = SLIDE_H - 116 - cardH;

    // Section caption
    ctx.fillStyle = COLORS.muted;
    ctx.font = `600 15px ${FONT_STACK}`;
    ctx.textAlign = "left";
    ctx.fillText("APERÇU DES DÉCORS INCLUS", stripX, stripY - 34);

    for (let i = 0; i < previewCount; i++) {
      const s = scenes[i];
      const thumb = renderedThumbs[i];
      const cx = stripX + i * (cardW + gap);

      // Card container
      drawRoundRect(ctx, cx, stripY, cardW, cardH, 6);
      ctx.fillStyle = COLORS.card;
      ctx.fill();
      ctx.strokeStyle = COLORS.border;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Thumbnail image
      const pad = 12;
      const imgW = cardW - pad * 2;
      const imgH = cardH - 80;
      ctx.save();
      drawRoundRect(ctx, cx + pad, stripY + pad, imgW, imgH, 3);
      ctx.clip();
      drawCover(ctx, thumb, cx + pad, stripY + pad, imgW, imgH);
      ctx.restore();

      // Card title + visual count
      const placed = s.zones.filter((z) => Boolean(z.image)).length;
      ctx.fillStyle = COLORS.text;
      ctx.font = `600 20px ${FONT_STACK}`;
      ctx.textAlign = "left";
      ctx.fillText(truncateText(ctx, s.name, imgW), cx + pad + 2, stripY + imgH + 26);

      ctx.fillStyle = placed > 0 ? COLORS.accent : COLORS.muted;
      ctx.font = `500 16px ${FONT_STACK}`;
      const metaText =
        placed > 0
          ? `${placed} / ${s.zones.length} visuel${s.zones.length > 1 ? "s" : ""} appliqué${placed > 1 ? "s" : ""}`
          : `${s.zones.length} emplacement${s.zones.length > 1 ? "s" : ""}`;
      ctx.fillText(metaText, cx + pad + 2, stripY + imgH + 52);
    }
  }

  return canvas;
}

function drawSceneSlide({ scene, renderedCanvas, title, dateLabel, slideIndex, totalSlides }) {
  const canvas = document.createElement("canvas");
  canvas.width = SLIDE_W;
  canvas.height = SLIDE_H;
  const ctx = canvas.getContext("2d");

  // Background
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, SLIDE_W, SLIDE_H);

  // Subtle top accent bar
  ctx.fillStyle = COLORS.accent;
  ctx.fillRect(0, 0, SLIDE_W, 8);

  // Header bar
  const marginX = 72;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = COLORS.text;
  ctx.font = `500 38px ${FONT_STACK}`;
  ctx.fillText(scene.name, marginX, 74);

  // Badge pill right next to slide counter
  const counterText = `${pad2(slideIndex)} / ${pad2(totalSlides)}`;
  ctx.font = `500 18px ${FONT_STACK}`;
  ctx.textAlign = "right";
  ctx.fillStyle = COLORS.muted;
  ctx.fillText(counterText, SLIDE_W - marginX, 74);
  const counterW = ctx.measureText(counterText).width;

  const badgeText = (scene.badge || scene.name).toUpperCase();
  ctx.font = `600 15px ${FONT_STACK}`;
  const badgeTextW = ctx.measureText(badgeText).width;
  const pillW = badgeTextW + 30;
  const pillH = 34;
  const pillX = SLIDE_W - marginX - counterW - 24 - pillW;
  const pillY = 74 - pillH * 0.5;

  drawRoundRect(ctx, pillX, pillY, pillW, pillH, 4);
  ctx.fillStyle = COLORS.card;
  ctx.fill();
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = COLORS.secondary;
  ctx.textAlign = "center";
  ctx.fillText(badgeText, pillX + pillW * 0.5, 75);

  // Header divider
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(marginX, 118);
  ctx.lineTo(SLIDE_W - marginX, 118);
  ctx.stroke();

  // Central framed stage mat
  const matX = marginX;
  const matY = 144;
  const matW = SLIDE_W - marginX * 2;
  const matH = 824;

  drawRoundRect(ctx, matX, matY, matW, matH, 6);
  ctx.fillStyle = COLORS.card;
  ctx.fill();
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 2;
  ctx.stroke();

  const innerPad = 18;
  drawContained(
    ctx,
    renderedCanvas,
    matX + innerPad,
    matY + innerPad,
    matW - innerPad * 2,
    matH - innerPad * 2
  );

  // Footer divider
  const footY = 1006;
  ctx.strokeStyle = COLORS.border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(marginX, footY - 18);
  ctx.lineTo(SLIDE_W - marginX, footY - 18);
  ctx.stroke();

  // Executive footer summary
  const appliedZones = scene.zones
    .map((z, idx) => ({ z, num: pad2(idx + 1) }))
    .filter(({ z }) => Boolean(z.image));

  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  if (appliedZones.length > 0) {
    const labelPrefix = "Visuels appliqués : ";
    ctx.font = `600 18px ${FONT_STACK}`;
    ctx.fillStyle = COLORS.accent;
    ctx.fillText(labelPrefix, marginX, footY + 18);
    const prefixW = ctx.measureText(labelPrefix).width;

    const listText = appliedZones
      .map(({ z }) => z.label.replace(/\s*—\s*/g, " "))
      .join("  ·  ");
    ctx.font = `400 18px ${FONT_STACK}`;
    ctx.fillStyle = COLORS.text;
    ctx.fillText(truncateText(ctx, listText, matW - prefixW - 420), marginX + prefixW, footY + 18);
  } else {
    ctx.font = `400 18px ${FONT_STACK}`;
    ctx.fillStyle = COLORS.muted;
    ctx.fillText("Décor de référence — aucun visuel personnalisé", marginX, footY + 18);
  }

  // Right footer: Campaign title & date
  ctx.textAlign = "right";
  ctx.font = `500 17px ${FONT_STACK}`;
  ctx.fillStyle = COLORS.secondary;
  const rightMeta = `${(title || "Campagne Boutique").trim()}  ·  ${dateLabel}`;
  ctx.fillText(truncateText(ctx, rightMeta, 420), SLIDE_W - marginX, footY + 18);

  return canvas;
}

/**
 * Assemble an array of JPEG byte arrays into a valid PDF 1.4 Blob.
 * Each page fits one full-bleed 1920x1080 JPEG on an 842x474pt landscape page.
 */
function buildPdfFromJpegs(jpegSlides, pageWidthPt = PAGE_W_PT, pageHeightPt = PAGE_H_PT) {
  const chunks = [];
  let offset = 0;

  const pushBytes = (bytes) => {
    chunks.push(bytes);
    offset += bytes.length;
  };
  const pushText = (str) => pushBytes(encodeStr(str));

  const offsets = [0]; // object 0 is free entry
  const startObj = (objNum) => {
    offsets[objNum] = offset;
    pushText(`${objNum} 0 obj\n`);
  };
  const endObj = () => {
    pushText("\nendobj\n");
  };

  // PDF header with binary marker bytes
  pushText("%PDF-1.4\n");
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // Object allocation:
  // 1: Catalog
  // 2: Pages
  // For slide i (0..n-1):
  //   pageObj = 3 + i*3
  //   contentObj = 4 + i*3
  //   imgObj = 5 + i*3
  const pageRefs = jpegSlides.map((_, i) => `${3 + i * 3} 0 R`).join(" ");

  startObj(1);
  pushText("<< /Type /Catalog /Pages 2 0 R >>");
  endObj();

  startObj(2);
  pushText(`<< /Type /Pages /Kids [ ${pageRefs} ] /Count ${jpegSlides.length} >>`);
  endObj();

  jpegSlides.forEach((jpegBytes, i) => {
    const pageObj = 3 + i * 3;
    const contentObj = 4 + i * 3;
    const imgObj = 5 + i * 3;

    startObj(pageObj);
    pushText(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidthPt} ${pageHeightPt}] ` +
        `/Resources << /XObject << /Im0 ${imgObj} 0 R >> >> /Contents ${contentObj} 0 R >>`
    );
    endObj();

    const streamStr = `q ${pageWidthPt} 0 0 ${pageHeightPt} 0 0 cm /Im0 Do Q`;
    const streamBytes = encodeStr(streamStr);
    startObj(contentObj);
    pushText(`<< /Length ${streamBytes.length} >>\nstream\n`);
    pushBytes(streamBytes);
    pushText("\nendstream");
    endObj();

    startObj(imgObj);
    pushText(
      `<< /Type /XObject /Subtype /Image /Width ${SLIDE_W} /Height ${SLIDE_H} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
    );
    pushBytes(jpegBytes);
    pushText("\nendstream");
    endObj();
  });

  const xrefOffset = offset;
  const objCount = offsets.length;
  pushText(`xref\n0 ${objCount}\n`);
  pushText("0000000000 65535 f \n");
  for (let i = 1; i < objCount; i++) {
    const offStr = String(offsets[i]).padStart(10, "0");
    pushText(`${offStr} 00000 n \n`);
  }

  pushText(
    `trailer\n<< /Size ${objCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return new Blob(chunks, { type: "application/pdf" });
}

/**
 * Generate a C-level multi-page PDF Blob presenting the selected store scenes.
 */
export async function generateCampaignPDF({
  title,
  subtitle,
  scenes,
  includeCover = true,
  includeZoneMarkers = false,
  renderSceneFn,
}) {
  if (!scenes || scenes.length === 0) {
    throw new Error("Sélectionnez au moins un décor à exporter.");
  }

  const dateLabel = formatFrenchDate(new Date());
  const totalSlides = scenes.length + (includeCover ? 1 : 0);

  // Render each selected scene once
  const renderedCanvases = scenes.map((scene) =>
    renderSceneToCanvas(scene, renderSceneFn, includeZoneMarkers)
  );

  const jpegSlides = [];

  if (includeCover) {
    const coverCanvas = drawCoverSlide({
      title,
      subtitle,
      scenes,
      renderedThumbs: renderedCanvases,
      dateLabel,
      totalSlides,
    });
    jpegSlides.push(await canvasToJpegBytes(coverCanvas, 0.9));
  }

  for (let i = 0; i < scenes.length; i++) {
    const slideCanvas = drawSceneSlide({
      scene: scenes[i],
      renderedCanvas: renderedCanvases[i],
      title,
      dateLabel,
      slideIndex: i + 1 + (includeCover ? 1 : 0),
      totalSlides,
    });
    jpegSlides.push(await canvasToJpegBytes(slideCanvas, 0.9));
  }

  return buildPdfFromJpegs(jpegSlides, PAGE_W_PT, PAGE_H_PT);
}
