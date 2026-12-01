/**
 * DSSP map classes: one named, flat colour per structure type.
 *
 * Section 2 is the one that matters most: results stored before the category
 * names were spelled out ("3₁₀", "PPII") must still get their own colours, not
 * fall through to the fallback palette and look like a different analysis.
 */
import {
  ssClassesFor, ssView, remapCodes, stepColorscale, cellLabels,
  rowComposition, bioAxis, SIMPLE_CLASSES,
} from '../ssClasses'

let fails = 0
function check(name: string, ok: boolean, detail = '') {
  if (!ok) fails++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

const NEW = ['α-helix', '3₁₀-helix', 'π-helix', 'β-strand', 'β-bridge',
             'PPII helix', 'turn', 'bend', 'loop']
const OLD = ['α-helix', '3₁₀', 'π-helix', 'β-strand', 'β-bridge',
             'PPII', 'turn', 'bend', 'loop']

console.log('1. classes')
{
  const c = ssClassesFor(NEW)
  check('one class per backend category, in order', c.length === 9 && c[3].label === 'β-strand')
  check('every colour distinct', new Set(c.map(x => x.colour)).size === 9)
  check('DSSP letters attached', c.map(x => x.letter).join('') === 'HGIEBPTS~')
  check('families: three helices, two strands, four other',
    c.filter(x => x.family === 'helix').length === 3
    && c.filter(x => x.family === 'strand').length === 2
    && c.filter(x => x.family === 'coil').length === 4)
  check('helix is red and strand gold, as on the structure',
    c[0].colour === '#d7301f' && c[3].colour === '#e3a800')
}

console.log('2. results stored with the old names')
{
  const o = ssClassesFor(OLD), n = ssClassesFor(NEW)
  check('same colours as the new names', o.every((c, i) => c.colour === n[i].colour))
  check('old names get the spelled-out label', o[1].label === '3₁₀-helix' && o[5].label === 'PPII helix')
  const u = ssClassesFor(['mystery', 'other mystery'])
  check('unknown names keep their own label and distinct colours',
    u[0].label === 'mystery' && u[0].colour !== u[1].colour)
}

console.log('3. simplified view')
{
  const full = ssClassesFor(NEW)
  const v = ssView(full, 'simple')
  check('three classes', v.classes === SIMPLE_CLASSES && v.classes.length === 3)
  check('codes map to their family', v.map.join() === '0,0,0,1,1,2,2,2,2', v.map.join())
  const z = remapCodes([[0, 1, 3, 8], [4, 5, 2, 7]], v.map)
  check('matrix regrouped', JSON.stringify(z) === '[[0,0,1,2],[1,2,0,2]]', JSON.stringify(z))
  const f = ssView(full, 'full')
  const z0 = [[0, 8]]
  check('full detail leaves the matrix untouched (same array)', remapCodes(z0, f.map) === z0)
  check('a value outside the table becomes a gap, not a type',
    Number.isNaN(remapCodes([[42]], v.map)[0][0]))
}

console.log('4. colour scale')
{
  const cs = stepColorscale(['#a', '#b', '#c'])
  check('two stops per class', cs.length === 6)
  check('each class owns a flat band',
    cs[0][1] === '#a' && cs[1][1] === '#a' && cs[2][1] === '#b' && cs[5][1] === '#c')
  check('bands meet at k/n', Math.abs(cs[1][0] - 1 / 3) < 1e-12 && cs[2][0] === cs[1][0])
  check('runs 0 to 1', cs[0][0] === 0 && cs[5][0] === 1)
}

console.log('5. hover labels and composition')
{
  const full = ssClassesFor(NEW)
  const lab = cellLabels([[0, 3], [8, 99]], full)
  check('cell named with its letter', lab[0][0] === 'α-helix (H)' && lab[0][1] === 'β-strand (E)')
  check('unknown cell is a dash', lab[1][1] === '—')
  const comp = rowComposition([[0, 0, 0, 8], [3, 3, NaN, 3]], 9)
  check('share of frames per type', comp[0][0] === 0.75 && comp[0][8] === 0.25)
  check('gaps do not count as frames', comp[1][3] === 1)
}

console.log('6. residue axis')
{
  const b = bioAxis([{ chain: 'A', resnum: 206 }, { chain: 'A', resnum: 207 }])
  check('one chain: biological numbers', !!b && b.y.join() === '206,207' && b.chain === 'A')
  check('two chains: no relabelling (numbers would repeat)',
    bioAxis([{ chain: 'A', resnum: 5 }, { chain: 'B', resnum: 5 }]) === null)
  check('an unmapped row: no relabelling',
    bioAxis([{ chain: 'A', resnum: 5 }, null]) === null)
  check('nothing given: null', bioAxis(null) === null && bioAxis([]) === null)
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILED`)
if (fails) process.exit(1)
