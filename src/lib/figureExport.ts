/**
 * Exporting a plot at a physical size.
 *
 * WHAT THE NUMBERS MEAN
 * One Plotly pixel is exported as ONE POINT (1/72 inch). That makes every size
 * already in the app read as a print size: a font of 8 is 8 pt, a line width of
 * 1.5 is 1.5 pt. A figure set to 8.5 cm wide is laid out 241 units wide, and
 * the file says it is 8.5 cm — so the text that fits in the preview is the
 * text that fits on the page. Exporting at screen size and shrinking it later
 * would scale the fonts with it, which is how an 11 pt label becomes 4 pt in a
 * journal column.
 *
 * WHY THE FILE CARRIES ITS SIZE
 * An SVG sized in bare pixels is read at 72 per inch by Illustrator and 96 by
 * Inkscape, so the same file comes out 8.5 cm in one and 6.4 cm in the other.
 * The exported SVG's width and height are written in cm, with the pixel grid
 * kept as its viewBox, so every program agrees. A PNG gets a pHYs chunk with
 * the DPI for the same reason.
 *
 * AXES OR FIGURE
 * "8 cm by 6 cm" usually means the AXES — the box the data is drawn in — so
 * that panels with different tick labels still line up when placed side by
 * side. The whole figure is then larger by whatever the labels and legend
 * need. Plotly decides those margins itself (they grow to fit long tick
 * labels), so the axes size cannot be set directly: the figure is laid out,
 * the axes measured, and the figure resized by the difference until the axes
 * come out at the size asked for. `nextOuter` is that step.
 */

export type SizeTarget = 'axes' | 'figure'
export type ExportFormat = 'svg' | 'png'

export interface FigureExport {
  /** cm; null = the width it has on screen. */
  widthCm: number | null
  /** cm; null = the height it has on screen. */
  heightCm: number | null
  /** Whether the cm describe the axes box or the whole figure. */
  target: SizeTarget
  format: ExportFormat
  /** PNG only. */
  dpi: number
  /** Base text size in pt; null = as on screen. Other text keeps its ratio. */
  fontPt: number | null
}

export const DEFAULT_FIGURE_EXPORT: FigureExport = {
  widthCm: null, heightCm: null, target: 'axes', format: 'svg', dpi: 300, fontPt: null,
}

export const PX_PER_CM = 72 / 2.54

export const cmToPx = (cm: number) => cm * PX_PER_CM
export const pxToCm = (px: number) => px / PX_PER_CM

/** A stored or typed setting, made safe. Bad values fall back, never throw. */
export function normaliseFigureExport(raw: any): FigureExport {
  const d = DEFAULT_FIGURE_EXPORT
  const num = (v: any, lo: number, hi: number): number | null => {
    if (v === null || v === undefined || v === '') return null
    const n = Number(v)
    return Number.isFinite(n) && n >= lo && n <= hi ? n : null
  }
  const dpi = num(raw?.dpi, 72, 2400)
  return {
    // 0.5 cm is smaller than any axis anyone means; 100 cm is a poster.
    widthCm: num(raw?.widthCm, 0.5, 100),
    heightCm: num(raw?.heightCm, 0.5, 100),
    target: raw?.target === 'figure' ? 'figure' : raw?.target === 'axes' ? 'axes' : d.target,
    format: raw?.format === 'png' ? 'png' : raw?.format === 'svg' ? 'svg' : d.format,
    dpi: dpi === null ? d.dpi : Math.round(dpi),
    fontPt: num(raw?.fontPt, 4, 72),
  }
}

/** The base font size of a layout, as Plotly would resolve it. */
export function baseFontSize(layout: any, fallback = 12): number {
  const s = Number(layout?.font?.size)
  return Number.isFinite(s) && s > 0 ? s : fallback
}

/**
 * A copy of `obj` with every font size multiplied by `factor`.
 *
 * Every object under a key ending in "font" (font, tickfont, titlefont,
 * textfont, …) has its `size` scaled, wherever it sits — axis titles, legend,
 * annotations, a heatmap's colour bar. Fonts that set no size inherit the base
 * one, which is scaled too, so relative sizes are kept: a title 2 pt larger
 * than the ticks stays proportionally larger.
 *
 * Arrays of numbers are SHARED, not copied: a heatmap's matrix can be a
 * million cells and nothing in it is a font.
 */
export function scaleFonts<T>(obj: T, factor: number): T {
  // factor 1 still walks: the caller relies on getting objects that are NOT
  // the live plot's, so the export can never write into what is on screen.
  if (!(factor > 0)) factor = 1
  const walk = (v: any, key: string): any => {
    if (Array.isArray(v)) {
      return v.some(e => e && typeof e === 'object') ? v.map(e => walk(e, '')) : v
    }
    if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return v
    const out: any = {}
    for (const k of Object.keys(v)) out[k] = walk(v[k], k)
    if (factor !== 1 && /font$/i.test(key) && typeof out.size === 'number') {
      out.size = +(out.size * factor).toFixed(3)
    }
    return out
  }
  return walk(obj, '')
}

/** The size, in layout pixels, that the export is aiming at. */
export function targetSize(
  s: FigureExport,
  onScreen: { figW: number; figH: number; axW: number; axH: number },
): { w: number; h: number } {
  const useAxes = s.target === 'axes'
  return {
    w: s.widthCm !== null ? cmToPx(s.widthCm) : (useAxes ? onScreen.axW : onScreen.figW),
    h: s.heightCm !== null ? cmToPx(s.heightCm) : (useAxes ? onScreen.axH : onScreen.figH),
  }
}

/**
 * One step of fitting the axes box: the figure size that should make the axes
 * come out at `target`, given that `outer` produced axes of `measured`.
 *
 * The margins are what the figure has beyond its axes, so they are carried
 * over unchanged. They do shift a little when the figure is resized (a longer
 * axis can fit a different tick count), hence the caller repeats this until
 * it converges.
 */
export function nextOuter(
  target: { w: number; h: number },
  outer: { w: number; h: number },
  measured: { w: number; h: number },
): { w: number; h: number } {
  return {
    w: Math.max(10, Math.round(outer.w + (target.w - measured.w))),
    h: Math.max(10, Math.round(outer.h + (target.h - measured.h))),
  }
}

/** True when the measured axes are within half a point of the target. */
export function axesConverged(target: { w: number; h: number },
                              measured: { w: number; h: number }): boolean {
  return Math.abs(target.w - measured.w) <= 0.5 && Math.abs(target.h - measured.h) <= 0.5
}

/**
 * An SVG document with its physical size written on it.
 *
 * Plotly writes `width="W" height="H"` in pixels. They become cm and the pixel
 * grid moves to the viewBox, so nothing inside the drawing changes.
 */
export function svgWithPhysicalSize(svg: string, widthPx: number, heightPx: number): string {
  const wCm = pxToCm(widthPx).toFixed(3)
  const hCm = pxToCm(heightPx).toFixed(3)
  return svg.replace(/<svg\b[^>]*>/, (tag) => {
    const t = tag
      .replace(/\swidth="[^"]*"/, '')
      .replace(/\sheight="[^"]*"/, '')
      .replace(/\sviewBox="[^"]*"/, '')
    return t.replace(/^<svg\b/,
      `<svg width="${wCm}cm" height="${hCm}cm" viewBox="0 0 ${widthPx} ${heightPx}"`)
  })
}

// ── PNG: DPI in a pHYs chunk ────────────────────────────────────────────────

let CRC_TABLE: Uint32Array | null = null
export function crc32(bytes: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      CRC_TABLE[n] = c >>> 0
    }
  }
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * A PNG with its resolution recorded, so it opens at the intended size.
 *
 * Inserted straight after IHDR, which the PNG spec requires to come first; any
 * pHYs already present is replaced rather than duplicated.
 */
export function pngWithDpi(png: Uint8Array, dpi: number): Uint8Array {
  const SIG = 8
  const ihdrLen = 8 + 13 + 4                       // length+type, data, crc
  if (png.length < SIG + ihdrLen) return png
  // Drop an existing pHYs.
  const chunks: Uint8Array[] = [png.subarray(0, SIG + ihdrLen)]
  let p = SIG + ihdrLen
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const rest: Uint8Array[] = []
  while (p + 8 <= png.length) {
    const len = view.getUint32(p)
    const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7])
    const end = p + 12 + len
    if (end > png.length) break
    if (type !== 'pHYs') rest.push(png.subarray(p, end))
    p = end
  }
  const ppm = Math.round(dpi / 0.0254)
  const phys = new Uint8Array(4 + 4 + 9 + 4)
  const dv = new DataView(phys.buffer)
  dv.setUint32(0, 9)
  phys.set([0x70, 0x48, 0x59, 0x73], 4)            // "pHYs"
  dv.setUint32(8, ppm)
  dv.setUint32(12, ppm)
  phys[16] = 1                                      // unit: metre
  dv.setUint32(17, crc32(phys.subarray(4, 17)))
  chunks.push(phys, ...rest)
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let o = 0
  for (const c of chunks) { out.set(c, o); o += c.length }
  return out
}

// ── Nothing left at screen resolution ──────────────────────────────────────
//
// An export is only as sharp as its least sharp part, and Plotly draws two
// kinds of thing as BITMAPS rather than vectors:
//
//   WebGL traces (`scattergl`). Plotly copies the WebGL canvas into the file as
//   a PNG at 2 pixels per layout unit — and since one layout unit is one point
//   here, that is 144 dpi whatever DPI is asked for. A 1200 dpi export just
//   enlarges a 144 dpi picture of the lines, which is the blur seen on the
//   Compare overlay. The fix is to draw those traces as SVG for the export.
//
//   Heatmaps. With gaps between rows, the bricks are painted at one pixel per
//   layout unit (72 dpi). Without gaps, Plotly paints one pixel per CELL and
//   marks the image to be enlarged without smoothing, which is exact at any
//   size. So the gaps are taken out of the bitmap and drawn as vector lines
//   on top, and the cells are then exact.

/**
 * The traces with every WebGL trace drawn as SVG instead.
 *
 * On screen the WebGL canvas sits above every SVG trace, whatever the trace
 * order. The converted traces get a `zorder` above all the others so the file
 * stacks the same way. Otherwise a PCA density contour drawn later in the
 * data would cover an earlier cloud's points, and the Compare mean line would
 * jump from under the replicas to above them.
 */
export function vectorTraces<T extends { type?: string; zorder?: number }>(data: T[]): T[] {
  const others = data.filter(t => t?.type !== 'scattergl')
  const top = 1 + Math.max(0, ...others.map(t => Number(t?.zorder) || 0))
  return data.map(t => t?.type === 'scattergl'
    ? { ...t, type: 'scatter', zorder: top } as T
    : t)
}

/**
 * Line segments along the INNER boundaries of a heatmap's bricks, standing in
 * for the gaps Plotly would otherwise paint into the bitmap.
 *
 * `bounds` are the brick edges along one axis (Plotly's own, n + 1 of them);
 * `span` is the extent of the map along the other. Segments are separated by
 * nulls, so one trace draws them all.
 */
export function gapSegments(bounds: number[], span: [number, number], along: 'x' | 'y') {
  const a: (number | null)[] = []
  const b: (number | null)[] = []
  for (let i = 1; i < bounds.length - 1; i++) {
    const v = bounds[i]
    if (!Number.isFinite(v)) continue
    a.push(span[0], span[1], null)
    b.push(v, v, null)
  }
  // Horizontal gaps (between rows) are at fixed y; vertical ones at fixed x.
  return along === 'y' ? { x: a, y: b } : { x: b, y: a }
}

/**
 * How many times to enlarge a one-pixel-per-cell bitmap so it reaches `dpi`
 * at the size it is drawn — a whole number, so every cell stays the same
 * width. A program that smooths images when enlarging them (Plotly marks
 * these to be enlarged without smoothing, but not every editor honours that)
 * can then blur only a sliver at each cell edge, not the whole cell.
 */
export function upscaleFactor(cells: number, sizePt: number, dpi: number, maxPx = 8000): number {
  if (!(cells > 0) || !(sizePt > 0)) return 1
  const want = Math.ceil((sizePt * dpi / 72) / cells)
  const cap = Math.floor(maxPx / cells)
  return Math.max(1, Math.min(want, cap))
}

/** A file name from the plot's title, safe on every OS. */
export function exportFileName(title: any, s: FigureExport, size?: { wCm: number; hCm: number }): string {
  const raw = typeof title === 'string' ? title : (title?.text ?? '')
  const base = String(raw).replace(/<[^>]*>/g, ' ')
    .replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'figure'
  const dims = size ? `_${+size.wCm.toFixed(1)}x${+size.hCm.toFixed(1)}cm` : ''
  return `${base}${dims}.${s.format}`
}

/** "8.5 × 6.0 cm" */
export function describeCm(wPx: number, hPx: number): string {
  return `${pxToCm(wPx).toFixed(1)} × ${pxToCm(hPx).toFixed(1)} cm`
}
