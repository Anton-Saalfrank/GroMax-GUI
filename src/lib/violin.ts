/**
 * Violin shapes for the Averages chart: how a run's frames are distributed,
 * not just where their mean lies.
 *
 * WHY THESE ARE COMPUTED HERE AND NOT BY PLOTLY'S OWN VIOLIN TRACE
 * Plotly's violin evaluates its density by summing over every frame at every
 * grid point. A 5 µs run is tens of thousands of frames and the chart holds
 * twenty runs, which is hundreds of millions of exp() calls on every redraw —
 * seconds of frozen UI for a style tweak. Here the frames are binned first
 * (linear binning onto 2048 nodes, the standard fast KDE), which costs one
 * pass over the frames and is indistinguishable from the exact density at any
 * bandwidth this chart uses; the test checks that against the exact sum.
 *
 * Doing it here has two further benefits that matter for a figure:
 *   - The quartiles, median and mean come from ALL the frames, exactly. Thinning
 *     the frames to make Plotly fast would have made them approximate.
 *   - Placement is ours. Plotly lays violins out by category and trace, so it
 *     cannot put twenty runs of two conditions side by side in a chosen order
 *     with one width for all of them.
 *
 * WHY THE OUTLINE STOPS AT THE DATA
 * A kernel density spills past the smallest and largest value by a few
 * bandwidths. For a minimum distance or a SASA that means density drawn below
 * values that were never observed — sometimes below zero. The outline is cut at
 * the observed minimum and maximum (seaborn's `cut=0`), so the violin never
 * claims a value the run did not visit. The flat ends are that cut, not a
 * rendering fault.
 *
 * WIDTH
 * Every violin is scaled so its widest point fills its slot ("width" scaling).
 * Widths therefore compare SHAPES between runs, not how many frames each run
 * has — a run with twice the frames does not draw twice as fat. The frame
 * count is in the hover instead.
 */

export interface ViolinStats {
  /** Finite frames the distribution is built from. */
  n: number
  min: number
  max: number
  mean: number
  median: number
  /** 25th and 75th percentiles, linearly interpolated (R type 7). */
  q1: number
  q3: number
  bandwidth: number
  /** Ascending values from min to max inclusive — never beyond them. */
  grid: number[]
  /** Density at each grid point. Same length as `grid`. */
  density: number[]
  /** Every frame has the same value: drawn as a flat line, not a shape. */
  degenerate: boolean
}

/** Percentile `p` (0..1) of an ascending array, by linear interpolation. */
export function quantileSorted(s: ArrayLike<number>, p: number): number {
  const n = s.length
  if (!n) return NaN
  if (n === 1) return s[0]
  const h = (n - 1) * Math.min(1, Math.max(0, p))
  const lo = Math.floor(h)
  const hi = Math.min(n - 1, lo + 1)
  return s[lo] + (h - lo) * (s[hi] - s[lo])
}

/**
 * Silverman's rule of thumb — the same rule and the same floor Plotly uses, so
 * a violin here has the shape a user who has seen Plotly's would expect.
 *
 * The floor (1% of the range) matters for this data: a distance that sits at
 * one value for most of a run and jumps a few times has an IQR near zero, and
 * the unfloored rule would draw a needle with no visible body.
 */
export function bandwidthFor(n: number, sd: number, iqr: number, span: number): number {
  if (!(span > 0)) return 0
  const a = Math.min(sd, iqr / 1.349)
  const silverman = 1.059 * (Number.isFinite(a) ? a : 0) * Math.pow(n, -0.2)
  return Math.max(silverman, span / 100)
}

const SQRT_2PI = Math.sqrt(2 * Math.PI)

/**
 * The distribution of one run's frames, or null when there are none.
 *
 * Null rather than an empty shape for the same reason the averaging window
 * returns NaN for an empty window: the caller has to drop the run, and must
 * not draw something that reads as a measurement.
 */
export function violinStats(
  values: ArrayLike<number>,
  opts: { gridPoints?: number; bins?: number } = {},
): ViolinStats | null {
  const finite: number[] = []
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    if (Number.isFinite(v)) finite.push(v)
  }
  const n = finite.length
  if (!n) return null
  const s = Float64Array.from(finite).sort()

  const min = s[0]
  const max = s[n - 1]
  let sum = 0
  for (let i = 0; i < n; i++) sum += s[i]
  const mean = sum / n
  const median = quantileSorted(s, 0.5)
  const q1 = quantileSorted(s, 0.25)
  const q3 = quantileSorted(s, 0.75)
  const span = max - min

  if (!(span > 0)) {
    return { n, min, max, mean, median, q1, q3, bandwidth: 0,
             grid: [min], density: [1], degenerate: true }
  }

  let ss = 0
  for (let i = 0; i < n; i++) ss += (s[i] - mean) ** 2
  const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : 0
  const bw = bandwidthFor(n, sd, q3 - q1, span)

  // Linear binning: each frame is split between the two nodes either side of
  // it, in proportion to how close it is. Error is second order in the node
  // spacing, which at 2048 nodes is ≥20× finer than the smallest bandwidth.
  const B = Math.max(16, Math.floor(opts.bins ?? 2048))
  const h = span / B
  const counts = new Float64Array(B + 1)
  for (let i = 0; i < n; i++) {
    const u = (s[i] - min) / h
    const j = Math.min(B - 1, Math.floor(u))
    const f = u - j
    counts[j] += 1 - f
    counts[j + 1] += f
  }

  const G = Math.max(8, Math.floor(opts.gridPoints ?? 200))
  const grid: number[] = new Array(G)
  const density: number[] = new Array(G)
  // Beyond 6 bandwidths a Gaussian kernel contributes < 1e-8 of its peak.
  const reach = Math.ceil((6 * bw) / h)
  const norm = 1 / (n * bw * SQRT_2PI)
  for (let g = 0; g < G; g++) {
    const t = min + (span * g) / (G - 1)
    const c = Math.round((t - min) / h)
    const lo = Math.max(0, c - reach)
    const hi = Math.min(B, c + reach)
    let d = 0
    for (let b = lo; b <= hi; b++) {
      if (!counts[b]) continue
      const z = (t - (min + b * h)) / bw
      d += counts[b] * Math.exp(-0.5 * z * z)
    }
    grid[g] = t
    density[g] = d * norm
  }
  return { n, min, max, mean, median, q1, q3, bandwidth: bw,
           grid, density, degenerate: false }
}

/**
 * The closed outline of one violin, centred on `centre`, widest point
 * `halfWidth` either side.
 *
 * Returned as one closed path — up the right side, down the left — so it can
 * be drawn as a single filled scatter trace.
 */
export function violinOutline(
  st: ViolinStats, centre: number, halfWidth: number,
): { x: number[]; y: number[] } {
  if (st.degenerate || !st.grid.length) {
    return { x: [centre - halfWidth, centre + halfWidth], y: [st.min, st.min] }
  }
  let peak = 0
  for (const d of st.density) if (d > peak) peak = d
  const k = peak > 0 ? halfWidth / peak : 0
  const x: number[] = []
  const y: number[] = []
  for (let i = 0; i < st.grid.length; i++) {
    x.push(centre + st.density[i] * k); y.push(st.grid[i])
  }
  for (let i = st.grid.length - 1; i >= 0; i--) {
    x.push(centre - st.density[i] * k); y.push(st.grid[i])
  }
  x.push(x[0]); y.push(y[0])
  return { x, y }
}

/**
 * Where each violin goes: group `i` (a condition) is centred on x = i, and its
 * violins share that unit band.
 *
 * ONE slot width for every group, set by the group with the most violins.
 * Giving each condition its own width would make three shown runs of one
 * condition draw three times as fat as ten of the other — a difference in the
 * picture that is only a difference in how many boxes were ticked.
 */
export function violinSlots(
  counts: number[], band = 0.84,
): { centres: number[][]; halfWidth: number } {
  const most = Math.max(1, ...counts.map(c => Math.max(0, c | 0)))
  const slot = band / most
  const centres = counts.map((c, i) => {
    const k = Math.max(0, c | 0)
    return Array.from({ length: k }, (_, j) => i + (j - (k - 1) / 2) * slot)
  })
  // 0.45 of a slot each side leaves a tenth of a slot between neighbours, so
  // two violins never touch and read as one.
  return { centres, halfWidth: slot * 0.45 }
}

/**
 * `c` with its opacity multiplied by `a`, as rgba().
 *
 * MULTIPLIED, not replaced: the "time gradient" colour rule encodes the run in
 * the alpha of an rgba() colour, and replacing it would fill every violin of
 * that rule identically. Anything unparseable comes back unchanged — a named
 * colour is still a colour, just an opaque one.
 */
export function withAlpha(c: string, a: number): string {
  const s = String(c || '').trim()
  const f = Math.min(1, Math.max(0, a))
  let m = /^#([0-9a-f]{3})$/i.exec(s)
  if (m) {
    const [r, g, b] = m[1].split('').map(ch => parseInt(ch + ch, 16))
    return `rgba(${r},${g},${b},${f})`
  }
  m = /^#([0-9a-f]{6})$/i.exec(s)
  if (m) {
    const v = parseInt(m[1], 16)
    return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${f})`
  }
  const r = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/i.exec(s)
  if (r) {
    const base = r[4] === undefined ? 1 : Math.min(1, Math.max(0, Number(r[4])))
    return `rgba(${r[1]},${r[2]},${r[3]},${+(base * f).toFixed(4)})`
  }
  return s
}

/**
 * `items` in the project's condition order — the order the Setup tab lists
 * them, WT before its mutant because that is how the project was set up.
 *
 * Stable, and nothing is dropped: an item whose condition is not in `order`
 * (removed since the analysis ran) keeps its place relative to the others and
 * comes after every known one.
 */
export function bySetupOrder<T>(
  items: readonly T[], idOf: (t: T) => string, order: readonly string[],
): T[] {
  const rank = new Map(order.map((id, i) => [id, i]))
  return items
    .map((t, i) => ({ t, i, r: rank.has(idOf(t)) ? rank.get(idOf(t))! : order.length + i }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(e => e.t)
}
