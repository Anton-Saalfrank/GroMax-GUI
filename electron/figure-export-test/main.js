'use strict'
/**
 * Does an exported figure come out at the size asked for?
 *
 * Runs the real export code (renderFigure) against real Plotly in a real
 * window, because the part that matters cannot be checked any other way:
 * Plotly chooses its own margins from the text it measures, so whether the
 * AXES box lands at 8.5 x 6 cm is only known after a real layout pass.
 *
 * Pinned:
 *   1. Axes target: the plot area is the requested size to within half a
 *      point, with long tick labels and a legend pushing the margins about.
 *   2. Figure target: the whole figure is the requested size.
 *   3. The SVG states its size in cm; the PNG carries the DPI and has the
 *      pixel count that DPI implies.
 *   4. Text size: the exported ticks are at the requested pt.
 *   5. A heatmap with a colour bar fits too.
 *   6. The on-screen plot is untouched by an export.
 *   7. Nothing is left at screen resolution: a WebGL line and a gapped
 *      heatmap stay sharp at 1200 dpi, measured in pixels against a control
 *      (Plotly's own export of the same plot, which is what this replaced).
 *   8. WebGL traces still stack above SVG ones, as they do on screen.
 *   9. What that costs on a large replica set.
 *
 * FIGTEST_OUT=<dir> writes the exported files there for a look.
 */
const { app, BrowserWindow } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')

const ROOT = path.resolve(__dirname, '..', '..')

app.on('ready', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gromax-figtest-'))
  const esbuild = require(path.join(ROOT, 'node_modules', 'esbuild'))
  esbuild.buildSync({
    entryPoints: [path.join(__dirname, 'entry.ts')], bundle: true, format: 'iife',
    outfile: path.join(tmp, 'fx.js'), logLevel: 'warning',
  })
  fs.copyFileSync(path.join(__dirname, 'page.html'), path.join(tmp, 'page.html'))
  fs.copyFileSync(path.join(ROOT, 'node_modules', 'plotly.js', 'dist', 'plotly.min.js'),
                  path.join(tmp, 'plotly.min.js'))

  const win = new BrowserWindow({
    width: 900, height: 700, show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  })
  await win.loadFile(path.join(tmp, 'page.html'))
  const deadline = Date.now() + 60000
  let res = null
  while (Date.now() < deadline) {
    res = await win.webContents.executeJavaScript('window.__result || null').catch(() => null)
    if (res) break
    await new Promise(r => setTimeout(r, 300))
  }

  let fails = 0
  const check = (name, ok, detail) => {
    if (!ok) fails++
    console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
  }
  if (!res || res.error) {
    check('the test page ran', false, res ? res.error : 'no result in 60 s')
  } else {
    const near = (a, b) => Math.abs(a - b) <= 0.5
    const { a, b, c, d, e1, e2, e3, e4, live } = res
    check('axes target: 8.5 × 6 cm axes box, to half a point',
      near(a.axes.w, a.target.w) && near(a.axes.h, a.target.h),
      `axes ${a.axes.w.toFixed(1)}×${a.axes.h.toFixed(1)} vs ${a.target.w.toFixed(1)}×${a.target.h.toFixed(1)}`)
    check('axes target: the figure is larger by the labels and legend',
      a.outer.w > a.target.w + 40 && a.outer.h > a.target.h + 20, `${a.outer.w}×${a.outer.h}`)
    check('SVG states its size in cm, matching the figure',
      a.svgWidth === `${(a.outer.w / (72 / 2.54)).toFixed(3)}cm`
      && a.viewBox === `0 0 ${a.outer.w} ${a.outer.h}`, `${a.svgWidth} ${a.viewBox}`)
    check('text at the requested 8 pt (ticks scaled from 11)',
      a.tickSizes.length > 0 && a.tickSizes.every(s => Math.abs(s - 8) < 0.01),
      a.tickSizes.slice(0, 4).join(','))
    check('figure target: the whole figure is 17.8 × 8 cm',
      b.outer.w === Math.round(b.target.w) && b.outer.h === Math.round(b.target.h),
      `${b.outer.w}×${b.outer.h}`)
    // ±1: Plotly truncates width × scale rather than rounding it (525 × 300/72
    // = 2187.5 comes out 2187) — 0.08 mm at 300 dpi.
    check('PNG has the pixels 300 dpi implies',
      Math.abs(c.pngW - c.outer.w * 300 / 72) <= 1 && Math.abs(c.pngH - c.outer.h * 300 / 72) <= 1,
      `${c.pngW}×${c.pngH}`)
    check('PNG carries 300 dpi (11811 px/m)', c.ppm === 11811, String(c.ppm))
    check('heatmap with a colour bar: axes fitted', d.converged
      && near(d.axes.w, d.target.w) && near(d.axes.h, d.target.h),
      `axes ${d.axes.w.toFixed(1)}×${d.axes.h.toFixed(1)}`)
    // ── Sharpness ────────────────────────────────────────────────────────
    // A 1 pt line at 1200 dpi is 16.7 px thick. Drawn as a vector, only its
    // two antialiased edges are partial; enlarged from a bitmap, the edges
    // are a gradient many pixels deep.
    check('control: the old WebGL export IS blurred at 1200 dpi (so the measure works)',
      e1.old.partial >= 8, `${e1.old.partial} partial px across the line`)
    check('a WebGL line is sharp at 1200 dpi',
      e1.neu.partial <= 4, `${e1.neu.partial} partial px (was ${e1.old.partial})`)
    check('… and 1 pt thick', Math.abs(e1.neu.ink - e1.targetInk) <= 2,
      `${e1.neu.ink} px inked, ${e1.targetInk.toFixed(1)} expected`)
    check('the SVG has the line as a path, not a picture of it',
      e1.svgImages === 0 && e1.svgLines >= 1, `${e1.svgImages} images, ${e1.svgLines} lines`)
    check('a WebGL line stays above an SVG line drawn after it (as on screen)',
      e2.centre[0] < 40 && e2.centre[1] < 40 && e2.centre[2] < 40 && e2.data0 === 'scattergl',
      `centre ${e2.centre}`)
    // 6 columns → 5 boundaries across a row; 4 rows → 3 gap lines down a
    // column. Antialiasing allows a pixel or two at each.
    check('control: the old gapped-heatmap export IS blurred at 1200 dpi',
      e3.old.rowPartial >= 20, `${e3.old.rowPartial} partial px across a row`)
    check('heatmap cells sharp at 1200 dpi (across a row)',
      e3.neu.rowPartial <= 10, `${e3.neu.rowPartial} partial px (was ${e3.old.rowPartial})`)
    check('heatmap row gaps sharp and all present (down a column)',
      e3.neu.colPartial <= 12 && e3.neu.colWhiteRuns >= 3,
      `${e3.neu.colPartial} partial px, ${e3.neu.colWhiteRuns} white runs (was ${e3.old.colPartial} partial)`)
    check('SVG: the cells are an enlarged exact bitmap (whole pixels per cell)',
      e3.imgW >= 6 * 2 && e3.imgW % 6 === 0 && e3.imgH % 4 === 0 && e3.pixelated,
      `${e3.imgW}×${e3.imgH} for 6×4 cells`)
    check('the live heatmap keeps its gaps', e3.liveGap === 1 && e3.liveTraces === 1)
    check('a large replica set exports in reasonable time',
      e4.svgMs < 15000 && e4.pngMs < 15000,
      `SVG ${(e4.svgMs / 1000).toFixed(1)} s (${e4.svgMB.toFixed(1)} MB), `
      + `PNG 1200 dpi ${(e4.pngMs / 1000).toFixed(1)} s — 20×2000-frame lines + 30 000 points`)
    check('the on-screen plot is untouched',
      live.w === 800 && live.h === 480 && live.font === 11 && live.traces === 3,
      JSON.stringify(live))
    if (process.env.FIGTEST_OUT) {
      fs.mkdirSync(process.env.FIGTEST_OUT, { recursive: true })
      fs.writeFileSync(path.join(process.env.FIGTEST_OUT, 'axes_8.5x6.svg'), a.svg)
      fs.writeFileSync(path.join(process.env.FIGTEST_OUT, 'heatmap.svg'), d.svg)
      fs.writeFileSync(path.join(process.env.FIGTEST_OUT, 'figure_300dpi.png'),
                       Buffer.from(c.pngB64, 'base64'))
    }
  }
  console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`)
  fs.rmSync(tmp, { recursive: true, force: true })
  app.exit(fails ? 1 : 0)
})
