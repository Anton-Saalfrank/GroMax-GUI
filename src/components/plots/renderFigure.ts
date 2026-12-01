/**
 * Render a plot that is on screen into a file of a given physical size.
 *
 * The plot is re-laid-out in an off-screen copy rather than resized in place:
 * resizing the live plot would reflow the page under the dialog, and the
 * export must not be able to leave the on-screen plot in a different state
 * from the one it was in. The copy is built from the live plot's own data and
 * layout, so zoom, hidden traces and every style setting carry over.
 */
import {
  type FigureExport, type ExportFormat, targetSize, nextOuter, axesConverged,
  scaleFonts, svgWithPhysicalSize, pngWithDpi, vectorTraces, gapSegments, upscaleFactor,
} from '../../lib/figureExport'

/**
 * The resolution the bitmap parts of an SVG export are brought up to. An SVG
 * has no DPI of its own, and 600 is beyond what any journal asks for.
 */
const SVG_RASTER_DPI = 600

export interface RenderedFigure {
  blob: Blob
  /** For an <img>: always displayable, whatever the format. */
  previewUrl: string
  outer: { w: number; h: number }
  axes: { w: number; h: number }
  /** False when the axes could not be fitted exactly (e.g. a huge legend). */
  converged: boolean
}

export async function renderFigure(
  Plotly: any, gd: any, s: FigureExport, format: ExportFormat,
): Promise<RenderedFigure> {
  const full = gd?._fullLayout
  if (!full?._size) throw new Error('The plot has not finished drawing yet.')
  const onScreen = { figW: full.width, figH: full.height,
                     axW: full._size.w, axH: full._size.h }
  const target = targetSize(s, onScreen)
  const base = Number(full.font?.size) || 12
  const factor = s.fontPt ? s.fontPt / base : 1

  // The base size is written out explicitly before scaling: a layout that
  // never set one inherits Plotly's default, and scaling "nothing" would leave
  // every inheriting label at the old size.
  const layout = scaleFonts({ ...(gd.layout || {}),
                              font: { ...(gd.layout?.font || {}), size: base } }, factor)
  // WebGL traces are drawn as SVG and heatmap gaps as lines, so that nothing
  // in the file is a bitmap at screen resolution (see figureExport).
  const data = vectorTraces(scaleFonts((gd.data || []).map((t: any) => ({ ...t })), factor))
  vectorHeatmapGaps(gd, full, data, layout)

  let outer = s.target === 'figure'
    ? { w: Math.round(target.w), h: Math.round(target.h) }
    : { w: Math.round(target.w + (onScreen.figW - onScreen.axW)),
        h: Math.round(target.h + (onScreen.figH - onScreen.axH)) }

  // `any`: Plotly hangs its own state (_fullLayout) on the element.
  const div: any = document.createElement('div')
  div.style.cssText = 'position:fixed;left:-30000px;top:0;pointer-events:none;'
  document.body.appendChild(div)
  try {
    await Plotly.newPlot(div, data,
      { ...layout, autosize: false, width: outer.w, height: outer.h },
      { staticPlot: true, displayModeBar: false, responsive: false })

    const measure = () => ({ w: div._fullLayout._size.w as number,
                             h: div._fullLayout._size.h as number })
    let converged = s.target === 'figure'
    if (s.target === 'axes') {
      for (let i = 0; i < 6; i++) {
        const m = measure()
        if (axesConverged(target, m)) { converged = true; break }
        outer = nextOuter(target, outer, m)
        await Plotly.relayout(div, { width: outer.w, height: outer.h })
      }
      if (!converged) converged = axesConverged(target, measure())
    }
    const axes = measure()

    if (format === 'svg') {
      const raw: string = await Plotly.toImage(div, {
        format: 'svg', width: outer.w, height: outer.h, imageDataOnly: true })
      const svg = svgWithPhysicalSize(await sharpenCellImages(raw, SVG_RASTER_DPI), outer.w, outer.h)
      return {
        blob: new Blob([svg], { type: 'image/svg+xml' }),
        previewUrl: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg),
        outer, axes, converged,
      }
    }
    const b64: string = await Plotly.toImage(div, {
      format: 'png', width: outer.w, height: outer.h,
      scale: s.dpi / 72, imageDataOnly: true })
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    const png = pngWithDpi(bytes, s.dpi)
    const blob = new Blob([png as BlobPart], { type: 'image/png' })
    return { blob, previewUrl: URL.createObjectURL(blob), outer, axes, converged }
  } finally {
    try { Plotly.purge(div) } catch { /* already gone */ }
    div.remove()
  }
}

/** 'x' → 'xaxis', 'y2' → 'yaxis2': where an axis lives in the layout. */
const axisKey = (id: string | undefined) => String(id || 'x').replace(/^([xy])/, '$1axis')

/**
 * Take each heatmap's gaps out of its bitmap and draw them as lines instead.
 *
 * Plotly paints gapped bricks at one pixel per layout unit, which is 72 dpi
 * here; ungapped, it paints one pixel per cell and the cells stay exact at any
 * size. The lines are drawn in the plot background colour, which is what the
 * gaps showed, along Plotly's own brick edges (from the live plot, so they sit
 * exactly where the gaps were).
 *
 * Only on plain numeric axes, where those edges are data coordinates too, and
 * only for unsmoothed maps (Plotly ignores the gaps of a smoothed one). The
 * lines are an extra trace, so the axes are pinned where they are on screen in
 * case autorange would make room for it.
 */
function vectorHeatmapGaps(gd: any, full: any, data: any[], layout: any) {
  for (const cd of gd.calcdata || []) {
    const c0 = cd?.[0]
    const t = c0?.trace
    if (!t || t.type !== 'heatmap' || t.visible !== true || t.zsmooth) continue
    const xgap = Number(t.xgap) || 0
    const ygap = Number(t.ygap) || 0
    if (!(xgap > 0) && !(ygap > 0)) continue
    const xKey = axisKey(t.xaxis), yKey = axisKey(t.yaxis)
    if (full[xKey]?.type !== 'linear' || full[yKey]?.type !== 'linear') continue
    const xb: number[] = Array.from(c0.x || []), yb: number[] = Array.from(c0.y || [])
    if (xb.length < 2 || yb.length < 2 || !data[t.index]) continue

    const span = (b: number[]): [number, number] =>
      [Math.min(b[0], b[b.length - 1]), Math.max(b[0], b[b.length - 1])]
    const lines = (seg: { x: (number | null)[]; y: (number | null)[] }, width: number) => ({
      ...seg, type: 'scatter', mode: 'lines', xaxis: t.xaxis, yaxis: t.yaxis,
      line: { color: full.plot_bgcolor, width }, connectgaps: false,
      hoverinfo: 'skip', showlegend: false,
    })
    data[t.index] = { ...data[t.index], xgap: 0, ygap: 0 }
    if (ygap > 0) data.push(lines(gapSegments(yb, span(xb), 'y'), ygap))
    if (xgap > 0) data.push(lines(gapSegments(xb, span(yb), 'x'), xgap))
    for (const k of [xKey, yKey]) {
      layout[k] = { ...(layout[k] || {}), range: [...full[k].range], autorange: false }
    }
  }
}

/**
 * Enlarge the one-pixel-per-cell heatmap bitmaps in an SVG, without smoothing,
 * to `dpi` at the size they are drawn.
 *
 * Plotly marks those images "do not smooth when enlarging", which browsers
 * honour; not every editor does, and an 11-row DSSP map smoothed from 11
 * pixels to 6 cm is a blur. Enlarged by a whole number first, each cell is a
 * block of identical pixels and smoothing can only touch its outermost sliver.
 */
async function sharpenCellImages(svg: string, dpi: number): Promise<string> {
  let out = svg
  for (const tag of svg.match(/<image\b[^>]*>/g) || []) {
    if (!/image-rendering:\s*(?:pixelated|optimizeSpeed|crisp-edges)/i.test(tag)) continue
    const href = (tag.match(/href="(data:image\/png;base64,[^"]+)"/) || [])[1]
    const w = Number((tag.match(/\swidth="([\d.]+)"/) || [])[1])
    const h = Number((tag.match(/\sheight="([\d.]+)"/) || [])[1])
    if (!href || !(w > 0) || !(h > 0)) continue
    const img = new Image()
    img.src = href
    await img.decode()
    const fx = upscaleFactor(img.naturalWidth, w, dpi)
    const fy = upscaleFactor(img.naturalHeight, h, dpi)
    if (fx === 1 && fy === 1) continue
    const cv = document.createElement('canvas')
    cv.width = img.naturalWidth * fx
    cv.height = img.naturalHeight * fy
    const ctx = cv.getContext('2d')
    if (!ctx) continue
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(img, 0, 0, cv.width, cv.height)
    const bigger = cv.toDataURL('image/png')
    out = out.replace(href, () => bigger)
  }
  return out
}

/** Hand a file to the browser's download, as Plotly's own camera button does. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
