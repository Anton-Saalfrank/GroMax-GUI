/**
 * Export a plot at a chosen physical size, with a preview of exactly that.
 *
 * THE PREVIEW IS THE FILE. It is rendered by the same function that writes the
 * export, at the same size and text size, so a legend that wraps or a tick
 * label that collides shows up here rather than in the journal proof. It sits
 * on white because that is what it will be printed on.
 */
import React, { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import {
  type FigureExport, normaliseFigureExport, pxToCm, describeCm, exportFileName,
} from '../../lib/figureExport'
import { renderFigure, saveBlob, type RenderedFigure } from './renderFigure'

export function ExportDialog({ Plotly, gd, settings, onSave, onClose, scope }: {
  Plotly: any
  /** The live plot's graph div. */
  gd: any
  settings: FigureExport
  /** Remember the settings used, on export. */
  onSave: (s: FigureExport) => void
  onClose: () => void
  /** Where the settings are remembered, said once in the dialog. */
  scope: string
}) {
  /*
   * `raw` is what is in the boxes, `d` what is used. Kept apart so a value is
   * never rewritten while it is being typed: "1" on the way to "10 pt" is out
   * of range, and normalising it on the spot would clear the box.
   */
  const [raw, setRaw] = useState<FigureExport>(() => normaliseFigureExport(settings))
  const d = useMemo(() => normaliseFigureExport(raw), [raw])
  const [preview, setPreview] = useState<RenderedFigure | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const full = gd?._fullLayout
  const screen = full?._size
    ? { figW: full.width as number, figH: full.height as number,
        axW: full._size.w as number, axH: full._size.h as number,
        font: Number(full.font?.size) || 12 }
    : null

  // Re-rendered a moment after typing stops, not on every keystroke: a
  // layout pass on a large heatmap is not free.
  useEffect(() => {
    let cancelled = false
    const t = setTimeout(async () => {
      try {
        const r = await renderFigure(Plotly, gd, d, 'svg')
        if (!cancelled) { setPreview(r); setError(null) }
      } catch (e: any) {
        if (!cancelled) setError(String(e?.message || e))
      }
    }, 220)
    return () => { cancelled = true; clearTimeout(t) }
  }, [d, gd, Plotly])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const doExport = async () => {
    setBusy(true)
    try {
      const r = await renderFigure(Plotly, gd, d, d.format)
      saveBlob(r.blob, exportFileName(gd?.layout?.title, d,
        { wCm: pxToCm(r.outer.w), hCm: pxToCm(r.outer.h) }))
      if (d.format === 'png') setTimeout(() => URL.revokeObjectURL(r.previewUrl), 10_000)
      onSave(d)
      onClose()
    } catch (e: any) {
      setError(String(e?.message || e))
    } finally {
      setBusy(false)
    }
  }

  const num = (v: string): number | null =>
    v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v)
  const set = (patch: Partial<FigureExport>) => setRaw(x => ({ ...x, ...patch }))

  const onScreenCm = screen
    ? (d.target === 'axes'
        ? { w: pxToCm(screen.axW), h: pxToCm(screen.axH) }
        : { w: pxToCm(screen.figW), h: pxToCm(screen.figH) })
    : null

  const fitOf = (r: RenderedFigure) => Math.min(540 / r.outer.w, 380 / r.outer.h)

  const label: React.CSSProperties = {
    display: 'block', fontSize: 10, color: 'var(--text-muted)', marginBottom: 3,
    textTransform: 'uppercase',
  }
  const box: React.CSSProperties = {
    width: '100%', padding: '4px 6px', fontSize: 12, fontFamily: 'var(--font-mono)',
    border: '1px solid var(--border)', borderRadius: 4,
    background: 'var(--bg)', color: 'var(--text)',
  }

  return createPortal(
    <div onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}
         style={{ position: 'fixed', inset: 0, zIndex: 2000, background: 'rgba(0,0,0,0.45)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  padding: 16 }}>
      <div role="dialog" aria-label="Export figure"
           style={{ width: 'min(860px, 100%)', maxHeight: '100%', overflow: 'auto',
                    background: 'var(--bg-panel, var(--bg-surface))', color: 'var(--text)',
                    border: '1px solid var(--border)', borderRadius: 'var(--radius-lg, 8px)',
                    padding: 18, boxShadow: '0 12px 40px rgba(0,0,0,0.35)' }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 14 }}>Export figure</h3>
          <button onClick={onClose} title="Close (Esc)"
                  style={{ marginLeft: 'auto', background: 'transparent', border: 'none',
                           color: 'var(--text-muted)', cursor: 'pointer', padding: 2 }}>
            <X size={16} />
          </button>
        </div>

        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
          {/* ── Settings ─────────────────────────────────────────────── */}
          <div style={{ flex: '1 1 250px', minWidth: 230, display: 'grid',
                        gridTemplateColumns: '1fr 1fr', gap: 10, alignContent: 'start' }}>
            <div style={{ gridColumn: 'span 2' }}>
              <label style={label}>Size of</label>
              <select value={d.target} onChange={e => set({ target: e.target.value as any })}
                      style={box}
                      title={'The axes box is what lines up between panels; the whole '
                           + 'figure adds whatever the labels, colour bar and legend need.'}>
                <option value="axes">the axes box (x and y axis length)</option>
                <option value="figure">the whole figure</option>
              </select>
            </div>
            <div>
              <label style={label}>Width (cm)</label>
              <input type="number" step="0.1" min="0.5" style={box}
                     placeholder={onScreenCm ? onScreenCm.w.toFixed(1) : ''}
                     value={raw.widthCm ?? ''} onChange={e => set({ widthCm: num(e.target.value) })} />
            </div>
            <div>
              <label style={label}>Height (cm)</label>
              <input type="number" step="0.1" min="0.5" style={box}
                     placeholder={onScreenCm ? onScreenCm.h.toFixed(1) : ''}
                     value={raw.heightCm ?? ''} onChange={e => set({ heightCm: num(e.target.value) })} />
            </div>
            <div>
              <label style={label}>Text (pt)</label>
              <input type="number" step="0.5" min="4" style={box}
                     placeholder={screen ? String(screen.font) : ''}
                     value={raw.fontPt ?? ''} onChange={e => set({ fontPt: num(e.target.value) })}
                     title={'The base text size in the exported file. Titles and other '
                          + 'text keep their size relative to it.'} />
            </div>
            <div>
              <label style={label}>Format</label>
              <select value={d.format} onChange={e => set({ format: e.target.value as any })} style={box}>
                <option value="svg">SVG (vector)</option>
                <option value="png">PNG (raster)</option>
              </select>
            </div>
            {d.format === 'png' && (
              <div>
                <label style={label}>Resolution (dpi)</label>
                <select value={d.dpi} onChange={e => set({ dpi: Number(e.target.value) })} style={box}>
                  {[150, 300, 600, 1200].map(v => <option key={v} value={v}>{v}</option>)}
                </select>
              </div>
            )}
            <div style={{ gridColumn: 'span 2', fontSize: 10, lineHeight: 1.55,
                          color: 'var(--text-muted)' }}>
              Empty fields keep the on-screen value (shown greyed). Sizes are
              real: the file opens at this size in Illustrator, Inkscape, Word or
              PowerPoint, and a line or font of 1 is 1 pt.
              <br />{scope}
            </div>
          </div>

          {/* ── Preview ──────────────────────────────────────────────── */}
          <div style={{ flex: '2 1 380px', minWidth: 280 }}>
            <div style={{ background: '#ffffff', border: '1px solid var(--border)',
                          borderRadius: 6, padding: 10, minHeight: 200,
                          display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {preview
                // Fitted to the box at its own aspect ratio: at print size an
                // 8 cm figure is postage-stamp small on screen and a poster
                // panel would not fit at all. The scale is stated below.
                ? <img src={preview.previewUrl} alt="Export preview"
                       style={{ width: preview.outer.w * fitOf(preview),
                                height: preview.outer.h * fitOf(preview),
                                maxWidth: '100%', objectFit: 'contain' }} />
                : <span style={{ fontSize: 11, color: '#888' }}>{error ? '' : 'Rendering…'}</span>}
            </div>
            {preview && (
              <div style={{ fontSize: 11, marginTop: 6, lineHeight: 1.6,
                            color: 'var(--text-secondary)' }}>
                Figure <strong>{describeCm(preview.outer.w, preview.outer.h)}</strong>
                {' · '}axes {describeCm(preview.axes.w, preview.axes.h)}
                {' · '}text {(d.fontPt ?? screen?.font ?? 12)} pt
                {d.format === 'png' && <> · {Math.floor(preview.outer.w * d.dpi / 72)} ×{' '}
                  {Math.floor(preview.outer.h * d.dpi / 72)} px</>}
                {' · '}shown at {Math.round(fitOf(preview) / (96 / 72) * 100)}% of print size
                {!preview.converged && (
                  <div style={{ color: 'var(--amber, #f7d24f)' }}>
                    The axes could not be made exactly that size — the labels and
                    legend need more room than the figure allows. Shrink the text
                    or move the legend inside the plot.
                  </div>
                )}
              </div>
            )}
            {error && (
              <div style={{ fontSize: 11, marginTop: 6, color: 'var(--red, #e06c6c)' }}>{error}</div>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
          <button onClick={onClose}
                  style={{ padding: '6px 14px', borderRadius: 6, fontSize: 12,
                           background: 'var(--bg-surface)', color: 'var(--text-secondary)',
                           border: '1px solid var(--border)', cursor: 'pointer' }}>
            Cancel
          </button>
          <button onClick={doExport} disabled={busy || !screen}
                  style={{ padding: '6px 14px', borderRadius: 6, fontSize: 12, fontWeight: 600,
                           background: 'var(--accent)', color: '#fff', border: '1px solid transparent',
                           cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}>
            {busy ? 'Exporting…' : `Export ${d.format.toUpperCase()}`}
          </button>
        </div>
      </div>
    </div>,
    document.body)
}
