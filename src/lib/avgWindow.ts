/**
 * The stretch of trajectory an average is taken over.
 *
 * WHY THIS EXISTS
 * A bar on the Averages chart is one number per run: the time-average of its
 * whole trajectory. That is only a fair comparison when the runs are the same
 * length. With ten replicas per condition of which three were extended by 2 µs,
 * those three average over 5 µs and the rest over 3, so the condition's bar
 * mixes two different questions and the spread between the dots is partly just
 * the difference in run length. Restricting every run to a common window makes
 * the bars comparable again, and "the first microsecond" is the common case.
 *
 * WHY TIME AND NOT FRAMES
 * Each replica is windowed by its OWN time axis, not by frame index. Runs of
 * different length are often also saved at different strides, and frame 5000
 * is then a different moment in each run — which is the error this is supposed
 * to remove, not a new way to make it.
 *
 * WHY AN EMPTY WINDOW IS NaN AND NOT ZERO
 * The code this replaces divided by `y.length || 1`, so a run with no frames
 * averaged to 0. Without a window that never happened. With one it happens the
 * moment a window starts after a short run ends, and a zero is indistinguishable
 * from a real measurement — it draws a bar, sits in the dots, and enters the
 * t-test. So an empty window gives NaN and the caller must drop it, which is
 * why these return `n` alongside the value.
 */

export interface AvgWindow {
  /** ns, inclusive. null = from the start of each run. */
  from: number | null
  /** ns, inclusive. null = to the end of each run. */
  to: number | null
}

export const FULL_WINDOW: AvgWindow = { from: null, to: null }

export function isFullWindow(w: AvgWindow | null | undefined): boolean {
  return !w || (w.from === null && w.to === null)
}

/**
 * A window from whatever was stored or typed.
 *
 * Bounds given the wrong way round are swapped rather than rejected: typing
 * the end first is an ordinary slip, and an empty plot is a worse answer than
 * the window the user plainly meant.
 */
export function normaliseAvgWindow(raw: any): AvgWindow {
  const num = (v: any): number | null => {
    const n = typeof v === 'string' ? (v.trim() === '' ? NaN : Number(v)) : Number(v)
    return Number.isFinite(n) ? n : null
  }
  let from = num(raw?.from)
  let to = num(raw?.to)
  if (from !== null && to !== null && from > to) [from, to] = [to, from]
  return { from, to }
}

/** Formats a window for a label, e.g. "0–1000 ns" or "from 500 ns". */
export function describeWindow(w: AvgWindow, unit = 'ns'): string {
  if (isFullWindow(w)) return 'full length'
  const f = w.from, t = w.to
  if (f !== null && t !== null) return `${f}–${t} ${unit}`
  if (f !== null) return `from ${f} ${unit}`
  return `up to ${t} ${unit}`
}

/**
 * The half-open index range [i0, i1) of `x` inside the window.
 *
 * Assumes `x` is ascending, which every time axis in this app is. Returns null
 * when there is no time axis to window by — the caller then has to decide, and
 * must not quietly average everything as though the window had been applied.
 */
export function windowSlice(
  x: number[] | undefined | null, w: AvgWindow,
): [number, number] | null {
  if (!Array.isArray(x) || !x.length) return null
  if (isFullWindow(w)) return [0, x.length]
  let i0 = 0
  let i1 = x.length
  if (w.from !== null) {
    while (i0 < x.length && !(x[i0] >= w.from)) i0++
  }
  if (w.to !== null) {
    i1 = i0
    while (i1 < x.length && x[i1] <= w.to) i1++
  }
  return [i0, Math.max(i0, i1)]
}

/** The y values inside the window. Falls back to all of them with no x axis. */
export function windowedY(
  y: number[], x: number[] | undefined | null, w: AvgWindow,
): number[] {
  const vals = Array.isArray(y) ? y : []
  const s = windowSlice(x, w)
  if (!s) return vals
  // y and x can disagree in length — a truncated write, or a metric stored
  // with its own sampling. Slicing y by x's indices is still right; slice()
  // simply stops early, which is better than indexing past the end.
  return vals.slice(s[0], s[1])
}

/** Mean of the finite values, or NaN when there are none. */
export function meanOf(v: number[]): number {
  let s = 0
  let n = 0
  for (const t of v) if (Number.isFinite(t)) { s += t; n++ }
  return n ? s / n : NaN
}

/**
 * Standard deviation of the finite values.
 *
 * `sample` divides by n-1 and is for a spread ACROSS runs, where the replicas
 * are a sample of the runs that could have been done. The default divides by n
 * and is for the spread of frames WITHIN one run, which is the whole population
 * of frames that run has. Mixing the two silently changes every error bar by a
 * factor that shrinks with n, so the caller states which it wants.
 */
export function sdOf(v: number[], sample = false): number {
  const f = v.filter(Number.isFinite)
  if (f.length < 2) return 0
  const m = f.reduce((a, b) => a + b, 0) / f.length
  const ss = f.reduce((a, b) => a + (b - m) ** 2, 0)
  return Math.sqrt(ss / (f.length - (sample ? 1 : 0)))
}

export interface ReplicaStats {
  /** NaN when the window contains no frames of this run. */
  mean: number
  /** Spread of frames within this run, over the window. */
  sd: number
  /** Frames the average was taken over. 0 means "drop this run". */
  n: number
  /** True when this run has no time axis, so the window could not be applied. */
  unwindowed: boolean
}

/**
 * One run's average over the window.
 *
 * `fallbackX` is the result-level time axis, used when a replica does not
 * carry its own — the same fallback the plotting code uses, so a bar and the
 * line it summarises cannot be computed over different moments.
 */
export function replicaStats(
  rep: { x?: number[]; y: number[] },
  fallbackX: number[] | undefined | null,
  w: AvgWindow,
): ReplicaStats {
  const x = (rep as any)?.x || fallbackX
  const hasAxis = Array.isArray(x) && x.length > 0
  const vals = windowedY(rep?.y || [], x, w)
  const finite = vals.filter(Number.isFinite)
  return {
    mean: meanOf(vals),
    sd: sdOf(vals),
    n: finite.length,
    unwindowed: !hasAxis && !isFullWindow(w),
  }
}

/** The last time point of a run, or null. */
export function endOf(
  rep: { x?: number[]; y: number[] }, fallbackX?: number[] | null,
): number | null {
  const x = (rep as any)?.x || fallbackX
  if (!Array.isArray(x) || !x.length) return null
  for (let i = x.length - 1; i >= 0; i--) if (Number.isFinite(x[i])) return x[i]
  return null
}

/**
 * Where the shortest run ends — the longest window every run can supply.
 *
 * This is the preset worth offering: it is the window that makes the bars
 * comparable while throwing away as little as possible.
 */
export function shortestEnd(
  replicas: { x?: number[]; y: number[] }[],
  fallbackX?: number[] | null,
): number | null {
  const ends = (replicas || [])
    .map(r => endOf(r, fallbackX))
    .filter((v): v is number => v !== null)
  return ends.length ? Math.min(...ends) : null
}

export function longestEnd(
  replicas: { x?: number[]; y: number[] }[],
  fallbackX?: number[] | null,
): number | null {
  const ends = (replicas || [])
    .map(r => endOf(r, fallbackX))
    .filter((v): v is number => v !== null)
  return ends.length ? Math.max(...ends) : null
}

export interface WindowCoverage {
  /** Runs with at least one frame in the window. */
  usable: number
  /** Runs the window excluded entirely — reported, never silently counted. */
  dropped: number
  /** Runs with no time axis, so the window could not be applied to them. */
  unwindowed: number
  /** Frames averaged, summed over the usable runs. */
  frames: number
}

/** What a window actually did to a set of runs, for saying so on screen. */
export function windowCoverage(
  replicas: { x?: number[]; y: number[] }[],
  fallbackX: number[] | undefined | null,
  w: AvgWindow,
): WindowCoverage {
  let usable = 0
  let dropped = 0
  let unwindowed = 0
  let frames = 0
  for (const rep of replicas || []) {
    const s = replicaStats(rep, fallbackX, w)
    if (s.unwindowed) unwindowed++
    if (s.n > 0) { usable++; frames += s.n } else dropped++
  }
  return { usable, dropped, unwindowed, frames }
}
