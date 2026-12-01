/**
 * Hand the snapshot on screen to ChimeraX or PyMOL.
 *
 * WHY THIS IS NOT A BUTTON PER SNAPSHOT
 * The snapshot chips are already two controls each in a list that only grows,
 * and a third would make the row unreadable to add a button that is only ever
 * wanted for the one being looked at. So this acts on the ACTIVE snapshot and
 * says which one that is.
 *
 * WHY THE TARGET IS A CHOICE AND NOT ALWAYS THE SYSTEM DEFAULT
 * The system default is the right answer for "open this structure" — it
 * respects whatever the user has set for .pdb files. But a bare PDB carries no
 * view: the colouring, the hidden solvent and the residues picked in the app
 * all have to be rebuilt by hand, which is where a 269 quietly becomes a 271.
 * Naming the viewer lets the app hand over its own script instead, and the
 * view travels. Both paths write both scripts, so choosing the default never
 * loses anything — it only means opening the script yourself.
 */
import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { api } from '../api/client'
import type { StructureFrame, StructureLayer } from '../store'
import type { DisplayFilters, PickedResidue } from '../lib/nglSelection'

type Target = 'default' | 'chimerax' | 'pymol'

const TARGETS: { value: Target; label: string; hint: string }[] = [
  { value: 'default',  label: 'default app',
    hint: 'Whatever this computer opens .pdb files with. The view scripts are '
        + 'written alongside — open one to get your colouring back.' },
  { value: 'chimerax', label: 'ChimeraX',
    hint: 'Opens a .cxc that reproduces this view: representation, base '
        + 'colouring, hidden solvent, and every visible highlight as a named, '
        + 'coloured selection with its own representation.' },
  { value: 'pymol',    label: 'PyMOL',
    hint: 'Opens a .pml that reproduces this view: representation, base '
        + 'colouring, hidden solvent, and every visible highlight as a named, '
        + 'coloured selection with its own representation.' },
]

interface Result {
  ok: boolean
  error?: string
  opened: string | null
  scripts: { chimerax: string | null; pymol: string | null }
  viewer_missing?: string
  actual_ns: number | null
}

export function OpenSnapshotButton({
  sessionId, frame, view, selection, layers, layerResidues, smallButton,
}: {
  sessionId: string
  /** The snapshot on screen. Null while the reference structure is shown. */
  frame: StructureFrame | null
  view: { rep: string; colorScheme: string; filters: DisplayFilters
          selectionColor: string }
  selection: PickedResidue[]
  /**
   * The named colour overlays — what the figure is actually coloured by.
   *
   * Paired with `layerResidues`, which the tab already holds: a highlight is
   * stored as an NGL selection string, and resolving one means asking the
   * loaded structure (a highlight may be `within 5 of (...)`, which is a
   * question about coordinates). Only the viewer can answer that, so the
   * answer is passed in rather than recomputed here.
   */
  layers: StructureLayer[]
  layerResidues: Record<string, PickedResidue[]>
  /** The tab's own button styling, so this does not invent a third look. */
  smallButton: React.CSSProperties
}) {
  const [target, setTarget] = useState<Target>('default')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<Result | null>(null)

  if (!frame) return null

  const open = async () => {
    setBusy(true); setRes(null)
    try {
      const r = await api.structure.openFrame(sessionId, {
        conditionId: frame.conditionId,
        replicaIndex: frame.replicaIndex,
        timeNs: frame.timeNs,
        includeSolvent: frame.includeSolvent,
      }, {
        app: target,
        label: `${frame.conditionName}, replica ${frame.replicaIndex}, `
             + `${frame.timeNs.toFixed(2)} ns`
             + (frame.label ? ` — from ${frame.label}` : ''),
        view: {
          rep: view.rep,
          color_scheme: view.colorScheme,
          filters: view.filters,
          // Sent as picked, with chain and residue number. The backend groups
          // them per chain into the viewer's own spec syntax; doing it here
          // would put ChimeraX grammar in a React component.
          selection: selection.map(s => ({
            chain: s.chain, resnum: s.resnum,
            resname: s.resname, atom: s.atom,
          })),
          selection_color: view.selectionColor,
          /*
           * Hidden highlights are left out, and so are ones that resolved to
           * nothing — a highlight with a typo in its selection draws nothing
           * in the app, and a script that coloured residues the app is not
           * showing would be a figure of something the user never saw.
           */
          highlights: layers
            .filter(l => l.visible && (layerResidues[l.id]?.length || 0) > 0)
            .map(l => ({
              name: l.name,
              color: l.color,
              rep: l.rep,
              opacity: l.opacity,
              side_chains_only: l.sideChainsOnly,
              color_base: l.colorBase,
              residues: (layerResidues[l.id] || []).map(r => ({
                chain: r.chain, resnum: r.resnum,
              })),
            })),
        },
      })
      setRes(r as Result)
    } catch (e: any) {
      setRes({ ok: false, error: e?.message || 'Could not open the snapshot.',
               opened: null, scripts: { chimerax: null, pymol: null },
               actual_ns: null })
    } finally { setBusy(false) }
  }

  const chosen = TARGETS.find(t => t.value === target)!
  /*
   * The dump can take a while on a big .xtc — trjconv has to seek to the
   * frame — and the first visible thing otherwise is a viewer launching some
   * seconds later, which reads as a click that did nothing.
   */
  const label = busy ? 'dumping frame…' : 'Open in'

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 5,
                  flexWrap: 'wrap' }}>
      <button
        onClick={open}
        disabled={busy}
        title={`Write ${frame.conditionName} replica ${frame.replicaIndex} at `
             + `${frame.timeNs.toFixed(2)} ns as a PDB and open it. ${chosen.hint}`}
        style={{ ...smallButton, display: 'flex', alignItems: 'center', gap: 4,
                 opacity: busy ? 0.6 : 1 }}>
        <ExternalLink size={11} /> {label}
      </button>
      <select
        value={target}
        onChange={e => { setTarget(e.target.value as Target); setRes(null) }}
        title={chosen.hint}
        style={{ fontSize: 11, padding: '1px 3px' }}>
        {TARGETS.map(t => (
          <option key={t.value} value={t.value}>{t.label}</option>
        ))}
      </select>

      {res && <ResultNote res={res} target={target} />}
    </div>
  )
}

/**
 * What happened, in one line.
 *
 * The success case still needs saying: with the system default the structure
 * opens with no view applied, and the script that would restore it is a file
 * the user has no reason to know exists.
 */
function ResultNote({ res, target }: { res: Result; target: Target }) {
  const note: React.CSSProperties = {
    fontSize: 10, lineHeight: 1.45, maxWidth: 420,
  }

  if (!res.ok) {
    return (
      <span style={{ ...note, color: 'var(--red, #e06c6c)' }}>
        {res.error}
        {/* The frame and the scripts were written even when nothing opened,
            so say so — otherwise the work looks lost and gets redone. */}
        {res.scripts?.chimerax && (
          <> The frame and its scripts are written, next to{' '}
            <code style={{ fontSize: 10 }}>{res.scripts.chimerax}</code>.</>
        )}
      </span>
    )
  }

  if (target === 'default') {
    return (
      <span style={{ ...note, color: 'var(--text-muted)' }}>
        Opened. A bare PDB carries no colouring — for this view, open{' '}
        <code style={{ fontSize: 10 }}>{res.scripts.chimerax}</code> in ChimeraX
        (or the .pml in PyMOL).
      </span>
    )
  }

  return (
    <span style={{ ...note, color: 'var(--text-muted)' }}>
      Opened with this view applied.
      {res.actual_ns !== null && <> Frame at {res.actual_ns.toFixed(2)} ns.</>}
    </span>
  )
}
