/**
 * Secondary-structure classes for a DSSP map: names, colours, and the
 * three-state simplification.
 *
 * WHY THIS EXISTS
 * A DSSP result is a matrix of small integers, one per residue per frame, each
 * standing for a structure type. Drawn on a continuous colour scale the legend
 * is a gradient from 0 to 8 — which says nothing — and neighbouring numbers get
 * neighbouring colours although "π-helix" (2) and "β-strand" (3) have nothing
 * in common. A categorical map needs one flat colour per category and a legend
 * that names them.
 *
 * WHY THESE COLOURS
 * By FAMILY, so the map reads at a glance before the legend is consulted:
 * helices in reds, strands in golds, everything else in pale tones that let the
 * structured parts stand out. Red helix and gold strand are also what the
 * Structure tab and the ChimeraX script use, so a helix is the same colour in
 * the map and on the molecule. Within a family the rarer, weaker form is the
 * lighter shade (3₁₀ lighter than α, an isolated bridge lighter than a strand).
 *
 * WHY THE CODES ARE KEYED BY NAME
 * The numbers belong to the backend, which ships the names alongside them;
 * looking colours up by name means a reordered or extended table there can
 * never silently repaint a strand as a helix here. Results stored before the
 * names were lengthened ("3₁₀", "PPII") still resolve.
 */

export type SsFamily = 'helix' | 'strand' | 'coil'

export interface SsClass {
  /** As shown in the legend. */
  label: string
  /** DSSP's own letter, for cross-checking against a .dat or a paper. */
  letter: string
  colour: string
  family: SsFamily
}

const KNOWN: Record<string, SsClass> = {
  'α-helix':    { label: 'α-helix',    letter: 'H', colour: '#d7301f', family: 'helix' },
  '3₁₀-helix':  { label: '3₁₀-helix',  letter: 'G', colour: '#f4a09a', family: 'helix' },
  'π-helix':    { label: 'π-helix',    letter: 'I', colour: '#7f1d14', family: 'helix' },
  'β-strand':   { label: 'β-strand',   letter: 'E', colour: '#e3a800', family: 'strand' },
  'β-bridge':   { label: 'β-bridge',   letter: 'B', colour: '#f2d98a', family: 'strand' },
  'PPII helix': { label: 'PPII helix', letter: 'P', colour: '#5fa8a8', family: 'coil' },
  'turn':       { label: 'turn',       letter: 'T', colour: '#9cc3e6', family: 'coil' },
  'bend':       { label: 'bend',       letter: 'S', colour: '#b8dba0', family: 'coil' },
  'loop':       { label: 'loop',       letter: '~', colour: '#ececec', family: 'coil' },
}
/** Names stored by results computed before the labels were spelled out. */
const ALIASES: Record<string, string> = {
  '3₁₀': '3₁₀-helix',
  'ppii': 'PPII helix',
  'ppii helix': 'PPII helix',
  'coil': 'loop',
}

/** Colours for category names this table does not know — still distinct. */
const FALLBACK = ['#8c6bb1', '#41ab5d', '#fd8d3c', '#6baed6', '#969696', '#e7298a']

/** One class per backend category, in the backend's order. */
export function ssClassesFor(names: readonly string[] | undefined | null,
                             letters?: readonly string[] | null): SsClass[] {
  let unknown = 0
  return (names || []).map((raw, i) => {
    const name = String(raw ?? '').trim()
    const key = KNOWN[name] ? name : ALIASES[name] ?? ALIASES[name.toLowerCase()]
    const k = key ? KNOWN[key] : undefined
    if (k) return { ...k, letter: letters?.[i] || k.letter }
    return { label: name || `type ${i}`, letter: letters?.[i] || '?',
             colour: FALLBACK[unknown++ % FALLBACK.length], family: 'coil' }
  })
}

/** The three-state reduction: what most papers mean by "secondary structure". */
export const SIMPLE_CLASSES: SsClass[] = [
  { label: 'helix (α, 3₁₀, π)',  letter: 'H', colour: KNOWN['α-helix'].colour,  family: 'helix' },
  { label: 'strand (β, bridge)', letter: 'E', colour: KNOWN['β-strand'].colour, family: 'strand' },
  { label: 'other (turn, bend, PPII, loop)', letter: 'C', colour: KNOWN['loop'].colour,
    family: 'coil' },
]
const FAMILY_INDEX: Record<SsFamily, number> = { helix: 0, strand: 1, coil: 2 }

export type SsDetail = 'full' | 'simple'

/**
 * The classes and per-code index map for the chosen level of detail.
 *
 * `map[code]` is the index into `classes` a stored code is drawn as. In full
 * detail it is the identity; simplified, each code goes to its family. The
 * stored matrix is never changed — this is a view of it.
 */
export function ssView(full: SsClass[], detail: SsDetail): {
  classes: SsClass[]; map: number[]
} {
  if (detail === 'simple') {
    return { classes: SIMPLE_CLASSES, map: full.map(c => FAMILY_INDEX[c.family]) }
  }
  return { classes: full, map: full.map((_, i) => i) }
}

/** `z` with every code replaced by its index in the view. */
export function remapCodes(z: number[][] | null | undefined, map: number[]): number[][] {
  if (!Array.isArray(z)) return []
  const identity = map.every((v, i) => v === i)
  if (identity) return z
  return z.map(row => row.map(v => {
    const i = Math.round(Number(v))
    return Number.isInteger(i) && i >= 0 && i < map.length ? map[i] : NaN
  }))
}

/**
 * A stepped colourscale: category i gets exactly one flat colour.
 *
 * Paired with zmin = -0.5 and zmax = n - 0.5, so each integer sits in the
 * middle of its own band and a colour boundary never falls on a value.
 */
export function stepColorscale(colours: readonly string[]): [number, string][] {
  const n = Math.max(1, colours.length)
  const out: [number, string][] = []
  colours.forEach((c, i) => {
    out.push([i / n, c])
    out.push([(i + 1) / n, c])
  })
  if (!out.length) out.push([0, '#cccccc'], [1, '#cccccc'])
  return out
}

/** The label for every cell, for hover. Shares one string per class. */
export function cellLabels(z: number[][], classes: readonly SsClass[]): string[][] {
  const names = classes.map(c => `${c.label} (${c.letter})`)
  return z.map(row => row.map(v => names[v] ?? '—'))
}

/**
 * How often each residue is in each class: rows × classes, as fractions of the
 * frames that residue has a value in.
 */
export function rowComposition(z: number[][], nClasses: number): number[][] {
  return z.map(row => {
    const counts = new Array(nClasses).fill(0)
    let n = 0
    for (const v of row) {
      if (Number.isInteger(v) && v >= 0 && v < nClasses) { counts[v]++; n++ }
    }
    return counts.map(c => (n ? c / n : 0))
  })
}

/**
 * Biological residue numbers for the y axis, when every row is one chain.
 *
 * The backend's rows are residue INDICES (1..N over the whole system), which is
 * the right key for the structure viewer but not what a reader knows the
 * residues by once a construct starts anywhere but 1. Across chains the numbers
 * repeat, so then the indices stay and the hover names the chain.
 */
export function bioAxis(residues: readonly ({ chain: string; resnum: number } | null)[] | null
                          | undefined): { y: number[]; chain: string } | null {
  if (!residues || !residues.length) return null
  const first = residues[0]
  if (!first) return null
  const y: number[] = []
  const seen = new Set<number>()
  for (const r of residues) {
    if (!r || r.chain !== first.chain || seen.has(r.resnum)) return null
    seen.add(r.resnum)
    y.push(r.resnum)
  }
  return { y, chain: first.chain }
}
