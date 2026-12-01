"""
DSSP secondary structure over time (gmx dssp, GROMACS 2023+).

Matches the GROMACS 2024.2 interface:
  gmx dssp -f traj -s tpr -o out.dat -num num.xvg -sel <selection> -hmode dssp
  - selection is given via -sel (modern selection syntax), NOT stdin groups
  - -o writes a .dat: one line per frame, each a string of per-residue SS codes
  - -num writes the per-frame counts with the frame TIMES, which the .dat lacks
  - -hmode dssp uses pseudo-hydrogens from C/O coords, essential for MD
    trajectories that lack DSSP-standard hydrogen atom naming (the usual
    cause of gmx dssp failing or giving empty output)

THREE THINGS THIS GETS RIGHT THAT THE FIRST VERSION DID NOT — each checked by
running gmx dssp 2024.2 on a built structure, not assumed:

1. DSSP IS COMPUTED ON THE WHOLE PROTEIN, and the selection only picks which
   rows are kept. DSSP assigns structure from backbone hydrogen bonds, and run
   on a selection it cannot see a bond to anything outside it. On an ideal
   24-residue helix, residues 8-18 alone come out `~HHHHHHHHH~` — the first
   and last called loop — while the same residues in the full run are all
   helix. On an 11-residue selection that is 2 of 11 rows wrong in every frame,
   and it looks exactly like fraying at the helix ends. A strand cannot be
   found at all unless its partner strand happens to be selected too.

2. `=` IS NOT A RESIDUE. gmx dssp inserts it as an EXTRA character where the
   chain breaks: ten residues with a gap in the middle came out as eleven
   characters, `~~~~~=~~~~~`. Reading it as a residue (as "loop") shifted every
   residue after the break down one row — in every frame with a break, and
   only in those, so a break that comes and goes would smear the map.

3. ROWS ARE RESIDUES AND COLUMNS ARE TIME. The rows were numbered 1..n by
   position in the selection, so `ri 206-216` was labelled 1-11; the columns
   were frame indices, which differ between replicas saved at different
   intervals. Rows now carry each residue's own index (mapped to chain and
   residue number by the runner, like every other residue map), and columns
   carry the frame times from -num.
"""
from pathlib import Path
from typing import Optional, Callable
from .base import BaseAnalysis

import sys
sys.path.insert(0, str(Path(__file__).parent.parent))
from core.gmx import run_gmx, parse_xvg


# One-symbol SS designations used by gmx dssp 2024 (from -h):
#   H alpha-helix, B isolated beta-bridge, E extended strand,
#   G 3_10-helix, I pi-helix, P kappa/PPII-helix, S bend,
#   T H-bonded turn, = break, ~ loop
#
# The NUMBERS are stored in every result ever computed, so they must not be
# reordered: a stored 3 has to keep meaning β-strand. `=` is not listed — it is
# removed before mapping (see the module docstring, point 2).
SS_CODES = {
    "H": 0,
    "G": 1,
    "I": 2,
    "E": 3,
    "B": 4,
    "P": 5,
    "T": 6,
    "S": 7,
    "~": 8,
    " ": 8,
}
LOOP = 8
CATEGORIES = ["α-helix", "3₁₀-helix", "π-helix", "β-strand", "β-bridge",
              "PPII helix", "turn", "bend", "loop"]
# The letter DSSP itself prints for each code, for anyone cross-checking a
# map against the raw .dat or a paper's DSSP string.
CATEGORY_CODES = ["H", "G", "I", "E", "B", "P", "T", "S", "~"]

# The group the context run uses. build_ndx_for_selections starts from the
# full default index, so it exists whether or not the user made groups.
CONTEXT_GROUP = "Protein"


# ─── Pure parsing — tested without GROMACS ───────────────────────────────────

def parse_dssp_lines(text: str) -> tuple[list[str], list[int]]:
    """
    The per-frame SS strings with break markers removed, and the number of
    breaks each frame had.

    A frame's string then has exactly one character per residue, which is
    what makes column r mean the same residue in every frame.
    """
    rows: list[str] = []
    breaks: list[int] = []
    for line in text.splitlines():
        if not line or line.startswith("#") or not line.strip():
            continue
        line = line.rstrip("\n")
        breaks.append(line.count("="))
        rows.append(line.replace("=", ""))
    return rows, breaks


def parse_select_indices(text: str) -> list[int]:
    """
    Residue indices from `gmx select -oi` with `-resnr index`.

    One line per frame: the time, the count, then the indices. Only the first
    frame is read — run against a .tpr there is only one, and a residue's
    membership of a static selection does not change.
    """
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith(("#", "@")):
            continue
        parts = s.split()
        try:
            n = int(float(parts[1]))
            vals = [int(float(v)) for v in parts[2:2 + n]]
        except (IndexError, ValueError):
            return []
        return vals if len(vals) == n else []
    return []


def build_dssp_result(lines: list[str], breaks: list[int],
                      context_res: Optional[list[int]],
                      selected_res: Optional[list[int]],
                      times_ns: Optional[list[float]],
                      context: str) -> dict:
    """
    The residue-by-time map from parsed output.

    `context_res` are the residues DSSP was run on, in output order;
    `selected_res` the ones the user asked to see. When both are known and
    the output has one character per context residue, the rows are exactly
    the selected residues. When they are not, the map still draws, with rows
    numbered by position and a note saying so — wrong row labels would be
    worse than none.
    """
    if not lines:
        raise RuntimeError(
            "gmx dssp output was empty — the selection may have matched no "
            "protein residues, or the structure lacks recognisable residues.")

    n_frames = len(lines)
    width = max(len(l) for l in lines)
    notes: list[str] = []

    def code(f: int, col: int) -> int:
        s = lines[f]
        return SS_CODES.get(s[col], LOOP) if col < len(s) else LOOP

    uneven = any(len(l) != width for l in lines)
    if (context_res and selected_res and not uneven
            and width == len(context_res)):
        pos = {r: i for i, r in enumerate(context_res)}
        keep = [r for r in selected_res if r in pos]
        cols = [pos[r] for r in keep]
        y = keep
        residues = keep
    else:
        cols = list(range(width))
        y = list(range(1, width + 1))
        residues = None
        notes.append(
            "Rows are numbered by position in the selection (1 = its first "
            "residue), not by residue number: GROMACS reported "
            f"{width} residues per frame, which did not match the "
            f"{len(context_res) if context_res else 'unknown number of'} "
            "residues the selection resolved to.")

    z = [[code(f, c) for f in range(n_frames)] for c in cols]

    if times_ns and len(times_ns) == n_frames:
        x, xlabel, time_x = [round(t, 4) for t in times_ns], "Time (ns)", True
    else:
        x, xlabel, time_x = list(range(n_frames)), "Frame", False
        notes.append("The frame times could not be read, so columns are "
                     "frame numbers rather than nanoseconds.")

    if breaks and min(breaks) != max(breaks):
        varying = sum(1 for b in breaks if b != min(breaks))
        notes.append(
            f"DSSP saw a chain break in some frames and not others ({varying} "
            f"of {n_frames}). That is usually a molecule split across the "
            "periodic box rather than a real break; the rows stay aligned "
            "either way, but the backbone either side of it may be "
            "misassigned in those frames.")

    if context != "protein":
        notes.append(
            "DSSP ran on the selection alone, so hydrogen bonds to residues "
            "outside it were not seen: the first and last residues of a helix "
            "that continues beyond the selection read as loop, and a strand "
            "whose partner is not selected is not found at all.")

    out = {
        "kind": "heatmap",
        "z": z,
        "x": x,
        "y": y,
        "xlabel": xlabel,
        "ylabel": "Residue",
        "zlabel": "Secondary structure",
        "title": "Secondary structure (DSSP)",
        "time_x": time_x,
        "categorical": True,
        "categories": CATEGORIES,
        "category_codes": CATEGORY_CODES,
        "dssp_context": context,
        "notes": notes,
    }
    if residues is not None:
        out["residues"] = residues
    return out


# ─── The analysis ────────────────────────────────────────────────────────────

class DSSPAnalysis(BaseAnalysis):
    type_id = "dssp"
    name = "Secondary structure (DSSP)"
    description = ("Per-residue secondary structure over time. Computed on the "
                   "whole protein so the selected residues are assigned in "
                   "context; only their rows are kept.")
    gmx_tool = "dssp"
    n_groups = 1
    group_prompts = ["Residues to show (DSSP itself runs on the whole protein)"]
    default_groups = ["Protein"]
    x_is_time = True

    async def _residues_of(self, sel: str, ctx: dict, work_dir: Path,
                           tag: str) -> Optional[list[int]]:
        """1-based residue indices covered by `sel`, or None if gmx can't say."""
        out = work_dir / f"_residues_{tag}.dat"
        args = ["select", "-s", ctx["tpr"], "-select", sel,
                "-seltype", "res_com", "-resnr", "index", "-oi", str(out)]
        if ctx.get("ndx"):
            args += ["-n", ctx["ndx"]]
        try:
            res = await run_gmx(args, cwd=work_dir, timeout=600)
        except Exception:
            return None
        if not res.get("success") or not out.exists():
            return None
        vals = parse_select_indices(out.read_text())
        return vals or None

    async def run(self, ctx: dict, work_dir: Path,
                  line_callback: Optional[Callable[[str], None]] = None) -> dict:
        """
        gmx dssp uses -sel (modern selection) instead of stdin group numbers,
        so we override run() rather than using the base stdin mechanism.
        """
        work_dir.mkdir(parents=True, exist_ok=True)
        stem = ctx.get("_out_name") or "dssp"
        out_dat = work_dir / f"{stem}.dat"
        out_num = work_dir / f"{stem}_num.xvg"
        ctx["_ss_out"] = out_dat

        # Selection: the resolved group name (or custom sel). gmx dssp -sel
        # accepts a group name that exists in the (optional) index file.
        groups = ctx.get("groups", []) or [CONTEXT_GROUP]
        sel = groups[0]

        selected = await self._residues_of(sel, ctx, work_dir, "selected")
        protein = (selected if sel == CONTEXT_GROUP
                   else await self._residues_of(CONTEXT_GROUP, ctx, work_dir, "protein"))
        in_context = bool(selected and protein and set(selected) <= set(protein))
        run_on = CONTEXT_GROUP if in_context else sel
        if line_callback:
            if in_context and sel != CONTEXT_GROUP:
                line_callback(f"DSSP on the whole protein ({len(protein)} residues), "
                              f"keeping the {len(selected)} selected — so their "
                              f"hydrogen bonds to the rest of the protein count")
            elif not in_context:
                line_callback("NOTE: could not place the selection within the "
                              "protein, so DSSP runs on the selection alone and "
                              "its end residues may be under-assigned")

        args = [
            "dssp",
            "-f", ctx["xtc"],
            "-s", ctx["tpr"],
            "-o", str(out_dat),
            "-num", str(out_num),
            "-sel", run_on,
            "-hmode", "dssp",   # pseudo-H from C/O — robust for MD trajectories
        ]
        if ctx.get("ndx"):
            args += ["-n", ctx["ndx"]]
        args += self.frame_args(ctx)

        result = await run_gmx(args, cwd=work_dir,
                               line_callback=line_callback, timeout=7200)
        if not result["success"]:
            raise RuntimeError(
                f"gmx dssp failed (exit {result['returncode']}).\n"
                f"Command: {result['cmd']}\n"
                f"stderr tail: {result['stderr'][-800:]}"
            )
        if not out_dat.exists():
            raise RuntimeError(
                f"gmx dssp produced no output.\nCommand: {result['cmd']}\n"
                f"stderr tail: {result['stderr'][-800:]}"
            )

        # Times from -num, in ps (no -tu: see base.py on why it is avoided).
        times_ns = None
        if out_num.exists():
            try:
                times_ns = [t / 1000.0 for t in parse_xvg(out_num)["x"]]
            except Exception:
                times_ns = None

        lines, breaks = parse_dssp_lines(out_dat.read_text())
        data = build_dssp_result(
            lines, breaks,
            context_res=protein if in_context else selected,
            selected_res=selected,
            times_ns=times_ns,
            context="protein" if in_context else "selection")
        data["_cmd"] = result["cmd"]
        return data

    def parse(self, output: Path, ctx: dict) -> dict:
        """Kept for the base-class contract; run() is the real entry point."""
        lines, breaks = parse_dssp_lines(output.read_text())
        return build_dssp_result(lines, breaks, None, None, None, "selection")
