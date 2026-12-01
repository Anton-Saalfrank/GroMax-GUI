/**
 * Violin shapes for the Averages chart.
 *
 * THE CHECK THAT MATTERS MOST is section 3: the binned density against the
 * exact kernel sum. Binning is what makes violins of 50 000-frame runs fast
 * enough to redraw on a style change, and if it were subtly wrong every shape
 * would still look like a plausible violin. Only a comparison with the slow,
 * obviously-correct sum can tell.
 *
 * Section 5 is the user's actual case: a run that flips between two states
 * must draw two bulges, and a run that sits between them must draw one —
 * the difference a mean hides.
 */
import {
  quantileSorted, bandwidthFor, violinStats, violinOutline, violinSlots,
  withAlpha, bySetupOrder,
} from '../violin'

let fails = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) fails++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}
const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps

/** Deterministic normal samples (Box–Muller over a fixed LCG). */
function normals(n: number, mu = 0, sd = 1, seed = 7): number[] {
  let x = seed
  const u = () => { x = (x * 1103515245 + 12345) % 2147483648; return (x + 0.5) / 2147483648 }
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    out.push(mu + sd * Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()))
  }
  return out
}

/** Local maxima of a density, ignoring ripples below 5% of the peak. */
function modes(d: number[]): number {
  const peak = Math.max(...d)
  let c = 0
  for (let i = 1; i < d.length - 1; i++)
    if (d[i] > d[i - 1] && d[i] >= d[i + 1] && d[i] > 0.05 * peak) c++
  return c
}

// ── 1. Quantiles ────────────────────────────────────────────────────────────
console.log('1. quantiles (linear interpolation, R type 7)')
{
  const s = [1, 2, 3, 4]
  check('median of 1..4 is 2.5', close(quantileSorted(s, 0.5), 2.5))
  check('q1 of 1..4 is 1.75', close(quantileSorted(s, 0.25), 1.75))
  check('q3 of 1..4 is 3.25', close(quantileSorted(s, 0.75), 3.25))
  check('p=0 is the minimum, p=1 the maximum',
    quantileSorted(s, 0) === 1 && quantileSorted(s, 1) === 4)
  check('one value is its own every quantile', quantileSorted([5], 0.3) === 5)
  check('empty gives NaN, not 0', Number.isNaN(quantileSorted([], 0.5)))
}

// ── 2. Summary statistics come from every frame ─────────────────────────────
console.log('2. summary statistics')
{
  const st = violinStats([5, 1, 4, 2, 3])!
  check('n counts frames', st.n === 5)
  check('min / max', st.min === 1 && st.max === 5)
  check('mean', close(st.mean, 3))
  check('median from the sorted frames, not the input order', close(st.median, 3))
  check('quartiles', close(st.q1, 2) && close(st.q3, 4))
  check('non-finite frames are skipped, not counted as zero',
    violinStats([1, NaN, 3, Infinity])!.n === 2
    && close(violinStats([1, NaN, 3, Infinity])!.mean, 2))
  check('no frames gives null — the run is dropped, not drawn empty',
    violinStats([]) === null && violinStats([NaN, NaN]) === null)
}

// ── 3. Binned density against the exact kernel sum ──────────────────────────
console.log('3. binned density matches the exact kernel sum')
{
  const vals = [...normals(4000, 0.4, 0.05, 3), ...normals(1500, 0.7, 0.03, 11)]
  const st = violinStats(vals)!
  const bw = st.bandwidth
  const exact = (t: number) => {
    let s = 0
    for (const v of vals) { const z = (t - v) / bw; s += Math.exp(-0.5 * z * z) }
    return s / (vals.length * bw * Math.sqrt(2 * Math.PI))
  }
  let worst = 0
  const peak = Math.max(...st.density)
  for (let i = 0; i < st.grid.length; i += 7) {
    worst = Math.max(worst, Math.abs(st.density[i] - exact(st.grid[i])) / peak)
  }
  check('within 0.1% of the peak everywhere on the grid', worst < 1e-3,
    `worst ${(worst * 100).toFixed(4)}%`)

  // The density integrates to ~1 over [min, max]. Slightly less, because the
  // kernel's tails beyond the data are cut off on purpose — but not much.
  let area = 0
  for (let i = 1; i < st.grid.length; i++)
    area += 0.5 * (st.density[i] + st.density[i - 1]) * (st.grid[i] - st.grid[i - 1])
  check('integrates to between 0.9 and 1', area > 0.9 && area <= 1.0001, area.toFixed(4))
}

// ── 4. The outline never claims a value the run did not visit ────────────────
console.log('4. outline cut at the data')
{
  // A minimum distance: never below 0.2 nm, often near it.
  const vals = normals(3000, 0.25, 0.04).map(v => Math.max(0.2, v))
  const st = violinStats(vals)!
  check('grid starts at the observed minimum', close(st.grid[0], st.min))
  check('grid ends at the observed maximum', close(st.grid[st.grid.length - 1], st.max))
  const o = violinOutline(st, 3, 0.2)
  check('outline y stays inside [min, max]',
    Math.min(...o.y) >= st.min - 1e-12 && Math.max(...o.y) <= st.max + 1e-12)
  check('outline is closed', o.x[0] === o.x[o.x.length - 1] && o.y[0] === o.y[o.y.length - 1])
  const w = Math.max(...o.x.map(x => Math.abs(x - 3)))
  check('widest point is exactly the half-width', close(w, 0.2))
  check('symmetric about its centre',
    o.x.every((x, i) => {
      const j = o.x.length - 2 - i          // the mirrored point on the other side
      return j < 0 || j >= o.x.length - 1 || close(x - 3, 3 - o.x[j], 1e-12)
    }))
}

// ── 5. Two states draw two bulges; one state draws one ──────────────────────
console.log('5. what a mean hides')
{
  // Same mean (≈0.55 nm), different behaviour.
  const flipping = [...normals(2500, 0.35, 0.03, 5), ...normals(2500, 0.75, 0.03, 9)]
  const steady = normals(5000, 0.55, 0.05, 13)
  const a = violinStats(flipping)!
  const b = violinStats(steady)!
  check('the two runs have nearly the same mean', Math.abs(a.mean - b.mean) < 0.01,
    `${a.mean.toFixed(3)} vs ${b.mean.toFixed(3)}`)
  check('the run that flips between states has two modes', modes(a.density) === 2,
    String(modes(a.density)))
  check('the run that stays in one state has one', modes(b.density) === 1,
    String(modes(b.density)))
}

// ── 6. Bandwidth ────────────────────────────────────────────────────────────
console.log('6. bandwidth')
{
  check('Silverman for a normal sample',
    close(bandwidthFor(1000, 1, 1.349, 6), 1.059 * Math.pow(1000, -0.2)))
  check('floored at 1% of the range (an IQR of zero does not give a needle)',
    close(bandwidthFor(1000, 0.5, 0, 2), 0.02))
  check('zero range gives zero, not NaN', bandwidthFor(10, 0, 0, 0) === 0)
  // A run parked at one value with rare excursions: IQR 0.
  const parked = [...Array(990).fill(0.3), ...normals(10, 0.9, 0.05)]
  const st = violinStats(parked)!
  check('a parked run still gets a drawable shape',
    st.bandwidth > 0 && st.density.every(Number.isFinite) && !st.degenerate)
}

// ── 7. A constant run ───────────────────────────────────────────────────────
console.log('7. constant run')
{
  const st = violinStats([0.42, 0.42, 0.42])!
  check('flagged degenerate', st.degenerate)
  check('stats still right', st.median === 0.42 && st.q1 === 0.42 && st.n === 3)
  const o = violinOutline(st, 1, 0.1)
  check('drawn as a flat line at its value, full width',
    o.y.every(y => y === 0.42) && close(o.x[0], 0.9) && close(o.x[1], 1.1))
}

// ── 8. Placement ────────────────────────────────────────────────────────────
console.log('8. slots')
{
  const { centres, halfWidth } = violinSlots([3, 10])
  check('one centre per violin', centres[0].length === 3 && centres[1].length === 10)
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
  check('each group is centred on its index',
    close(mean(centres[0]), 0) && close(mean(centres[1]), 1))
  const step0 = centres[0][1] - centres[0][0]
  const step1 = centres[1][1] - centres[1][0]
  check('ONE slot width for every group — 3 shown runs do not draw fatter than 10',
    close(step0, step1))
  check('neighbours do not touch', 2 * halfWidth < step1)
  check('groups do not overlap',
    Math.max(...centres[0]) + halfWidth < Math.min(...centres[1]) - halfWidth)
  check('ascending within a group', centres[1].every((c, i, a) => i === 0 || c > a[i - 1]))
  const none = violinSlots([])
  check('no groups is fine', none.centres.length === 0 && Number.isFinite(none.halfWidth))
}

// ── 9. Colours ──────────────────────────────────────────────────────────────
console.log('9. withAlpha')
{
  check('#rrggbb', withAlpha('#4f8ef7', 0.5) === 'rgba(79,142,247,0.5)')
  check('#rgb', withAlpha('#fff', 0.25) === 'rgba(255,255,255,0.25)')
  check('rgba alpha is MULTIPLIED — the time-gradient rule survives',
    withAlpha('rgba(79,142,247,0.4)', 0.5) === 'rgba(79,142,247,0.2)')
  check('rgb() gets the alpha', withAlpha('rgb(1,2,3)', 0.3) === 'rgba(1,2,3,0.3)')
  check('an unparseable colour comes back unchanged', withAlpha('teal', 0.5) === 'teal')
  check('alpha is clamped', withAlpha('#000000', 3) === 'rgba(0,0,0,1)')
}

// ── 10. Condition order ─────────────────────────────────────────────────────
console.log('10. setup order')
{
  const items = [{ id: 'mut' }, { id: 'gone' }, { id: 'wt' }, { id: 'also-gone' }]
  const out = bySetupOrder(items, t => t.id, ['wt', 'mut']).map(t => t.id)
  check('known conditions in the project\'s order', out[0] === 'wt' && out[1] === 'mut')
  check('unknown ones kept, after, in their own order',
    out[2] === 'gone' && out[3] === 'also-gone', out.join(','))
  check('does not mutate its input', items[0].id === 'mut')
  check('an empty order leaves the input order',
    bySetupOrder(items, t => t.id, []).map(t => t.id).join() === 'mut,gone,wt,also-gone')
}

// ── 11. Speed — the reason this is not Plotly's violin ──────────────────────
console.log('11. speed')
{
  const big = normals(50000, 0.5, 0.1)
  const t0 = Date.now()
  for (let i = 0; i < 20; i++) violinStats(big)
  const ms = Date.now() - t0
  check('twenty 50 000-frame violins in under 1.5 s', ms < 1500, `${ms} ms`)
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`)
if (fails) process.exit(1)
