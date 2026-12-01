/**
 * What a preset carries, and what it must leave alone.
 *
 * A preset is a LOOK you reuse across plots and projects. The failure it had
 * was not that it saved nothing — it saved the whole style object, title and
 * axis ranges included — so applying one saved on an RMSD plot relabelled a
 * SASA plot "RMSD (nm)" and clipped it to 0.2–0.4 nm. Both are wrong, neither
 * announces itself, and the plot simply looks broken. That is the sort of bug
 * you blame on the preset feature as a whole, which is what happened.
 *
 * Three properties are pinned here:
 *
 *  1. Round-tripping a style through save-then-apply changes nothing about the
 *     look, and changes nothing about the plot either. Both halves matter: the
 *     first is the feature working, the second is the bug staying fixed.
 *
 *  2. A preset saved BEFORE the split still has the plot-specific fields in
 *     it. Stripping on save is not enough on its own — those stored presets
 *     would still clobber — so they have to be ignored on apply as well.
 *
 *  3. `isDefaultStyle` decides whether the default preset may be applied at
 *     mount. If it wrongly says false the default silently never applies; if
 *     it wrongly says true it overwrites a choice the user made. It is a
 *     shallow comparison, so the test also asserts the shape that makes
 *     shallow comparison correct.
 */
import {
  defaultPlotStyle, normalisePlotStyle, presetStyle, mergePreset, isDefaultStyle,
  PLOT_SPECIFIC_FIELDS,
} from '../../components/PlotStyleControls'
import type { PlotStyle } from '../../components/PlotStyleControls'

// defaultPlotStyle() reads CSS custom properties via plotTheme(); stubbing the
// two globals it touches keeps the test on the REAL shipped defaults.
;(globalThis as any).document = { documentElement: {} }
;(globalThis as any).getComputedStyle = () => ({ getPropertyValue: () => '' })

let fails = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) fails++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

/** A styled-up figure: every kind of look field touched, plus plot-specific ones. */
const styled = (): PlotStyle => ({
  ...defaultPlotStyle(),
  // the look
  fontFamily: 'Times New Roman, serif', fontSize: 9, fontBold: true,
  lineWidth: 2.5, lineDash: 'dash',
  markerSymbol: 'diamond', markerSize: 4, markerBorderWidth: 0,
  barOpacity: 0.6, barFillLighten: 0.1,
  showAxisLine: true, axisLineWidth: 2, axisMirror: true,
  tickMarks: 'inside', tickLen: 6,
  showGrid: true, gridColor: '#dddddd', gridWidth: 0.5, gridDash: 'dot',
  showMinorGrid: true, minorPerMajor: 4,
  showZeroLine: false,
  showLegend: true, legendPos: 'bottom', legendReplicas: true,
  colorMode: 'repeat',
  violinInner: 'none',
  exportFormat: 'png', exportDpi: 600,
  exportWidthCm: 8.5, exportHeightCm: 6, exportTarget: 'axes', exportFontPt: 8,
  // this plot, not a look
  title: 'RMSD, chain A', xlabel: 'Time (ns)', ylabel: 'RMSD (nm)',
  xmin: '0', xmax: '500', ymin: '0.2', ymax: '0.4',
})

// ─── 1. What a preset stores ─────────────────────────────────────────────────
console.log('\n1. What a preset stores')

{
  const stored = presetStyle(styled()) as Record<string, any>

  for (const f of PLOT_SPECIFIC_FIELDS) {
    check(`'${f}' is not stored in a preset`, !(f in stored))
  }

  check('every other field IS stored',
    Object.keys(defaultPlotStyle())
      .filter(k => !(PLOT_SPECIFIC_FIELDS as readonly string[]).includes(k))
      .every(k => k in stored),
    `${Object.keys(stored).length} fields`)

  check('the colour-by rule travels with the look',
    stored.colorMode === 'repeat', String(stored.colorMode))

  check('what is drawn inside a violin travels with the look',
    stored.violinInner === 'none', String(stored.violinInner))

  // The export size is part of a journal's house style, like the font.
  check('the export size, text size and dpi travel with the look',
    stored.exportWidthCm === 8.5 && stored.exportHeightCm === 6
    && stored.exportTarget === 'axes' && stored.exportFontPt === 8
    && stored.exportDpi === 600,
    JSON.stringify([stored.exportWidthCm, stored.exportHeightCm, stored.exportFontPt]))

  check('the look itself is stored verbatim',
    stored.fontFamily === 'Times New Roman, serif' && stored.legendPos === 'bottom'
    && stored.minorPerMajor === 4 && stored.showZeroLine === false)

  check('presetStyle does not mutate what it was given',
    styled().title === 'RMSD, chain A')
}

{
  // A preset saved before sizes existed carries a PNG "scale", which never
  // named a resolution. It must load, lose that field, and get the default
  // dpi and an on-screen size — not crash, and not keep a dead setting.
  const legacy = normalisePlotStyle({ exportFormat: 'png', exportScale: 4 }) as any
  check('a legacy preset loads without exportScale',
    !('exportScale' in legacy) && legacy.exportFormat === 'png' && legacy.exportDpi === 300
    && legacy.exportWidthCm === null && legacy.exportTarget === 'axes')
  const silly = normalisePlotStyle({ exportWidthCm: -3, exportFontPt: 900, exportDpi: 'x' }) as any
  check('nonsense sizes are dropped back to "as on screen"',
    silly.exportWidthCm === null && silly.exportFontPt === null && silly.exportDpi === 300)
}

// ─── 2. Round trip: save, then apply somewhere else ──────────────────────────
console.log('\n2. Save then apply')

{
  /** The plot the preset is applied TO: different labels, different range. */
  const target: PlotStyle = {
    ...defaultPlotStyle(),
    title: 'SASA, whole protein', xlabel: 'Time (ns)', ylabel: 'SASA (nm²)',
    xmin: '', xmax: '', ymin: '140', ymax: '190',
  }
  const applied = mergePreset(target, presetStyle(styled()))

  check('the look comes from the preset',
    applied.fontFamily === 'Times New Roman, serif'
    && applied.lineWidth === 2.5
    && applied.tickMarks === 'inside'
    && applied.colorMode === 'repeat'
    && applied.legendPos === 'bottom',
    applied.fontFamily)

  for (const f of PLOT_SPECIFIC_FIELDS) {
    check(`'${f}' is the target plot's own, not the preset's`,
      applied[f] === target[f], `${JSON.stringify(applied[f])}`)
  }

  check('the applied style is complete — no undefined fields',
    Object.entries(applied).every(([, v]) => v !== undefined),
    Object.entries(applied).filter(([, v]) => v === undefined).map(([k]) => k).join(','))

  // Saving the look and applying it back to the SAME plot must be a no-op.
  const same = styled()
  const round = mergePreset(same, presetStyle(same))
  const diff = (Object.keys(same) as (keyof PlotStyle)[]).filter(k => round[k] !== same[k])
  check('a round trip onto the same plot changes nothing at all',
    diff.length === 0, diff.join(','))
}

// ─── 3. Presets saved before the split ───────────────────────────────────────
console.log('\n3. A preset saved before the split')

{
  /*
   * Stripping on save does nothing for presets already on disk — they still
   * carry a title and a range, and would still clobber. The fix has to be on
   * the APPLY side too, and this is the test that says so.
   */
  const legacy = {
    ...styled(),              // including title, labels and ranges
  }
  const target: PlotStyle = {
    ...defaultPlotStyle(),
    title: 'Radius of gyration', ylabel: 'Rg (nm)', ymin: '1.9', ymax: '2.3',
  }
  const applied = mergePreset(target, legacy)

  check('an old preset no longer overwrites the title',
    applied.title === 'Radius of gyration', applied.title)
  check('an old preset no longer overwrites the axis label',
    applied.ylabel === 'Rg (nm)', applied.ylabel)
  check('an old preset no longer clips the axis range',
    applied.ymin === '1.9' && applied.ymax === '2.3',
    `${applied.ymin}..${applied.ymax}`)
  check("but its look still applies",
    applied.lineDash === 'dash' && applied.markerSymbol === 'diamond')
}

{
  // A preset predating a field must not leave it undefined: an undefined
  // marker size is not a default, it is a plot that fails to draw.
  const ancient = { gridColor: '#999999', showGrid: true }
  const applied = mergePreset(defaultPlotStyle(), ancient)
  check('a preset predating a field gets that field defaulted',
    applied.markerSize === defaultPlotStyle().markerSize
    && applied.tickMarks === defaultPlotStyle().tickMarks
    && applied.colorMode === 'condition')
  check('what the ancient preset DID set is kept',
    applied.gridColor === '#999999')

  check('junk instead of a preset does not produce a broken style',
    Object.entries(mergePreset(defaultPlotStyle(), null))
      .every(([, v]) => v !== undefined))
}

// ─── 4. isDefaultStyle, which gates the automatic apply ──────────────────────
console.log('\n4. isDefaultStyle')

{
  check('the shipped defaults are default', isDefaultStyle(defaultPlotStyle()))

  check('a styled figure is not default', !isDefaultStyle(styled()))

  check('one changed field is enough to count as styled',
    !isDefaultStyle({ ...defaultPlotStyle(), markerSize: 7 }))

  /*
   * This is the one that decides whether a default preset ever applies. Having
   * typed an axis label is not a reason to refuse a saved look, so the
   * plot-specific fields must not count as "styled".
   */
  check('typing a title or a range still counts as unstyled',
    isDefaultStyle({
      ...defaultPlotStyle(),
      title: 'RMSD', xlabel: 'Time (ns)', ymin: '0', ymax: '1',
    }))

  check('a normalised empty style is default',
    isDefaultStyle(normalisePlotStyle({})))

  /*
   * isDefaultStyle compares field by field with ===, which is only correct
   * while every design field is a primitive. A nested object or array would
   * compare unequal to its own default and the automatic apply would silently
   * stop happening, with nothing to see.
   */
  const nested = Object.entries(presetStyle(defaultPlotStyle()))
    .filter(([, v]) => v !== null && typeof v === 'object')
    .map(([k]) => k)
  check('every design field is a primitive, as the comparison assumes',
    nested.length === 0, nested.join(','))
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`)
if (fails) process.exit(1)
