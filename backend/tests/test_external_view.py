#!/usr/bin/env python3
"""
Handing a snapshot to ChimeraX or PyMOL.

WHAT CAN GO WRONG HERE, IN ORDER OF HOW BADLY
  1. open_in_default_app asks the OS to launch a program chosen by file
     extension. If the suffix allow-list stops working, that becomes "execute
     whatever this path points at". Tested first, and tested by its refusals.
  2. The selection colour is the one field that comes from the UI and ends up
     inside a file that a program executes. If it is not coerced, it is an
     injection point into a ChimeraX command script.
  3. An atom spec that silently means something NARROWER than the residues
     picked. It colours fewer residues than you chose and looks deliberate, so
     nothing tells you the figure is wrong.
  4. A representation or colour scheme the builders do not know about, applied
     silently as something near enough. A figure in the wrong scheme looks
     finished.
  5. Command order. ChimeraX stops a script at the first error, so anything
     emitted before `open` or before the colouring can cost everything after.

NOTHING HERE LAUNCHES ANYTHING. The one function that spawns a process is
exercised only through its refusal paths — a test that actually opened a file
would start a molecular viewer on whatever machine ran the suite.
"""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core.external_view import (  # noqa: E402
    SUFFIX_ALLOW, ViewSpec, chimerax_script, chimerax_spec, pymol_script,
    pymol_spec, open_in_default_app, _safe_colour, CX_REP, CX_COLOUR,
    PM_REP, PM_COLOUR,
)

fails = 0


def check(name, ok, detail=""):
    global fails
    if not ok:
        fails += 1
    print(f"  {'ok  ' if ok else 'FAIL'}  {name}" + (f"  — {detail}" if detail else ""))


#
# The frontend's own lists, from src/lib/nglSelection.ts. Duplicated on
# purpose: this is the contract. Adding a representation there without
# teaching the exporters about it means an export that silently substitutes
# something else, and this is the test that notices.
#
FRONTEND_REPS = ["cartoon", "ribbon", "tube", "backbone", "rope",
                 "licorice", "ball+stick", "spacefill", "point", "surface"]
FRONTEND_SCHEMES = ["chainname", "sstruc", "element", "resindex", "bfactor",
                    "value"]

SEL = [
    {"chain": "A", "resnum": 269, "resname": "CYS"},
    {"chain": "A", "resnum": 271, "resname": "LEU"},
    {"chain": "B", "resnum": 12, "resname": "ASP", "atom": "OD1"},
]


def _one_detect_answer() -> bool:
    """
    /api/chimerax/detect and external_view must not disagree.

    They did: two hardcoded lists, one of which was wrong. Whatever this
    machine has — including nothing — both must say the same thing, or the
    export button and the open button contradict each other about whether
    ChimeraX exists.
    """
    from core.chimerax import detect  # noqa: PLC0415
    from core.external_view import find_viewer  # noqa: PLC0415
    return detect().get("path") == find_viewer("chimerax")


def main():
    # ── 1. The allow-list, which is the only thing between this and "run
    #       anything the OS knows how to run" ──────────────────────────────
    print("\n1. What may be handed to the OS")

    for bad in ["run.sh", "thing.command", "App.app", "setup.exe", "payload",
                "notes.txt", "data.csv", "script.py"]:
        res = open_in_default_app(Path("/tmp") / bad)
        check(f"refuses {bad}", res.get("ok") is False, str(res.get("error"))[:60])

    check("the refusal names no file and launches nothing",
          open_in_default_app(Path("/tmp/x.sh")).get("ok") is False)

    # Suffix is checked BEFORE existence: a .sh that exists must still be
    # refused, and the refusal must not depend on the file being absent.
    tmp_sh = Path("/tmp/gromax_test_should_not_open.sh")
    tmp_sh.write_text("#!/bin/sh\necho no\n")
    try:
        res = open_in_default_app(tmp_sh)
        check("an EXISTING .sh is still refused", res.get("ok") is False,
              str(res.get("error"))[:60])
    finally:
        tmp_sh.unlink(missing_ok=True)

    check("a missing .pdb is reported, not opened",
          open_in_default_app(Path("/tmp/definitely_absent_1a2b3c.pdb")).get("ok")
          is False)

    check("scripts are allowed because this module writes them",
          {".cxc", ".pml"} <= SUFFIX_ALLOW)
    check("no executable suffix is allowed",
          not ({".sh", ".command", ".exe", ".bat", ".app", ".py", ".scpt"}
               & SUFFIX_ALLOW),
          str(sorted(SUFFIX_ALLOW)))

    res = open_in_default_app(Path("/tmp/x.pdb"), app="notaviewer")
    check("an unknown viewer name is refused", res.get("ok") is False)

    # ── 2. The colour, which is interpolated into an executable script ─────
    print("\n2. The selection colour is coerced, not escaped")

    check("a good hex colour survives", _safe_colour("#F7D24F") == "#f7d24f")
    for junk in ["", "red", "#xyzxyz", "#f7d24", "#f7d24ff",
                 "#fff\ncolor all red", "; quit", "$(whoami)", None]:
        got = _safe_colour(junk)
        check(f"coerces {junk!r}", got == "#f7d24f", got)

    hostile = ViewSpec(selection=SEL, selection_color="#000\nquit")
    body = chimerax_script("/tmp/f.pdb", hostile)
    check("no injected command reaches the .cxc", "quit" not in body)
    check("...and the fallback colour is used instead", "#f7d24f" in body)

    # ── 3. Atom specs ──────────────────────────────────────────────────────
    print("\n3. Atom specs name every residue picked")

    cx = chimerax_spec(SEL)
    check("chains are unioned with | , not juxtaposed", " | " in cx, cx)
    check("residues of one chain are listed together", "/A:269,271" in cx, cx)
    check("an atom-level pick keeps its atom", "/B:12@OD1" in cx, cx)
    check("every picked residue appears",
          all(str(n) in cx for n in (269, 271, 12)), cx)

    pm = pymol_spec(SEL)
    check("PyMOL unions with 'or'", " or " in pm, pm)
    check("PyMOL joins residue numbers with +", "resi 269+271" in pm, pm)
    check("PyMOL names the atom", "name OD1" in pm, pm)
    check("PyMOL qualifies by chain",
          "chain A" in pm and "chain B" in pm, pm)

    check("an unparseable residue number is dropped, not guessed",
          chimerax_spec([{"chain": "A", "resnum": "?"}]) == "")
    check("an empty selection yields an empty spec",
          chimerax_spec([]) == "" and pymol_spec([]) == "")
    check("a missing chain still produces a usable spec",
          chimerax_spec([{"chain": "", "resnum": 7}]) == ":7")

    # Order must not depend on click order, or the same figure re-exported
    # gives a different-looking script and diffs become unreadable.
    shuffled = [SEL[2], SEL[0], SEL[1]]
    check("the spec is stable regardless of pick order",
          chimerax_spec(shuffled) == chimerax_spec(SEL))

    # ── 4. Every representation and scheme is handled ──────────────────────
    print("\n4. No silent substitutions")

    for rep in FRONTEND_REPS:
        check(f"ChimeraX knows '{rep}'", rep in CX_REP)
        check(f"PyMOL knows '{rep}'", rep in PM_REP)

    for scheme in FRONTEND_SCHEMES:
        # 'value' is the app's own per-residue colouring. It has no equivalent
        # without the attribute file, so the requirement is that the script
        # SAYS so rather than quietly colouring by something else.
        if scheme == "value":
            for build in (chimerax_script, pymol_script):
                txt = build("/tmp/f.pdb", ViewSpec(color_scheme="value"))
                check(f"{build.__name__} explains 'value' rather than faking it",
                      "Export" in txt or "defattr" in txt or "spectrum b" in txt)
            continue
        check(f"ChimeraX knows '{scheme}'", scheme in CX_COLOUR)
        check(f"PyMOL knows '{scheme}'", scheme in PM_COLOUR)

    unknown = chimerax_script("/tmp/f.pdb", ViewSpec(rep="hypercube",
                                                     color_scheme="mood"))
    check("an unknown rep falls back AND says so",
          "show cartoons" in unknown and "hypercube" in unknown)
    check("an unknown scheme falls back AND says so",
          "color bychain" in unknown and "mood" in unknown)

    # ── 5. Command order ───────────────────────────────────────────────────
    print("\n5. Order: open, then look, then cosmetics")

    full = chimerax_script("/tmp/frame.pdb", ViewSpec(
        rep="surface", color_scheme="bfactor", selection=SEL,
        filters={"solvent": False, "ions": False, "hetero": True,
                 "hydrogens": False}))
    lines = full.splitlines()

    def idx(prefix):
        for i, ln in enumerate(lines):
            if ln.startswith(prefix):
                return i
        return -1

    i_open, i_rep = idx("open "), idx("show surfaces")
    i_col, i_sel = idx("color byattribute"), idx("name frozen")
    i_view = idx("view")
    check("open is the first command", i_open >= 0 and i_open < i_rep, str(i_open))
    check("representation precedes colour", 0 < i_rep < i_col, f"{i_rep},{i_col}")
    check("colour precedes the selection", 0 < i_col < i_sel, f"{i_col},{i_sel}")
    check("the view/cosmetics come last", i_sel < i_view, f"{i_sel},{i_view}")

    check("nothing is emitted before `open` but comments and blanks",
          all(ln.startswith("#") or not ln.strip() for ln in lines[:i_open]))

    # ── 6. Script hygiene ──────────────────────────────────────────────────
    print("\n6. Script text")

    # ChimeraX treats a leading # as a comment but needs mid-line # for model
    # specs and hex colours. A colour pushed to the start of a line would be
    # silently commented out — the selection would just not be coloured.
    for ln in lines:
        if "#f7d24f" in ln or "#ff4d4d" in ln:
            check("a hex colour is never at the start of a line",
                  not ln.lstrip().startswith("#f"), ln)

    check("the frame path is in the script", "/tmp/frame.pdb" in full)
    spaced = chimerax_script("/tmp/my frames/f.pdb", ViewSpec())
    check("a path with a space is quoted", '"/tmp/my frames/f.pdb"' in spaced,
          [l for l in spaced.splitlines() if l.startswith("open")][0])
    check("a path without spaces is not needlessly quoted",
          'open /tmp/frame.pdb' in full)

    hidden = chimerax_script("/tmp/f.pdb", ViewSpec(filters={
        "solvent": False, "ions": False, "hetero": False, "hydrogens": False}))
    for cmd in ["hide solvent", "hide ions", "hide ligand", "hide H"]:
        check(f"'{cmd}' is emitted when that filter is off", cmd in hidden)

    shown_all = chimerax_script("/tmp/f.pdb", ViewSpec(filters={
        "solvent": True, "ions": True, "hetero": True, "hydrogens": True}))
    check("nothing is hidden when every filter is on",
          "hide solvent" not in shown_all and "hide ions" not in shown_all
          and "hide H" not in shown_all)

    pml = pymol_script("/tmp/frame.pdb", ViewSpec(selection=SEL, rep="surface"))
    check("the .pml loads under a named object", "load /tmp/frame.pdb, snapshot" in pml)
    check("the .pml hides everything before showing one rep",
          pml.index("hide everything, snapshot") < pml.index("show surface"))
    check("the .pml deselects, so the pink squares do not hide the colour",
          "deselect" in pml)

    titled = chimerax_script("/tmp/f.pdb", ViewSpec(
        title="Y269C, replica 3, 345 ns", source_note="protein only"))
    check("the title is a comment at the top",
          titled.splitlines()[0] == "# Y269C, replica 3, 345 ns")
    check("the source note is recorded too", "protein only" in titled)

    # A deterministic timestamp, so two exports of one view are byte-identical
    # and a real change is visible in a diff.
    a = chimerax_script("/tmp/f.pdb", ViewSpec(), generated="2026-01-01 00:00")
    b = chimerax_script("/tmp/f.pdb", ViewSpec(), generated="2026-01-01 00:00")
    check("the same view produces the same script", a == b)

    # ── 7. The endpoint's path confinement ─────────────────────────────────
    print("\n7. Confinement of the path that gets opened")

    from core.structure import _within  # noqa: PLC0415 - keeps the import local

    with tempfile.TemporaryDirectory() as td:
        root = Path(td) / "project"
        (root / "frames").mkdir(parents=True)
        inside = root / "frames" / "f.pdb"
        inside.write_text("ATOM\n")

        check("a file in the project is inside it", _within(inside, root))
        check("the project root itself is inside it", _within(root, root))

        outside = Path(td) / "elsewhere.pdb"
        outside.write_text("ATOM\n")
        check("a sibling of the project is not inside it",
              not _within(outside, root))
        check("traversal out of the project is caught",
              not _within(root / "frames" / ".." / ".." / "elsewhere.pdb", root))
        check("an absolute path elsewhere is not inside it",
              not _within(Path("/etc/passwd"), root))

        # The check resolves first, so a symlink pointing out of the project
        # does not get through by having an innocent-looking path.
        link = root / "frames" / "escape.pdb"
        try:
            link.symlink_to(outside)
        except OSError:
            print("  note  symlinks unavailable here — skipping that case")
        else:
            check("a symlink out of the project is caught", not _within(link, root))

    # ── 8. Finding the viewer ──────────────────────────────────────────────
    print("\n8. Locating ChimeraX / PyMOL")

    #
    # The bug this pins: ChimeraX does not install as "ChimeraX.app". Both the
    # old detector here and the one behind /api/chimerax/detect looked for
    # /Applications/ChimeraX.app/Contents/MacOS/ChimeraX and so reported it
    # missing on a machine with two copies installed:
    #
    #     /Applications/ChimeraX-1.10-rc2025.06.01.app
    #     /Applications/ChimeraX-1.9-rc2024.10.31.app
    #
    from core.external_view import _version_key, _newest_mac_bundle  # noqa: PLC0415

    check("1.10 is newer than 1.9, compared as numbers",
          _version_key("ChimeraX-1.10-rc2025.06.01.app")
          > _version_key("ChimeraX-1.9-rc2024.10.31.app"))
    check("...which plain string order gets WRONG (the trap)",
          "ChimeraX-1.10-rc2025.06.01.app" < "ChimeraX-1.9-rc2024.10.31.app")
    check("a bundle with no version sorts without crashing",
          _version_key("PyMOL.app") == [])

    with tempfile.TemporaryDirectory() as td:
        apps = Path(td) / "Applications"
        apps.mkdir()
        for name in ("ChimeraX-1.9-rc2024.10.31.app",
                     "ChimeraX-1.10-rc2025.06.01.app",
                     "ChimeraX-1.2.app"):
            (apps / name).mkdir()

        import core.external_view as ev  # noqa: PLC0415
        saved = ev.MAC_APP_ROOTS
        ev.MAC_APP_ROOTS = (str(apps),)
        try:
            got = _newest_mac_bundle("chimerax")
            check("a versioned bundle is found at all", bool(got), str(got))
            check("the NEWEST version is chosen",
                  got is not None and got.endswith("ChimeraX-1.10-rc2025.06.01.app"),
                  str(got))
            check("a viewer that is not installed is still None",
                  _newest_mac_bundle("pymol") is None)
        finally:
            ev.MAC_APP_ROOTS = saved

    check("the two detectors now give one answer",
          _one_detect_answer())

    # ── 9. Cartoon proportions ─────────────────────────────────────────────
    print("\n9. Cartoon proportions")

    from core.external_view import CX_CARTOON_STYLE  # noqa: PLC0415

    cart = chimerax_script("/tmp/f.pdb", ViewSpec(rep="cartoon",
                                                  selection=SEL))
    for cmd in CX_CARTOON_STYLE:
        check(f"emitted: {cmd}", cmd in cart)

    check("the user's exact values are used, not rounded or reordered",
          CX_CARTOON_STYLE == [
              "cartoon style strand thickness 0.6 width 2.5",
              "cartoon style coil thickness 0.6",
              "cartoon style helix width 3.0 thickness 1.0",
          ], str(CX_CARTOON_STYLE))

    cl = cart.splitlines()

    def at(prefix):
        for i, ln in enumerate(cl):
            if ln.startswith(prefix):
                return i
        return -1

    # The ordering rule: proportions are a refinement, so they must not sit
    # between `open` and the things it would be worse to lose.
    check("styling comes after the colouring",
          at("color bychain") < at("cartoon style strand"))
    check("styling comes after the picked residues",
          at("name frozen") < at("cartoon style strand"))
    check("styling still precedes the view, so it is applied before framing",
          at("cartoon style helix") < at("view"))

    #
    # `cartoon style` with no cartoons on screen is at best a no-op and at
    # worst an error that costs every command after it — and in a spacefill or
    # licorice figure there is nothing for it to style.
    #
    for rep in ["spacefill", "licorice", "ball+stick", "backbone", "point"]:
        txt = chimerax_script("/tmp/f.pdb", ViewSpec(rep=rep))
        check(f"not emitted for '{rep}', which shows no cartoon",
              "cartoon style" not in txt)

    for rep in ["cartoon", "ribbon", "tube", "rope"]:
        txt = chimerax_script("/tmp/f.pdb", ViewSpec(rep=rep))
        check(f"emitted for '{rep}', which does", "cartoon style" in txt)

    check("emitted for an unknown rep too, which falls back to cartoon",
          "cartoon style" in chimerax_script("/tmp/f.pdb",
                                             ViewSpec(rep="hypercube")))

    # PyMOL is deliberately untouched: the equivalents are different settings
    # with different units, and guessing values would produce a figure that
    # silently is not the one asked for.
    check("the PyMOL script is not given invented equivalents",
          "cartoon style" not in pymol_script("/tmp/f.pdb",
                                              ViewSpec(rep="cartoon")))

    # ── 10. Highlights carry the colouring ─────────────────────────────────
    print("\n10. Highlights, not the analysis selection")

    from core.external_view import (  # noqa: PLC0415
        CX_LAYER_REP, PM_LAYER_REP, _safe_name)

    LAYERS = [
        {"name": "Y269 loop", "color": "#f79f4f", "rep": "licorice",
         "opacity": 1, "side_chains_only": True, "color_base": True,
         "residues": [{"chain": "A", "resnum": n} for n in (267, 268, 269)]},
        {"name": "binding pocket", "color": "#4fd0d0", "rep": "surface",
         "opacity": 0.5, "side_chains_only": False, "color_base": False,
         "residues": [{"chain": "A", "resnum": n} for n in (303, 377)]},
    ]
    hl = chimerax_script("/tmp/f.pdb",
                         ViewSpec(selection=SEL, highlights=LAYERS))

    check("each highlight becomes a named selection",
          "name frozen hl_Y269_loop /A:267,268,269" in hl
          and "name frozen hl_binding_pocket /A:303,377" in hl)
    check("each is coloured with its own colour",
          "color hl_Y269_loop #f79f4f" in hl
          and "color hl_binding_pocket #4fd0d0 target ab" in hl)
    check("its representation is applied to it",
          "style hl_Y269_loop & sidechain stick" in hl
          and "show hl_binding_pocket surfaces" in hl)
    check("opacity becomes transparency, as a percentage",
          "transparency hl_binding_pocket 50" in hl)
    check("a fully opaque highlight gets no transparency line",
          "transparency hl_Y269_loop" not in hl)

    #
    # The point of the change: the figure is coloured by the highlights, so the
    # analysis selection must not paint over them in a colour that means
    # something else entirely.
    #
    check("the picked selection is still NAMED", "name frozen gromax /A:269" in hl)
    # Checked line by line, not as a substring: the comment above it offers
    # `color gromax red` as something the user can type, and a substring test
    # matches that and passes for the wrong reason.
    check("...but is NOT coloured when highlights exist",
          not any(ln.startswith("color gromax") or ln.startswith("show gromax")
                  or ln.startswith("style gromax")
                  for ln in hl.splitlines()),
          next((ln for ln in hl.splitlines()
                if ln.startswith(("color gromax", "show gromax"))), ""))
    check("...and says why, so it does not look like a bug",
          "MEASURE" in hl)

    alone = chimerax_script("/tmp/f.pdb", ViewSpec(selection=SEL))
    check("with no highlights the picked selection is still coloured",
          "color gromax #f7d24f" in alone and "style gromax stick" in alone)

    # Ordering: the highlights ARE the figure, so they must not sit behind
    # anything optional.
    hls = hl.splitlines()

    def hat(prefix):
        for i, ln in enumerate(hls):
            if ln.startswith(prefix):
                return i
        return -1

    check("highlights come after the base colour",
          hat("color bychain") < hat("name frozen hl_"))
    check("highlights come BEFORE the display filters",
          hat("name frozen hl_") < hat("hide solvent"))
    check("highlights come before the cartoon proportions",
          hat("name frozen hl_") < hat("cartoon style"))
    check("within a highlight, colour precedes its representation",
          hl.index("color hl_Y269_loop") < hl.index("style hl_Y269_loop"))

    # Names come from the user, and `name frozen` takes a bare word.
    check("a space in a highlight name cannot split the command",
          " " not in _safe_name("Y269 loop", "1"))
    for raw, want in [("catalytic site", "hl_catalytic_site"),
                      ("", "hl_7"), ("269-271!", "hl_269_271"),
                      ("  ", "hl_7"), ("sel", "hl_sel")]:
        check(f"name {raw!r} -> {want}", _safe_name(raw, "7") == want,
              _safe_name(raw, "7"))
    check("a name never starts with a digit, which would not parse",
          not _safe_name("269", "1")[0].isdigit())

    check("a hostile highlight colour is coerced like any other",
          "quit" not in chimerax_script("/tmp/f.pdb", ViewSpec(highlights=[
              {**LAYERS[0], "color": "#000\nquit"}])))

    # A highlight that resolved to nothing is a typo in its selection: it draws
    # nothing in the app, so it must colour nothing here either.
    empty = chimerax_script("/tmp/f.pdb", ViewSpec(highlights=[
        {**LAYERS[0], "residues": []}]))
    check("a highlight with no residues is left out entirely",
          "Highlights" not in empty)

    check("'none' colours without adding a representation",
          CX_LAYER_REP["none"] == [] and PM_LAYER_REP["none"] == [])

    #
    # Every representation the highlight editor offers. LAYER_REPS in
    # StructureTab.tsx — duplicated here as the contract, same as FRONTEND_REPS.
    #
    for rep in ["none", "licorice", "ball+stick", "spacefill", "hyperball",
                "cartoon", "tube", "surface", "point"]:
        check(f"ChimeraX knows the highlight rep '{rep}'", rep in CX_LAYER_REP)
        check(f"PyMOL knows the highlight rep '{rep}'", rep in PM_LAYER_REP)

    approx = chimerax_script("/tmp/f.pdb", ViewSpec(highlights=[
        {**LAYERS[0], "rep": "hyperball"}]))
    check("a substituted representation says so in the script",
          "no ChimeraX equivalent" in approx)

    pm_hl = pymol_script("/tmp/f.pdb", ViewSpec(highlights=LAYERS))
    check("PyMOL names and colours each highlight too",
          "select hl_Y269_loop, snapshot and ((chain A and resi 267+268+269))"
          in pm_hl and "color 0xf79f4f, hl_Y269_loop" in pm_hl)
    check("PyMOL applies the highlight representation",
          "show surface, hl_binding_pocket" in pm_hl)
    check("PyMOL deselects so the markers do not hide the colours",
          pm_hl.rstrip().count("deselect") >= 1)

    print("ALL PASS" if not fails else f"{fails} FAILED")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
