/**
 * The window an average is taken over.
 *
 * THE SCENARIO THIS IS FOR, tested directly in section 2: ten replicas per
 * condition, three of them extended by 2 µs. Averaged over their own lengths,
 * those three answer a different question from the other seven, and the spread
 * between the replica dots is then partly just the difference in run length.
 * The test builds exactly that — a drifting observable, so a longer run really
 * does average higher — and asserts that the bias is there without a window
 * and gone with one. If the windowing silently stopped working, every other
 * test here could still pass; that one could not.
 *
 * WHY TIME AND NOT FRAME INDEX (section 3)
 * Runs of different length are often saved at different strides, so frame 5000
 * is a different moment in each. Windowing by index would reintroduce the error
 * it exists to remove, and would do it invisibly — the bars would simply be
 * slightly wrong.
 *
 * WHY AN EMPTY WINDOW MUST BE NaN (section 4)
 * The code this replaced divided by `y.length || 1`, so no frames averaged to
 * zero. Without a window that could not happen. With one it happens as soon as
 * a window starts after a short run ends, and a zero is indistinguishable from
 * a measurement: it draws a bar, sits among the dots and enters the t-test.
 */
import {
  FULL_WINDOW, isFullWindow, normaliseAvgWindow, describeWindow, windowSlice,
  windowedY, meanOf, sdOf, replicaStats, endOf, shortestEnd, longestEnd,
  windowCoverage,
} from '../avgWindow'
import type { AvgWindow } from '../avgWindow'

let fails = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) fails++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}
const close = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) < eps

/** A run sampled every `stride` ns up to `end`, with y = a + drift·t. */
function run(end: number, stride: number, a = 1, drift = 0) {
  const x: number[] = []
  const y: number[] = []
  for (let t = 0; t <= end; t += stride) { x.push(t); y.push(a + drift * t) }
  return { x, y }
}

// ─── 1. Bounds ───────────────────────────────────────────────────────────────
console.log('\n1. Window bounds')

{
  const x = [0, 100, 200, 300, 400, 500]
  check('the full window is every frame',
    JSON.stringify(windowSlice(x, FULL_WINDOW)) === '[0,6]')
  check('both bounds are INCLUSIVE',
    JSON.stringify(windowSlice(x, { from: 100, to: 300 })) === '[1,4]',
    JSON.stringify(windowSlice(x, { from: 100, to: 300 })))
  check('a bound between samples takes the frames inside it',
    JSON.stringify(windowSlice(x, { from: 150, to: 350 })) === '[2,4]',
    JSON.stringify(windowSlice(x, { from: 150, to: 350 })))
  check('an open start runs from the first frame',
    JSON.stringify(windowSlice(x, { from: null, to: 200 })) === '[0,3]')
  check('an open end runs to the last frame',
    JSON.stringify(windowSlice(x, { from: 300, to: null })) === '[3,6]')
  check('a window past the end of the run is empty, not the whole run',
    JSON.stringify(windowSlice(x, { from: 900, to: 1000 })) === '[6,6]')
  check('a window before the start of the run is empty too',
    JSON.stringify(windowSlice(x, { from: -50, to: -10 })) === '[0,0]',
    JSON.stringify(windowSlice(x, { from: -50, to: -10 })))
  check('no time axis means no slice, so the caller must decide',
    windowSlice(undefined, { from: 0, to: 100 }) === null
    && windowSlice([], { from: 0, to: 100 }) === null)

  check('windowedY takes exactly those values',
    JSON.stringify(windowedY([0, 1, 2, 3, 4, 5], x, { from: 100, to: 300 }))
    === '[1,2,3]')
  check('a y shorter than its x does not index past the end',
    JSON.stringify(windowedY([0, 1], x, { from: 100, to: 500 })) === '[1]')
}

{
  check('an empty window object is the full length',
    isFullWindow(FULL_WINDOW) && isFullWindow(null) && isFullWindow(undefined))
  check('one bound is not the full length',
    !isFullWindow({ from: null, to: 1000 }))

  const back = normaliseAvgWindow({ from: 1000, to: 0 })
  check('bounds typed backwards are swapped, not refused',
    back.from === 0 && back.to === 1000, JSON.stringify(back))
  const junk = normaliseAvgWindow({ from: 'abc', to: '1000' })
  check('junk becomes an open bound, a numeric string is read',
    junk.from === null && junk.to === 1000, JSON.stringify(junk))
  check('a missing window normalises to the full length',
    isFullWindow(normaliseAvgWindow(undefined)))

  check('a window describes itself for the label',
    describeWindow({ from: 0, to: 1000 }) === '0–1000 ns'
    && describeWindow(FULL_WINDOW) === 'full length'
    && describeWindow({ from: 500, to: null }) === 'from 500 ns'
    && describeWindow({ from: null, to: 1000 }) === 'up to 1000 ns')
}

// ─── 2. The reported scenario ────────────────────────────────────────────────
console.log('\n2. Ten runs, three of them 2 µs longer')

{
  //
  // A drifting observable: y rises with time, so a run that goes on longer
  // genuinely averages higher. That is what makes the unwindowed comparison
  // wrong rather than merely noisy.
  //
  const short = Array.from({ length: 7 }, () => run(3000, 10, 1, 0.001))
  const long = Array.from({ length: 3 }, () => run(5000, 10, 1, 0.001))
  const all = [...short, ...long]

  const fullMeans = all.map(r => replicaStats(r, null, FULL_WINDOW).mean)
  const shortFull = fullMeans.slice(0, 7)
  const longFull = fullMeans.slice(7)
  check('without a window the longer runs average higher',
    Math.min(...longFull) > Math.max(...shortFull),
    `short ~${shortFull[0].toFixed(3)} vs long ~${longFull[0].toFixed(3)}`)

  const spreadFull = sdOf(fullMeans, true)

  const win: AvgWindow = { from: null, to: 1000 }   // the first microsecond
  const windowed = all.map(r => replicaStats(r, null, win).mean)
  check('inside the window every run averages the same',
    close(Math.max(...windowed), Math.min(...windowed), 1e-12),
    `${Math.min(...windowed).toFixed(6)}..${Math.max(...windowed).toFixed(6)}`)
  check('...so the spread between the dots collapses to the real one',
    sdOf(windowed, true) < spreadFull / 100,
    `${sdOf(windowed, true).toExponential(2)} vs ${spreadFull.toExponential(2)}`)

  const everyRun = all.map(r => replicaStats(r, null, win).n)
  check('every run contributes the same number of frames',
    new Set(everyRun).size === 1, String(everyRun[0]))

  // The preset the UI offers: end where the shortest run ends.
  check('"match shortest run" finds 3000 ns', shortestEnd(all) === 3000)
  check('the longest run is still reported as 5000 ns', longestEnd(all) === 5000)
  const atShortest = all.map(r => replicaStats(r, null, { from: null, to: 3000 }).mean)
  check('that preset also equalises the runs',
    close(Math.max(...atShortest), Math.min(...atShortest), 1e-12))
  check('and it keeps more of the data than the first microsecond',
    replicaStats(all[0], null, { from: null, to: 3000 }).n
    > replicaStats(all[0], null, win).n)
}

// ─── 3. Unequal strides ──────────────────────────────────────────────────────
console.log('\n3. Runs saved at different strides')

{
  const dense = run(1000, 10)        // 101 frames
  const sparse = run(1000, 100)      // 11 frames
  const win: AvgWindow = { from: 0, to: 500 }

  const a = replicaStats(dense, null, win)
  const b = replicaStats(sparse, null, win)
  check('each run is windowed by its own clock, not a shared frame count',
    a.n === 51 && b.n === 6, `${a.n} and ${b.n} frames`)

  //
  // The same thing done by frame index: 51 frames of the sparse run is its
  // whole trajectory, so an index window would compare 0–500 ns against
  // 0–1000 ns and call it a like-for-like average.
  //
  const byIndex = sparse.y.slice(0, 51)
  check('an index window would have taken the WHOLE short run (the trap)',
    byIndex.length === sparse.y.length, `${byIndex.length} frames`)

  // A drifting pair, so getting it wrong actually changes the number.
  const dDense = run(1000, 10, 1, 0.001)
  const dSparse = run(1000, 100, 1, 0.001)
  check('time windowing gives the two the same average',
    close(replicaStats(dDense, null, win).mean,
          replicaStats(dSparse, null, win).mean, 1e-9),
    `${replicaStats(dDense, null, win).mean.toFixed(6)} vs `
    + `${replicaStats(dSparse, null, win).mean.toFixed(6)}`)
}

// ─── 4. Runs the window empties ──────────────────────────────────────────────
console.log('\n4. A run with nothing in the window')

{
  const shortRun = run(500, 10)
  const s = replicaStats(shortRun, null, { from: 1000, to: 2000 })
  check('an emptied run is NaN, not zero', Number.isNaN(s.mean), String(s.mean))
  check('...and reports n = 0 so the caller can drop it', s.n === 0)
  check('the old formula would have made it a zero (the bug)',
    shortRun.y.slice(100, 200).reduce((a, b) => a + b, 0)
      / (shortRun.y.slice(100, 200).length || 1) === 0)

  check('meanOf of nothing is NaN, not 0',
    Number.isNaN(meanOf([])) && Number.isNaN(meanOf([NaN, NaN])))
  check('meanOf ignores non-finite values',
    meanOf([1, NaN, 3, Infinity]) === 2)

  const noAxis = { y: [1, 2, 3] }
  const u = replicaStats(noAxis, null, { from: 0, to: 100 })
  check('a run with no time axis is flagged, not silently windowed',
    u.unwindowed && u.n === 3, JSON.stringify(u))
  check('...and is not flagged when no window was asked for',
    !replicaStats(noAxis, null, FULL_WINDOW).unwindowed)

  check('endOf finds the last time point', endOf(run(300, 100)) === 300)
  check('endOf of a run with no axis is null', endOf({ y: [1, 2] }) === null)
  check('endOf ignores a trailing non-finite time',
    endOf({ x: [0, 100, NaN], y: [1, 2, 3] }) === 100)
  check('shortestEnd of nothing is null',
    shortestEnd([]) === null && longestEnd([]) === null)
}

// ─── 5. Which SD ─────────────────────────────────────────────────────────────
console.log('\n5. Population SD within a run, sample SD across runs')

{
  const v = [2, 4, 4, 4, 5, 5, 7, 9]
  check('population SD divides by n', close(sdOf(v), 2))
  check('sample SD divides by n-1', close(sdOf(v, true), Math.sqrt(32 / 7)))
  check('they differ, which is why the caller must choose',
    sdOf(v, true) > sdOf(v))
  check('one value has no spread', sdOf([3]) === 0 && sdOf([3], true) === 0)
  check('no values has no spread', sdOf([]) === 0)
  check('sdOf ignores non-finite values', close(sdOf([2, NaN, 2, 2]), 0))

  // replicaStats reports the WITHIN-run spread, so population.
  const flat = { x: [0, 1, 2, 3], y: [5, 5, 5, 5] }
  check('a flat run has zero within-run spread',
    replicaStats(flat, null, FULL_WINDOW).sd === 0)
}

// ─── 6. Coverage, as reported on screen ──────────────────────────────────────
console.log('\n6. What the window did')

{
  const runs = [run(3000, 10), run(3000, 10), run(5000, 10), run(500, 10)]

  const full = windowCoverage(runs, null, FULL_WINDOW)
  check('with no window every run is usable',
    full.usable === 4 && full.dropped === 0, JSON.stringify(full))

  const win = windowCoverage(runs, null, { from: 1000, to: 2000 })
  check('the run that ends at 500 ns is counted as dropped',
    win.usable === 3 && win.dropped === 1, JSON.stringify(win))
  check('frames are summed over the usable runs only',
    win.frames === 3 * 101, String(win.frames))

  const none = windowCoverage(runs, null, { from: 9000, to: 9999 })
  check('a window past every run drops all of them',
    none.usable === 0 && none.dropped === 4 && none.frames === 0,
    JSON.stringify(none))

  const mixed = windowCoverage([...runs, { y: [1, 2, 3] }], null,
                               { from: 0, to: 1000 })
  check('a run with no time axis is counted separately',
    mixed.unwindowed === 1, JSON.stringify(mixed))
  check('...and still counts as usable, since its values are used',
    mixed.usable === 5)

  check('no runs at all is a zeroed report, not a crash',
    JSON.stringify(windowCoverage([], null, FULL_WINDOW))
    === JSON.stringify({ usable: 0, dropped: 0, unwindowed: 0, frames: 0 }))
}

// ─── 7. The full window must not change existing figures ─────────────────────
console.log('\n7. No window = what it did before')

{
  //
  // Every bar in the app went through `y.reduce(+)/y.length`. With no window
  // set, the new path has to agree with it, or adding this feature silently
  // moves every figure already made.
  //
  const old = (y: number[]) => y.reduce((a, b) => a + b, 0) / (y.length || 1)
  for (const r of [run(1000, 10), run(3000, 7, 2, 0.002), run(10, 1)]) {
    check(`agrees with the old formula over ${r.y.length} frames`,
      close(replicaStats(r, null, FULL_WINDOW).mean, old(r.y), 1e-12))
  }

  /*
   * ONE DELIBERATE DIFFERENCE, recorded here rather than discovered later.
   *
   * The old formula summed NaN into the total, so a single non-finite frame
   * made the whole bar NaN and the bar vanished. meanOf averages the finite
   * frames instead. That is the better answer for a gated or partly failed
   * metric — but it IS a change, and for such a metric a bar that used to be
   * absent will now appear.
   */
  const holey = { x: [0, 1, 2, 3], y: [1, NaN, 3, 4] }
  check('the old formula made one bad frame poison the whole average',
    Number.isNaN(old(holey.y)))
  check('this one averages the frames that are there',
    close(replicaStats(holey, null, FULL_WINDOW).mean, 8 / 3),
    String(replicaStats(holey, null, FULL_WINDOW).mean))
  check('and counts only those frames',
    replicaStats(holey, null, FULL_WINDOW).n === 3)
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`)
if (fails) process.exit(1)
