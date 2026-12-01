"""
DSSP: what a row is, what a column is, and whether a helix is called a helix.

Sections 1-4 need nothing installed. Sections 5-7 run the REAL gmx dssp on
structures built here, where the right answer is known by construction:

  5. An ideal 24-residue α-helix, showing residues 8-18. Run on those residues
     alone, gmx dssp calls the two end residues loop; computed in the context
     of the whole protein, all eleven are helix. This is the check that the
     selection now only picks rows — if the analysis went back to running DSSP
     on the selection, it is this one that fails.
  6. Two stretches with a gap between them. gmx dssp inserts `=` as an extra
     character at the break; the rows after it must still be the residues
     they are labelled as.
  7. The time axis comes back in ns from -num.
"""
import asyncio, math, shutil, sys, tempfile, warnings
from pathlib import Path
warnings.filterwarnings("ignore")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from analyses.dssp import (parse_dssp_lines, parse_select_indices,
                           build_dssp_result, SS_CODES, CATEGORIES,
                           CATEGORY_CODES, DSSPAnalysis)

fails = 0


def check(name, ok, detail=""):
    global fails
    if not ok:
        fails += 1
    print(f"  {'ok  ' if ok else 'FAIL'}  {name}{'  — ' + str(detail) if detail else ''}")


# ── 1. Codes are stable ──────────────────────────────────────────────────────
print("1. code table")
check("every stored number keeps its meaning",
      [SS_CODES[c] for c in "HGIEBPTS~"] == list(range(9)))
check("a name for every code", len(CATEGORIES) == 9 and len(CATEGORY_CODES) == 9)
check("the letters line up with the names",
      CATEGORY_CODES[0] == "H" and CATEGORIES[0] == "α-helix"
      and CATEGORY_CODES[3] == "E" and CATEGORIES[3] == "β-strand"
      and CATEGORY_CODES[8] == "~" and CATEGORIES[8] == "loop")
check("`=` is not a code — it is removed, never mapped", "=" not in SS_CODES)

# ── 2. Parsing ───────────────────────────────────────────────────────────────
print("2. parsing")
rows, br = parse_dssp_lines("# comment\nHHHH=EEEE\n\nHHH~=EEEE\n~~~~~~~~\n")
check("break markers removed, one character per residue",
      rows == ["HHHHEEEE", "HHH~EEEE", "~~~~~~~~"], rows)
check("breaks counted per frame", br == [1, 1, 0], br)
check("gmx select -oi read",
      parse_select_indices("     0.000    3  206  207  208\n") == [206, 207, 208])
check("a truncated -oi line gives nothing, not a short list",
      parse_select_indices("0.000 4 1 2\n") == [])
check("comments and xvg headers skipped",
      parse_select_indices("# x\n@ y\n0 2 5 6\n") == [5, 6])

# ── 3. Rows are the selected residues ────────────────────────────────────────
print("3. rows")
lines = ["~HHHHE~", "~HHHHH~"]          # protein of 7 residues, 2 frames
r = build_dssp_result(lines, [0, 0], [1, 2, 3, 4, 5, 6, 7], [3, 4, 5, 6],
                      [0.0, 0.1], "protein")
check("one row per SELECTED residue", len(r["z"]) == 4, len(r["z"]))
check("rows labelled with their residue index", r["y"] == [3, 4, 5, 6], r["y"])
check("residues shipped for the runner to map to chain:resnum",
      r["residues"] == [3, 4, 5, 6])
check("residue 6 is a strand in frame 0 and a helix in frame 1",
      r["z"][3] == [SS_CODES["E"], SS_CODES["H"]], r["z"][3])
check("columns are time", r["time_x"] and r["x"] == [0.0, 0.1]
      and r["xlabel"] == "Time (ns)")
check("categorical, with names", r["categorical"] and r["categories"] == CATEGORIES)
check("computed in context: no caveat", r["notes"] == [], r["notes"])

# A break that comes and goes: rows must not shift in the frames that have it.
lines, br = parse_dssp_lines("HHH=EEE\nHHHEEE\n")
r = build_dssp_result(lines, br, [1, 2, 3, 4, 5, 6], [4, 5, 6], [0.0, 0.1], "protein")
check("rows after an intermittent break stay aligned",
      all(v == SS_CODES["E"] for row in r["z"] for v in row), r["z"])
check("an intermittent break is reported",
      any("chain break" in n for n in r["notes"]))

# ── 4. When the residues cannot be placed ────────────────────────────────────
print("4. fallbacks")
r = build_dssp_result(["HHHH"], [0], [1, 2, 3], [1, 2], None, "selection")
check("width mismatch: numbered by position, not mislabelled",
      r["y"] == [1, 2, 3, 4] and "residues" not in r)
check("...and says so", any("by position" in n for n in r["notes"]))
check("no times: frame numbers, labelled as such",
      r["xlabel"] == "Frame" and not r["time_x"])
check("run on the selection alone: the edge caveat is shown",
      any("selection alone" in n for n in r["notes"]))
try:
    build_dssp_result([], [], None, None, None, "protein")
    check("empty output is an error", False)
except RuntimeError:
    check("empty output is an error", True)

# ── 5-7. Real gmx dssp ───────────────────────────────────────────────────────
if not (shutil.which("gmx") or shutil.which("gmx_mpi")):
    print("  (gmx not on PATH — skipping the gmx dssp checks)")
    print("\nALL PASS" if fails == 0 else f"\n{fails} FAILED")
    sys.exit(1 if fails else 0)

import numpy as np


def _place(a, b, c, bond, angle, torsion):
    angle, torsion = math.radians(angle), math.radians(torsion)
    bc = (c - b) / np.linalg.norm(c - b)
    n = np.cross(b - a, bc); n /= np.linalg.norm(n)
    m = np.cross(n, bc)
    d = np.array([-bond * math.cos(angle), bond * math.sin(angle) * math.cos(torsion),
                  bond * math.sin(angle) * math.sin(torsion)])
    return c + d[0] * bc + d[1] * m + d[2] * n


def helix_backbone(n_res, phi=-57.0, psi=-47.0):
    """Ideal α-helix backbone (N, CA, C, O) by internal coordinates."""
    N = np.array([0., 0, 0]); CA = np.array([1.458, 0, 0]); C = CA + np.array([0.55, 1.42, 0])
    out = []
    for i in range(n_res):
        if i:
            pN, pCA, pC = out[-1]["N"], out[-1]["CA"], out[-1]["C"]
            N = _place(pN, pCA, pC, 1.329, 116.2, psi)
            CA = _place(pCA, pC, N, 1.458, 121.7, 180.0)
            C = _place(pC, N, CA, 1.525, 111.2, phi)
            out[-1]["O"] = _place(N, pCA, pC, 1.231, 120.5, 180.0)
        out.append({"N": N, "CA": CA, "C": C})
    out[-1]["O"] = _place(out[-1]["N"], out[-1]["CA"], out[-1]["C"], 1.231, 120.5, -60.0)
    return out


def write_pdb(path, residues):
    rows, s = [], 1
    for i, (shift, a) in enumerate(residues):
        for nm, el in (("N", "N"), ("CA", "C"), ("C", "C"), ("O", "O")):
            x, y, z = a[nm] + shift
            rows.append(f"ATOM  {s:5d}  {nm:<3s} ALA A{i + 1:4d}    "
                        f"{x:8.3f}{y:8.3f}{z:8.3f}  1.00  0.00           {el}")
            s += 1
    path.write_text("CRYST1  120.000  120.000  120.000  90.00  90.00  90.00 P 1           1\n"
                    + "\n".join(rows) + "\nTER\nEND\n")


W = Path(tempfile.mkdtemp())
centre = np.array([40.0, 40.0, 40.0])
helix = W / "helix.pdb"
write_pdb(helix, [(centre, a) for a in helix_backbone(24)])


def run(pdb, sel):
    ctx = {"tpr": str(pdb), "xtc": str(pdb), "groups": [sel], "_out_name": "t"}
    wd = W / f"run_{abs(hash((str(pdb), sel)))}"
    return asyncio.run(DSSPAnalysis().run(ctx, wd))


print("5. a helix is a helix to its last residue")
full = run(helix, "Protein")
check("whole protein: 24 rows, residues 1-24", full["y"] == list(range(1, 25)), full["y"])
check("whole protein: residues 2-23 helix",
      all(full["z"][i][0] == SS_CODES["H"] for i in range(1, 23)),
      "".join(CATEGORY_CODES[row[0]] for row in full["z"]))

part = run(helix, "resindex 8 to 18")
check("selection 8-18: rows are residues 8-18, not 1-11",
      part["y"] == list(range(8, 19)), part["y"])
check("selection 8-18: computed in the protein's context",
      part["dssp_context"] == "protein", part["dssp_context"])
check("selection 8-18: ALL eleven helix, ends included",
      all(row[0] == SS_CODES["H"] for row in part["z"]),
      "".join(CATEGORY_CODES[row[0]] for row in part["z"]))
check("selection 8-18: same codes as those rows of the full run",
      [row[0] for row in part["z"]] == [full["z"][i][0] for i in range(7, 18)])

print("6. a chain break does not shift the rows")
gap = W / "gap.pdb"
h = helix_backbone(12)
write_pdb(gap, [(centre, a) for a in h] + [(centre + np.array([0, 30.0, 0]), a) for a in h])
g = run(gap, "Protein")
check("24 rows for 24 residues, though gmx printed 25 characters",
      len(g["z"]) == 24 and g["y"] == list(range(1, 25)), len(g["z"]))
codes = "".join(CATEGORY_CODES[row[0]] for row in g["z"])
check("the second segment's helix sits on its own rows (14-23)",
      codes[13:23] == "H" * 10, codes)
check("and the first segment's on rows 2-11", codes[1:11] == "H" * 10, codes)

print("7. the columns are time")
check("time axis in ns from -num", part["time_x"] and part["xlabel"] == "Time (ns)"
      and len(part["x"]) == len(part["z"][0]), (part["xlabel"], part["x"]))

print("\nALL PASS" if fails == 0 else f"\n{fails} FAILED")
sys.exit(1 if fails else 0)
