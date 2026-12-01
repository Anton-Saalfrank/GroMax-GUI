/**
 * The stretch of each run the Averages chart averages over.
 *
 * ALWAYS VISIBLE IN THIS MODE, and it states the window even when the window
 * is the full length. A bar chart gives no clue how much trajectory went into
 * each bar — a condition averaged over 5 µs and one averaged over 3 draw
 * identically — so a restriction hidden behind a menu would be a figure that
 * silently means something other than it appears to. The line under the
 * controls is the point of the component as much as the inputs are.
 *
 * THE SAME WINDOW FOR VIOLINS
 * In violin mode it picks the frames each violin is built from, rather than
 * the frames a bar averages. The wording follows (`purpose`); the window does
 * not, so switching between bars and violins never changes what is compared.
 *
 * WHAT IT DOES NOT TOUCH
 * The Overlay traces. There, a mean band is already truncated to the shortest
 * run at each frame and every run is drawn at its own length, so there is
 * nothing to make comparable. Here one number stands for a whole trajectory,
 * and that number is only comparable between runs of equal length.
 */
import type React from 'react'
import { describeWindow, isFullWindow, shortestEnd, longestEnd } from '../../lib/avgWindow'
import type { AvgWindow, WindowCoverage } from '../../lib/avgWindow'

export function AvgWindowControls({
  window: w, onChange, replicas, fallbackX, coverage, unit = 'ns',
  purpose = 'average',
}: {
  window: AvgWindow
  onChange: (w: AvgWindow) => void
  /** Every run on the chart, for the presets and the placeholders. */
  replicas: { x?: number[]; y: number[] }[]
  fallbackX?: number[] | null
  coverage: WindowCoverage
  unit?: string
  /** What the window feeds: a bar's mean, or a violin's frames. Wording only. */
  purpose?: 'average' | 'distribution'
}) {
  const dist = purpose === 'distribution'
  const short = shortestEnd(replicas, fallbackX)
  const long = longestEnd(replicas, fallbackX)
  /*
   * Runs of unequal length are the reason this control exists, so say when
   * they are present. 1% of the longest, so a stride's worth of difference
   * between otherwise matched runs does not read as a warning.
   */
  const ragged = short !== null && long !== null && long - short > long * 0.01

  const box: React.CSSProperties = {
    width: 92, padding: '3px 6px', fontSize: 11,
    border: '1px solid var(--border)', borderRadius: 4,
    background: 'var(--bg)', color: 'var(--text)',
    fontFamily: 'var(--font-mono)',
  }
  const preset: React.CSSProperties = {
    padding: '3px 8px', borderRadius: 4, fontSize: 10, cursor: 'pointer',
    background: 'var(--bg-elevated)', color: 'var(--text-secondary)',
    border: '1px solid var(--border)',
  }

  const num = (v: string): number | null =>
    v.trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v)

  const fmt = (v: number | null) =>
    v === null ? '—' : String(Number(v.toFixed(2)))

  return (
    <div style={{
      marginBottom: 14, padding: '10px 12px', borderRadius: 'var(--radius)',
      background: 'var(--bg-surface)', border: '1px solid var(--border)',
      // Flagged when the runs are ragged AND nothing has been done about it:
      // that is the case where the chart is misleading rather than merely
      // unrestricted.
      borderColor: ragged && isFullWindow(w) ? 'var(--amber, #f7d24f)' : undefined,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8,
                    flexWrap: 'wrap', fontSize: 11 }}>
        <span style={{ fontSize: 10, color: 'var(--text-muted)',
                       textTransform: 'uppercase' }}>
          {dist ? 'Frames from' : 'Average over'}
        </span>

        <input type="number" step="any" style={box}
               placeholder={fmt(0)}
               value={w.from ?? ''}
               onChange={e => onChange({ ...w, from: num(e.target.value) })} />
        <span style={{ color: 'var(--text-muted)' }}>to</span>
        <input type="number" step="any" style={box}
               placeholder={fmt(long)}
               value={w.to ?? ''}
               onChange={e => onChange({ ...w, to: num(e.target.value) })} />
        <span style={{ color: 'var(--text-muted)' }}>{unit}</span>

        {short !== null && (
          <button style={preset}
                  onClick={() => onChange({ from: null, to: short })}
                  title={`End at ${fmt(short)} ${unit}, where the shortest run `
                       + `ends. Every run then contributes the same stretch, `
                       + `which is the longest window that is true of.`}>
            match shortest run
          </button>
        )}
        {!isFullWindow(w) && (
          <button style={preset} onClick={() => onChange({ from: null, to: null })}
                  title="Average each run over its own full length">
            full length
          </button>
        )}
      </div>

      {/*
        What the window actually did. Counts, not just the bounds: "0–1000 ns"
        does not tell you that it threw away four runs, and a bar resting on
        six runs looks exactly like one resting on ten.
      */}
      <div style={{ marginTop: 7, fontSize: 10, lineHeight: 1.6,
                    color: 'var(--text-muted)' }}>
        {dist ? 'Distribution of' : 'Averaging'}{' '}
        <strong>{describeWindow(w, unit)}</strong> of{' '}
        {coverage.usable} run{coverage.usable === 1 ? '' : 's'}
        {coverage.frames > 0 && <> · {coverage.frames.toLocaleString()} frames</>}
        {coverage.dropped > 0 && (
          <span style={{ color: 'var(--amber, #f7d24f)' }}>
            {' '}· {coverage.dropped} run{coverage.dropped === 1 ? '' : 's'} have
            no frames in this window and {coverage.dropped === 1 ? 'is' : 'are'}{' '}
            left out
          </span>
        )}
        {coverage.unwindowed > 0 && (
          <span style={{ color: 'var(--amber, #f7d24f)' }}>
            {' '}· {coverage.unwindowed} run{coverage.unwindowed === 1 ? '' : 's'}{' '}
            have no time axis, so the window could not be applied to{' '}
            {coverage.unwindowed === 1 ? 'it' : 'them'}
          </span>
        )}
        {ragged && isFullWindow(w) && (
          <>
            <br />
            The runs are not the same length — the shortest ends at{' '}
            {fmt(short)} {unit}, the longest at {fmt(long)} {unit}.{' '}
            {dist
              ? <>Each violin currently covers its run's own length, so the
                longer runs include later stretches the shorter ones never
                reached — part of any difference between their shapes is then
                time, not the system.</>
              : <>Each bar currently averages each run over its own length, so
                part of the spread between the dots is the difference in run
                length rather than in the measurement.</>}
          </>
        )}
        <br />
        The statistics below use this same window.
      </div>
    </div>
  )
}
