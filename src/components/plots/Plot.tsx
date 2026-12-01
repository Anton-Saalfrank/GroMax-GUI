/**
 * The Plot component, built on a PARTIAL Plotly bundle.
 *
 * WHY NOT `import Plot from 'react-plotly.js'`
 * That pulls the full plotly.js distribution — every trace type the library
 * has, including the map traces (scattermapbox, choroplethmapbox,
 * densitymapbox). Those drag in maplibre-gl, which this app has never had a
 * use for: there is not one map trace anywhere in the codebase, and a
 * trajectory analyser is unlikely to grow one.
 *
 * It was not free dead weight. maplibre-gl 4.7.1 carries a CRITICAL advisory
 * (XSS sanitizer bypass in DOM.sanitize via live NamedNodeMap removal skip),
 * reachable only through a map trace — so the vulnerable code was shipped in
 * every build while being unreachable by any user action. Shipping it at all
 * is the thing worth fixing, and upgrading plotly across two major versions to
 * carry a patched maplibre would have been a large API risk taken on behalf of
 * code we do not run.
 *
 * Registering only the traces actually used removes maplibre from the bundle
 * entirely, and takes probe-image-size (its own advisory) out of the graph with
 * it. Measured: 4.35 MB for plotly.min.js against 1.37 MB for this bundle.
 *
 * ADDING A TRACE TYPE
 * If a plot ever needs a type not registered below, Plotly will not render it
 * and will say so in the console. Import it from 'plotly.js/lib/<type>' and add
 * it to the register call — that is the whole change. Only the map traces are
 * deliberately out of bounds.
 *
 * Everything else — layout, shapes, annotations, the modebar, and SVG/PNG
 * export through the camera button — lives in core and is unaffected.
 *
 * EXPORT AT A SIZE — WHY IT IS HERE
 * Every plot in the app is drawn through this component, so this is the one
 * place where "export at 8.5 × 6 cm" can be offered on all of them at once,
 * and the only place where it cannot be forgotten on the next plot someone
 * adds. Plotly's own camera button is swapped for one that opens the export
 * dialog (see ExportDialog and lib/figureExport). Everything else is passed
 * straight through.
 *
 * Where the settings live is the caller's choice: Plot Studio passes its own
 * (they are part of a figure style and travel with presets); every other plot
 * uses the project's, from the store.
 */
import { useCallback, useMemo, useRef, useState } from 'react'
import Plotly from 'plotly.js/lib/core'
import bar from 'plotly.js/lib/bar'
import heatmap from 'plotly.js/lib/heatmap'
import histogram from 'plotly.js/lib/histogram'
import histogram2dcontour from 'plotly.js/lib/histogram2dcontour'
import scatter from 'plotly.js/lib/scatter'
import scattergl from 'plotly.js/lib/scattergl'
import createPlotlyComponent from 'react-plotly.js/factory'
import type { PlotParams } from 'react-plotly.js'
import { useStore } from '../../store'
import type { FigureExport } from '../../lib/figureExport'
import { ExportDialog } from './ExportDialog'

// The six types this app draws. `scattergl` matters as much as `scatter`:
// the Compare tab switches to it for large replica sets.
Plotly.register([
  bar,
  heatmap,
  histogram,
  histogram2dcontour,
  scatter,
  scattergl,
])

const RawPlot = createPlotlyComponent(Plotly)

export type ExportablePlotProps = PlotParams & {
  /** Export settings to use instead of the project's (Plot Studio's own). */
  exportSettings?: FigureExport
  onExportSettings?: (s: FigureExport) => void
}

export default function Plot(props: ExportablePlotProps) {
  const { exportSettings, onExportSettings, config, ...rest } = props
  const projectSettings = useStore(st => st.figureExport)
  const setProjectSettings = useStore(st => st.setFigureExport)
  const [gd, setGd] = useState<any>(null)
  const gdRef = useRef<any>(null)

  const openExport = useCallback((graphDiv: any) => {
    setGd(graphDiv || gdRef.current)
  }, [])

  /*
   * Memoised on the caller's config. A new config object on every render
   * would make react-plotly hand Plotly a "changed" config each time, and
   * Plotly answers a config change with a full redraw.
   */
  const merged = useMemo(() => ({
    ...(config || {}),
    modeBarButtonsToRemove: [...((config as any)?.modeBarButtonsToRemove || []), 'toImage'],
    modeBarButtonsToAdd: [
      {
        name: 'exportFigure',
        title: 'Export figure — size in cm, SVG or PNG',
        icon: (Plotly as any).Icons.camera,
        click: (graphDiv: any) => openExport(graphDiv),
      },
      ...((config as any)?.modeBarButtonsToAdd || []),
    ],
  }), [config, openExport])

  const remember = (graphDiv: any) => { gdRef.current = graphDiv }

  return (
    <>
      <RawPlot
        {...rest}
        config={merged}
        onInitialized={(fig: any, graphDiv: any) => {
          remember(graphDiv); (rest as any).onInitialized?.(fig, graphDiv)
        }}
        onUpdate={(fig: any, graphDiv: any) => {
          remember(graphDiv); (rest as any).onUpdate?.(fig, graphDiv)
        }}
      />
      {gd && (
        <ExportDialog
          Plotly={Plotly}
          gd={gd}
          settings={exportSettings ?? projectSettings}
          onSave={onExportSettings ?? setProjectSettings}
          onClose={() => setGd(null)}
          scope={exportSettings
            ? 'Remembered in this figure style — saved with a preset.'
            : 'Remembered for every plot in this project.'}
        />
      )}
    </>
  )
}
