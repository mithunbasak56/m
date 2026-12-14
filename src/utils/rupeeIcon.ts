function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export function drawRupeeEmblem(ctx: CanvasRenderingContext2D, size: number): void {
  ctx.clearRect(0, 0, size, size);

  const pad = size * 0.04;
  const boxSize = size - pad * 2;
  const rx = size * 0.22;

  // Slate -> Blue -> Teal brand gradient matching the left navigation pane
  const bg = ctx.createLinearGradient(0, 0, size, size);
  bg.addColorStop(0, '#0f172a');
  bg.addColorStop(0.55, '#1d4ed8');
  bg.addColorStop(1, '#0d9488');

  drawRoundedRectPath(ctx, pad, pad, boxSize, boxSize, rx);
  ctx.fillStyle = bg;
  ctx.fill();

  // Subtle top-left glass sheen
  const sheen = ctx.createLinearGradient(pad, pad, pad + boxSize, pad + boxSize);
  sheen.addColorStop(0, 'rgba(255,255,255,0.22)');
  sheen.addColorStop(0.45, 'rgba(255,255,255,0.04)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  drawRoundedRectPath(ctx, pad, pad, boxSize, boxSize, rx);
  ctx.fillStyle = sheen;
  ctx.fill();

  // Crisp inner border
  const borderPad = pad + Math.max(1, size * 0.02);
  drawRoundedRectPath(ctx, borderPad, borderPad, size - borderPad * 2, size - borderPad * 2, rx * 0.9);
  ctx.strokeStyle = 'rgba(224,242,254,0.34)';
  ctx.lineWidth = Math.max(1, size * 0.025);
  ctx.stroke();

  // Geometric Indian Rupee (₹) symbol — font-independent vector path
  const u = size / 100;
  ctx.strokeStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(1.5, 8.2 * u);

  // Top horizontal bar
  ctx.beginPath();
  ctx.moveTo(28 * u, 25.5 * u);
  ctx.lineTo(72 * u, 25.5 * u);
  ctx.stroke();

  // Middle horizontal bar
  ctx.beginPath();
  ctx.moveTo(28 * u, 41.5 * u);
  ctx.lineTo(72 * u, 41.5 * u);
  ctx.stroke();

  // Belly curve + diagonal leg
  ctx.beginPath();
  ctx.moveTo(40 * u, 25.5 * u);
  ctx.lineTo(47 * u, 25.5 * u);
  ctx.bezierCurveTo(63 * u, 25.5 * u, 63 * u, 56 * u, 45 * u, 56 * u);
  ctx.lineTo(31 * u, 56 * u);
  ctx.lineTo(63 * u, 78 * u);
  ctx.stroke();
}

function renderCanvasPixels(size: number): ImageData | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  drawRupeeEmblem(ctx, size);
  return ctx.getImageData(0, 0, size, size);
}

/**
 * Generates a standard multi-resolution 32-bit ARGB Windows .ico binary
 * compatible with .NET csc.exe (/win32icon), Windows Desktop shortcuts, and Explorer.
 */
export function buildWindowsRupeeIco(): Uint8Array {
  const sizes = [16, 32, 48, 64, 128];
  const entries: { size: number; dib: Uint8Array }[] = [];

  for (const size of sizes) {
    const img = renderCanvasPixels(size);
    if (!img) continue;

    const rgba = img.data;
    const xorSize = size * size * 4;
    const andRowStride = Math.ceil(size / 32) * 4;
    const andSize = andRowStride * size;
    const dib = new Uint8Array(40 + xorSize + andSize);
    const dv = new DataView(dib.buffer);

    // BITMAPINFOHEADER (40 bytes)
    dv.setUint32(0, 40, true);
    dv.setInt32(4, size, true);
    dv.setInt32(8, size * 2, true); // height doubled for XOR + AND masks
    dv.setUint16(12, 1, true);
    dv.setUint16(14, 32, true);
    dv.setUint32(16, 0, true); // BI_RGB
    dv.setUint32(20, xorSize, true);

    // Bottom-up BGRA pixel rows
    let dst = 40;
    for (let y = size - 1; y >= 0; y--) {
      for (let x = 0; x < size; x++) {
        const src = (y * size + x) * 4;
        dib[dst++] = rgba[src + 2]; // B
        dib[dst++] = rgba[src + 1]; // G
        dib[dst++] = rgba[src];     // R
        dib[dst++] = rgba[src + 3]; // A
      }
    }

    // Bottom-up 1bpp AND mask (1 = transparent pixel for legacy fallback)
    const andStart = 40 + xorSize;
    for (let y = size - 1; y >= 0; y--) {
      const rowOffset = andStart + (size - 1 - y) * andRowStride;
      for (let x = 0; x < size; x++) {
        const alpha = rgba[(y * size + x) * 4 + 3];
        if (alpha < 128) {
          dib[rowOffset + (x >> 3)] |= 0x80 >> (x & 7);
        }
      }
    }

    entries.push({ size, dib });
  }

  if (entries.length === 0) {
    return new Uint8Array(0);
  }

  const headerSize = 6 + entries.length * 16;
  const totalBytes = entries.reduce((sum, e) => sum + e.dib.length, headerSize);
  const ico = new Uint8Array(totalBytes);
  const view = new DataView(ico.buffer);

  // ICONDIR
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true); // 1 = ICO
  view.setUint16(4, entries.length, true);

  let dataOffset = headerSize;
  for (let i = 0; i < entries.length; i++) {
    const { size, dib } = entries[i];
    const dirOffset = 6 + i * 16;
    ico[dirOffset] = size >= 256 ? 0 : size;
    ico[dirOffset + 1] = size >= 256 ? 0 : size;
    ico[dirOffset + 2] = 0;
    ico[dirOffset + 3] = 0;
    view.setUint16(dirOffset + 4, 1, true);
    view.setUint16(dirOffset + 6, 32, true);
    view.setUint32(dirOffset + 8, dib.length, true);
    view.setUint32(dirOffset + 12, dataOffset, true);

    ico.set(dib, dataOffset);
    dataOffset += dib.length;
  }

  return ico;
}

export async function buildRupeePngBytes(size = 512): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  drawRupeeEmblem(ctx, size);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png'),
  );
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}
