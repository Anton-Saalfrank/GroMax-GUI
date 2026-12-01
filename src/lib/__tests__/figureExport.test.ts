/**
 * Exporting at a physical size: units, text scaling, axes fitting, and the
 * size written into the file.
 *
 * The real Plotly render — that the axes box actually comes out at the size
 * asked for — is checked in a real window by electron/figure-export-test.
 * This file covers everything that can be checked without one.
 */
import {
  DEFAULT_FIGURE_EXPORT, PX_PER_CM, cmToPx, pxToCm, normaliseFigureExport,
  baseFontSize, scaleFonts, targetSize, nextOuter, axesConverged,
  svgWithPhysicalSize, crc32, pngWithDpi, exportFileName, describeCm,
  vectorTraces, gapSegments, upscaleFactor,
} from '../figureExport'

let fails = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) fails++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}
const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps

console.log('1. units: one layout pixel is one point')
check('2.54 cm is 72 px (one inch)', close(cmToPx(2.54), 72))
check('8.5 cm column', close(cmToPx(8.5), 8.5 * 72 / 2.54), cmToPx(8.5).toFixed(2))
check('round trip', close(pxToCm(cmToPx(17.8)), 17.8))
check('PX_PER_CM', close(PX_PER_CM, 28.346456692913385))
check('describeCm', describeCm(cmToPx(8.5), cmToPx(6)) === '8.5 × 6.0 cm')

console.log('2. settings')
{
  const d = normaliseFigureExport(undefined)
  check('defaults: on-screen size, axes box, SVG, 300 dpi',
    JSON.stringify(d) === JSON.stringify(DEFAULT_FIGURE_EXPORT)
    && d.target === 'axes' && d.format === 'svg' && d.dpi === 300)
  const n = normaliseFigureExport({ widthCm: '8.5', heightCm: 6, target: 'figure',
                                    format: 'png', dpi: 600, fontPt: '8' })
  check('typed strings accepted', n.widthCm === 8.5 && n.fontPt === 8 && n.dpi === 600)
  const bad = normaliseFigureExport({ widthCm: 0, heightCm: -1, fontPt: 2, dpi: 10,
                                      target: 'bogus', format: 'gif' })
  check('out of range → as on screen, not an error',
    bad.widthCm === null && bad.heightCm === null && bad.fontPt === null)
  check('bad dpi/target/format → defaults',
    bad.dpi === 300 && bad.target === 'axes' && bad.format === 'svg')
  check('empty string is "as on screen"', normaliseFigureExport({ widthCm: '' }).widthCm === null)
}

console.log('3. text scaling')
{
  const z = [[1, 2], [3, 4]]
  const layout = {
    font: { size: 10, color: '#000' },
    title: { text: 'T', font: { size: 14 } },
    xaxis: { tickfont: { size: 9 }, title: { text: 'x', font: { size: 12 } }, range: [0, 5] },
    legend: { font: { size: 10 } },
    annotations: [{ text: 'a', font: { size: 8 } }],
  }
  const data = [{ z, type: 'heatmap', colorbar: { tickfont: { size: 9 }, title: { font: { size: 11 } } } }]
  const L = scaleFonts(layout, 0.8)
  const D = scaleFonts(data, 0.8)
  check('base font scaled', L.font.size === 8)
  check('title, tick, axis title, legend, annotation scaled',
    L.title.font.size === 11.2 && L.xaxis.tickfont.size === 7.2
    && L.xaxis.title.font.size === 9.6 && L.legend.font.size === 8
    && L.annotations[0].font.size === 6.4)
  check('colour bar fonts on a trace scaled',
    D[0].colorbar.tickfont.size === 7.2 && D[0].colorbar.title.font.size === 8.8)
  check('non-font numbers untouched', L.xaxis.range[1] === 5 && L.font.color === '#000')
  check('input not mutated', layout.font.size === 10 && layout.xaxis.tickfont.size === 9)
  check('a large matrix is shared, not copied', D[0].z[0] === z[0])
  const same = scaleFonts(layout, 1)
  check('factor 1 still returns a COPY (the export never writes into the live plot)',
    same !== layout && same.xaxis !== layout.xaxis && same.font.size === 10)
  check('baseFontSize', baseFontSize(layout) === 10 && baseFontSize({}) === 12)
}

console.log('4. size targets and axes fitting')
{
  const screen = { figW: 800, figH: 480, axW: 680, axH: 380 }
  const t = targetSize({ ...DEFAULT_FIGURE_EXPORT, widthCm: 8.5, heightCm: 6 }, screen)
  check('cm become layout px', close(t.w, cmToPx(8.5)) && close(t.h, cmToPx(6)))
  const tScreen = targetSize(DEFAULT_FIGURE_EXPORT, screen)
  check('empty → the on-screen AXES when sizing the axes', tScreen.w === 680 && tScreen.h === 380)
  const tFig = targetSize({ ...DEFAULT_FIGURE_EXPORT, target: 'figure' }, screen)
  check('empty → the on-screen FIGURE when sizing the figure', tFig.w === 800 && tFig.h === 480)

  // A Plotly-like layout engine: the left margin grows with the axis length
  // (more ticks fit, the labels get longer), so a single correction is off.
  const lay = (W: number, H: number) => {
    const l = 50 + Math.floor((W - 50) / 120) * 3
    const b = 40 + Math.floor((H - 40) / 150) * 2
    return { w: W - l - 20, h: H - b - 30 }
  }
  let outer = { w: Math.round(t.w + 120), h: Math.round(t.h + 100) }
  let steps = 0, m = lay(outer.w, outer.h)
  while (!axesConverged(t, m) && steps < 6) {
    outer = nextOuter(t, outer, m); m = lay(outer.w, outer.h); steps++
  }
  // Integer figure sizes can only land within half a pixel of a fractional
  // target; that is 0.18 mm, which is what "converged" allows.
  check('converges on a layout whose margins move with size',
    axesConverged(t, m), `${steps} steps, axes ${m.w}×${m.h} vs ${t.w.toFixed(1)}×${t.h.toFixed(1)}`)
  check('never proposes a degenerate figure', nextOuter(t, { w: 5, h: 5 }, { w: 900, h: 900 }).w >= 10)
}

console.log('5. the size is written into the SVG')
{
  const svg = '<svg class="main-svg" xmlns="http://www.w3.org/2000/svg" width="241" height="170" style="x"><g><svg width="5" height="5"/></g></svg>'
  const out = svgWithPhysicalSize(svg, 241, 170)
  const root = out.match(/<svg\b[^>]*>/)![0]
  check('width and height in cm', /width="8\.502cm"/.test(root) && /height="5\.997cm"/.test(root), root)
  check('pixel grid kept as the viewBox', /viewBox="0 0 241 170"/.test(root))
  check('other attributes kept', /class="main-svg"/.test(root) && /xmlns=/.test(root) && /style="x"/.test(root))
  check('only the ROOT element changed', out.includes('<svg width="5" height="5"/>'))
  const withVb = svgWithPhysicalSize('<svg viewBox="1 2 3 4" width="10" height="10"></svg>', 10, 10)
  check('an existing viewBox is replaced, not duplicated',
    (withVb.match(/viewBox/g) || []).length === 1 && withVb.includes('viewBox="0 0 10 10"'))
}

console.log('6. the DPI is written into the PNG')
{
  const enc = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0))
  check('crc32 check value', crc32(enc('123456789')) === 0xcbf43926)
  check('crc32 of IEND', crc32(enc('IEND')) === 0xae426082)

  const chunk = (type: string, data: number[]) => {
    const body = Uint8Array.from([...enc(type), ...data])
    const out = new Uint8Array(12 + data.length)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, data.length); out.set(body, 4); dv.setUint32(8 + data.length, crc32(body))
    return out
  }
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  const ihdr = chunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])
  const idat = chunk('IDAT', [1, 2, 3])
  const iend = chunk('IEND', [])
  const png = Uint8Array.from([...sig, ...ihdr, ...idat, ...iend])

  const out = pngWithDpi(png, 300)
  const dv = new DataView(out.buffer)
  const typeAt = (p: number) => String.fromCharCode(out[p + 4], out[p + 5], out[p + 6], out[p + 7])
  check('pHYs placed straight after IHDR', typeAt(33) === 'pHYs')
  check('300 dpi = 11811 pixels per metre, both axes, unit metre',
    dv.getUint32(41) === 11811 && dv.getUint32(45) === 11811 && out[49] === 1)
  check('pHYs CRC valid', dv.getUint32(50) === crc32(out.subarray(37, 50)))
  check('the rest of the file follows intact', typeAt(54) === 'IDAT'
    && out.length === png.length + 21)
  const twice = pngWithDpi(out, 600)
  const count = (b: Uint8Array) => {
    let n = 0
    for (let i = 0; i + 3 < b.length; i++)
      if (b[i] === 0x70 && b[i + 1] === 0x48 && b[i + 2] === 0x59 && b[i + 3] === 0x73) n++
    return n
  }
  check('re-stamping replaces the pHYs rather than adding a second', count(twice) === 1
    && new DataView(twice.buffer).getUint32(41) === Math.round(600 / 0.0254))
  check('a non-PNG is returned unchanged', pngWithDpi(Uint8Array.from([1, 2, 3]), 300).length === 3)
}

console.log('7. file names')
{
  const s = { ...DEFAULT_FIGURE_EXPORT }
  check('from the title, with size', exportFileName({ text: 'RMSD <b>chain A</b>' }, s,
    { wCm: 10.94, hCm: 8.1 }) === 'RMSD_chain_A_10.9x8.1cm.svg')
  check('no title → figure', exportFileName('', { ...s, format: 'png' }) === 'figure.png')
  check('path characters removed', !/[/\\:]/.test(exportFileName('a/b\\c:d', s)))
  check('Greek and subscripts kept', exportFileName('Rg (Å) α-helix', s).startsWith('Rg_Å_α-helix'))
}

console.log('8. nothing left at screen resolution')
{
  const data: any[] = [
    { type: 'scatter', name: 'band' },
    { type: 'scattergl', name: 'rep 1', line: { width: 1 } },
    { type: 'histogram2dcontour', name: 'density', zorder: 2 },
    { type: 'scattergl', name: 'rep 2' },
    { type: 'heatmap' },
  ]
  const v = vectorTraces(data)
  check('WebGL traces become SVG scatter, nothing else changes type',
    v.map(t => t.type).join() === 'scatter,scatter,histogram2dcontour,scatter,heatmap')
  check('… above every SVG trace, as WebGL is on screen', v[1].zorder === 3 && v[3].zorder === 3)
  check('… in their own data order (one shared layer)', v[1].zorder === v[3].zorder)
  check('… with everything else about them kept', v[1].line.width === 1 && v[1].name === 'rep 1')
  check('input not mutated', data[1].type === 'scattergl' && data[1].zorder === undefined)
  check('SVG traces are passed through as they are', v[0] === data[0] && v[2] === data[2])
  check('nothing to convert → nothing changed', vectorTraces<any>([{ type: 'bar' }])[0].zorder === undefined)

  // Four rows with edges at 205.5 … 209.5: three gaps between them.
  const g = gapSegments([205.5, 206.5, 207.5, 208.5, 209.5], [0, 10], 'y')
  check('one line per INNER row boundary, outer edges left alone',
    JSON.stringify(g.y) === JSON.stringify([206.5, 206.5, null, 207.5, 207.5, null, 208.5, 208.5, null]))
  check('each spanning the map', g.x[0] === 0 && g.x[1] === 10 && g.x[2] === null)
  const gx = gapSegments([0, 1, 2], [205.5, 209.5], 'x')
  check('column gaps are vertical', JSON.stringify(gx.x) === JSON.stringify([1, 1, null])
    && gx.y[0] === 205.5 && gx.y[1] === 209.5)
  check('one row → no gaps', gapSegments([0, 1], [0, 1], 'y').x.length === 0)

  // An 11-row DSSP map 6 cm tall (170 pt) at 600 dpi: 1417 px → 129 per row.
  check('enlarged to the dpi asked for, in whole pixels per cell',
    upscaleFactor(11, 170, 600) === 129)
  check('already fine enough → left alone', upscaleFactor(5000, 170, 600) === 1)
  check('capped, so a big map cannot make a giant image',
    upscaleFactor(1500, 340, 1200) * 1500 <= 8000 && upscaleFactor(1500, 340, 1200) >= 1)
  check('nonsense sizes → 1', upscaleFactor(0, 100, 600) === 1 && upscaleFactor(10, NaN, 600) === 1)
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`)
if (fails) process.exit(1)
