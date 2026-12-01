"""
Hand a snapshot to the user's own molecular viewer.

WHY THIS EXISTS
The in-app viewer is for finding the moment worth looking at. Preparing that
moment for publication is a different job — ray-traced lighting, hand-placed
labels, a reviewer's requested orientation — and ChimeraX and PyMOL already do
it far better than anything that could be rebuilt here. So the app's job ends
at the handoff: write the frame, write a script that reproduces what was on
screen, and let the OS open it in whatever the user has set as standard.

WHY A SCRIPT AND NOT JUST THE PDB
A bare PDB opens as a grey cartoon with no sense of what you were looking at,
and the colouring, the display filters and the residues you had picked all have
to be rebuilt by hand — the moment where a 269 becomes a 271 and nobody
notices. The script carries them across, so the viewer comes up showing what
the app was showing.

THE COMMAND-ORDER RULE
ChimeraX stops executing a .cxc at the first command that errors, and PyMOL
carries on but leaves the state half-applied. Either way a single unsupported
command can cost you everything after it. So the scripts are ordered by how
much it costs to lose:

    open  ->  representation  ->  colour  ->  filters  ->  selection  ->  looks

The structure therefore always opens and is always coloured, and anything that
fails costs only cosmetics. Do not reorder these for tidiness.

WHAT IS VERIFIED AND WHAT IS NOT
Neither ChimeraX nor PyMOL is installed on the machine this was written on, so
the command TEXT is pinned by tests and the command BEHAVIOUR is not. Commands
are chosen conservatively for that reason, and the ones carrying the most
uncertainty are deliberately last — see the order rule above. Where an app
feature has no command this can be sure of, the script says so in a comment
rather than guessing: a comment costs the user one manual step, while a wrong
command that happens to parse costs them a wrong figure.

SAFETY
`open_in_default_app` asks the OS to launch a program chosen by file extension,
which is a much bigger thing than it looks. Two limits, both of which must stay:
the suffix is checked against SUFFIX_ALLOW, and the caller is responsible for
having CONSTRUCTED the path rather than received it. The endpoint that uses
this takes a snapshot identity, never a path, so there is no path for a caller
to point somewhere else. See the note in electron/main.js about the three
handlers that were removed for getting exactly this wrong.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from typing import Optional

log = logging.getLogger("gromax.external_view")

# ─── Opening a file with whatever the user has set as standard ────────────────

#
# Extensions we will hand to the OS.
#
# Coordinates are inert data. The two script formats are not — a .cxc is a list
# of ChimeraX commands and a .pml a list of PyMOL ones — so they are here ONLY
# because this module also writes them, into a directory inside the open
# project. Nothing else should be added to this set without the same argument.
#
SUFFIX_ALLOW = {".pdb", ".cif", ".mmcif", ".gro", ".cxc", ".pml"}

#: Where to look for a named viewer, when the user asks for one specifically
#: rather than for whatever the OS has registered. ChimeraX is listed first on
#: each platform purely because /api/chimerax/detect already looks for it.
VIEWER_PATHS: dict[str, dict[str, list[str]]] = {
    "chimerax": {
        "darwin": ["/Applications/ChimeraX.app/Contents/MacOS/ChimeraX"],
        "win32": [r"C:\Program Files\ChimeraX\bin\ChimeraX.exe"],
        "linux": ["/usr/bin/chimerax", "/usr/local/bin/chimerax",
                  "/opt/UCSF/ChimeraX/bin/ChimeraX"],
        "commands": ["ChimeraX", "chimerax"],
    },
    "pymol": {
        "darwin": ["/Applications/PyMOL.app/Contents/MacOS/PyMOL"],
        "win32": [r"C:\Program Files\PyMOL\PyMOLWin.exe"],
        "linux": ["/usr/bin/pymol", "/usr/local/bin/pymol"],
        "commands": ["pymol", "PyMOL"],
    },
}

#: macOS application bundle names, for `open -a`.
MAC_APP_NAMES = {"chimerax": "ChimeraX", "pymol": "PyMOL"}

#
# What the bundles are actually called, and where they actually are.
#
# ChimeraX does NOT install as "ChimeraX.app". Real installs on this machine:
#
#     /Applications/ChimeraX-1.10-rc2025.06.01.app
#     /Applications/ChimeraX-1.9-rc2024.10.31.app
#
# so a hardcoded "/Applications/ChimeraX.app/Contents/MacOS/ChimeraX" reports
# ChimeraX as missing on a machine that has two copies of it. Globs, not fixed
# paths — and ~/Applications too, which is where an install without admin
# rights lands.
#
MAC_APP_GLOBS = {
    "chimerax": ["ChimeraX*.app", "UCSF ChimeraX*.app"],
    "pymol": ["PyMOL*.app", "MacPyMOL*.app"],
}
MAC_APP_ROOTS = ("/Applications", "~/Applications")


def _version_key(name: str) -> list[int]:
    """
    Sort key from the numbers in a bundle name, compared as NUMBERS.

    Lexicographically "ChimeraX-1.10" sorts before "ChimeraX-1.9", so sorting
    by name picks the older release on exactly the machine that has both — and
    silently, since both exist and both open.
    """
    return [int(n) for n in re.findall(r"\d+", name)]


def _newest_mac_bundle(name: str) -> Optional[str]:
    """The highest-versioned matching .app bundle, or None."""
    found: list[Path] = []
    for root in MAC_APP_ROOTS:
        base = Path(root).expanduser()
        if not base.is_dir():
            continue
        for pattern in MAC_APP_GLOBS.get(name, []):
            found.extend(p for p in base.glob(pattern) if p.is_dir())
    if not found:
        return None
    return str(max(found, key=lambda p: (_version_key(p.name), p.name)))


def find_viewer(name: str) -> Optional[str]:
    """
    Locate a named viewer, or None.

    On macOS this may return an .app BUNDLE rather than an executable, which is
    what `open -a` wants: launching Contents/MacOS/ChimeraX directly starts a
    second copy instead of reusing the one already running, which for someone
    with ChimeraX open is a worse outcome than not opening at all.
    """
    spec = VIEWER_PATHS.get(name.lower())
    if not spec:
        return None
    for cmd in spec.get("commands", []):
        found = shutil.which(cmd)
        if found:
            return found
    if sys.platform == "darwin":
        bundle = _newest_mac_bundle(name.lower())
        if bundle:
            return bundle
    key = "win32" if sys.platform.startswith("win") else (
        "darwin" if sys.platform == "darwin" else "linux")
    for guess in spec.get(key, []):
        if Path(guess).exists():
            return guess
    return None


def detect_viewers() -> dict:
    """Which viewers are installed, so the UI can name the button."""
    return {name: find_viewer(name) for name in VIEWER_PATHS}


def open_in_default_app(path: Path, app: Optional[str] = None) -> dict:
    """
    Ask the OS to open `path`, optionally in a specific app.

    `app` is a key of VIEWER_PATHS, not an arbitrary program: a free-text
    program name here would make this an "execute anything" call with extra
    steps. With `app` unset the OS decides, which is the whole point — a PyMOL
    user should get PyMOL without this module having an opinion.

    Returns a dict rather than raising, because "no application is registered
    for .pdb" is an ordinary thing to tell the user about and not an error in
    the app.
    """
    path = Path(path)
    if path.suffix.lower() not in SUFFIX_ALLOW:
        # Not a message to make friendlier: reaching this means a caller tried
        # to open something this module has no business opening.
        return {"ok": False,
                "error": f"Refusing to open a {path.suffix or 'suffixless'} "
                         f"file. Allowed: {', '.join(sorted(SUFFIX_ALLOW))}."}
    if not path.is_file():
        return {"ok": False, "error": f"File not found: {path}"}

    target = str(path)

    if app:
        exe = find_viewer(app)
        if not exe:
            return {"ok": False, "viewer_missing": app,
                    "error": f"{app} does not appear to be installed."}

    try:
        if sys.platform == "darwin":
            if app:
                # The located bundle, not the bare name: the name only works
                # if the bundle happens to be called that, and ChimeraX's is
                # called ChimeraX-1.10-rc2025.06.01.app.
                found = find_viewer(app) or MAC_APP_NAMES.get(app.lower(), app)
                cmd = ["open", "-a", found, target]
            else:
                cmd = ["open", target]
            done = subprocess.run(cmd, capture_output=True, text=True)
            if done.returncode != 0:
                return {"ok": False, "path": target,
                        "error": _mac_open_error(done.stderr, path, app)}

        elif sys.platform.startswith("win"):
            if app:
                subprocess.Popen([find_viewer(app), target])
            else:
                # The documented way to use the registered handler. Unlike
                # `start`, it needs no shell, so no quoting to get wrong.
                os.startfile(target)  # type: ignore[attr-defined]  # noqa: S606

        elif sys.platform.startswith("linux"):
            exe = find_viewer(app) if app else shutil.which("xdg-open")
            if not exe:
                return {"ok": False, "path": target,
                        "error": "xdg-open is not available, so the desktop's "
                                 "default application cannot be looked up. "
                                 "Install xdg-utils, or pick a viewer."}
            # Detached: xdg-open returns at once, but a viewer started directly
            # does not, and holding the request open until the user quits
            # ChimeraX would block a worker for the rest of the afternoon.
            subprocess.Popen([exe, target],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            return {"ok": False, "path": target,
                    "error": f"Unsupported platform: {sys.platform}"}

    except Exception as e:  # noqa: BLE001 - report verbatim, never swallow
        return {"ok": False, "path": target, "error": str(e)}

    return {"ok": True, "path": target, "app": app or "system default"}


def _mac_open_error(stderr: str, path: Path, app: Optional[str]) -> str:
    """
    Turn `open`'s terse failure into something actionable.

    The common case is a clean install with no viewer: `open` says only
    "Unable to find application", which reads like the FILE is missing.
    """
    raw = (stderr or "").strip()
    if app:
        return f"{app} could not be launched. {raw}".strip()
    if "no application" in raw.lower() or "unable to find" in raw.lower() \
            or not raw:
        return (f"No application is set to open {path.suffix} files. "
                f"Install ChimeraX or PyMOL, or right-click the file in Finder "
                f"and use Open With → Always Open With.")
    return raw


# ─── Describing what the app was showing ─────────────────────────────────────

class ViewSpec:
    """
    The in-app viewer's state, in the terms the viewer itself uses.

    A plain class and not a pydantic model: the HTTP layer validates the
    request, and the script builders are then pure functions over this, which
    is what lets the tests pin the generated text without a running server.
    """

    def __init__(self, rep: str = "cartoon", color_scheme: str = "chainname",
                 filters: Optional[dict] = None,
                 selection: Optional[list[dict]] = None,
                 selection_color: str = "#f7d24f",
                 highlights: Optional[list[dict]] = None,
                 title: str = "", source_note: str = ""):
        self.rep = (rep or "cartoon").lower()
        self.color_scheme = (color_scheme or "chainname").lower()
        self.filters = {"solvent": False, "ions": False,
                        "hetero": True, "hydrogens": False}
        if filters:
            self.filters.update({k: bool(v) for k, v in filters.items()
                                 if k in self.filters})
        self.selection = selection or []
        self.selection_color = _safe_colour(selection_color)
        #
        # The named, coloured highlights — the figure's actual colouring.
        #
        # Arriving as RESIDUES, not as the NGL selection string the app stores.
        # A highlight may say `within 5 of (:A and 269)`, which is a geometric
        # question about one set of coordinates and can only be answered where
        # the structure is loaded. The renderer has already answered it (it has
        # to, to draw the thing), so the answer travels and no NGL grammar has
        # to be reimplemented in Python against a frame it cannot see.
        #
        self.highlights = [h for h in (highlights or []) if h.get("residues")]
        self.title = title
        self.source_note = source_note


def _safe_colour(c: str, fallback: str = "#f7d24f") -> str:
    """
    A hex colour, or the fallback.

    This string is interpolated into a command script, so it is the one field
    here that comes from the UI and ends up as something a program executes.
    Anything that is not six hex digits is replaced rather than escaped.
    """
    s = (c or "").strip()
    if len(s) == 7 and s[0] == "#":
        try:
            int(s[1:], 16)
            return s.lower()
        except ValueError:
            pass
    return fallback


def _safe_name(name: str, fallback: str) -> str:
    """
    A ChimeraX-safe name for a highlight.

    `name frozen <name> <spec>` takes a bare word, and a highlight is named by
    the user — "catalytic site", "Y269 loop", anything. A space would end the
    name and turn the rest into part of the spec, so this is sanitised rather
    than quoted, and prefixed so it cannot collide with a ChimeraX keyword or
    start with a digit.
    """
    cleaned = re.sub(r"[^A-Za-z0-9_]+", "_", (name or "").strip()).strip("_")
    return f"hl_{cleaned or fallback}"


def _group_by_chain(selection: list[dict]) -> list[tuple[str, list[dict]]]:
    """Picked residues grouped by chain, each chain's residues in order."""
    by_chain: dict[str, list[dict]] = {}
    for r in selection:
        chain = str(r.get("chain") or "").strip()
        try:
            resnum = int(r.get("resnum"))
        except (TypeError, ValueError):
            continue
        by_chain.setdefault(chain, []).append(
            {"resnum": resnum, "atom": (r.get("atom") or "").strip()})
    out = []
    for chain in sorted(by_chain):
        rows = sorted(by_chain[chain], key=lambda r: (r["resnum"], r["atom"]))
        out.append((chain, rows))
    return out


def chimerax_spec(selection: list[dict]) -> str:
    """
    A ChimeraX atom spec for the picked residues, e.g. `/A:269,271 | /B:12`.

    Chains are unioned with `|` rather than concatenated. Two specs written
    next to each other are not reliably a union, and an atom spec that silently
    means something narrower than intended is the failure mode worth avoiding
    here: it colours fewer residues than you picked and looks deliberate.
    """
    parts = []
    for chain, rows in _group_by_chain(selection):
        ch = f"/{chain}" if chain else ""
        # Atom-level picks keep their atom name; residue-level ones do not get
        # one invented for them.
        atomed = [r for r in rows if r["atom"]]
        plain = [r for r in rows if not r["atom"]]
        if plain:
            nums = ",".join(str(r["resnum"]) for r in plain)
            parts.append(f"{ch}:{nums}")
        for r in atomed:
            parts.append(f"{ch}:{r['resnum']}@{r['atom']}")
    return " | ".join(parts)


def pymol_spec(selection: list[dict]) -> str:
    """A PyMOL selection expression for the picked residues."""
    parts = []
    for chain, rows in _group_by_chain(selection):
        atomed = [r for r in rows if r["atom"]]
        plain = [r for r in rows if not r["atom"]]
        chain_bit = f"chain {chain} and " if chain else ""
        if plain:
            nums = "+".join(str(r["resnum"]) for r in plain)
            parts.append(f"({chain_bit}resi {nums})")
        for r in atomed:
            parts.append(f"({chain_bit}resi {r['resnum']} and name {r['atom']})")
    return " or ".join(parts)


# ─── ChimeraX ────────────────────────────────────────────────────────────────

#
# How the app's representations map onto ChimeraX.
#
# `None` means "no faithful equivalent" and produces a comment in the script
# instead of a command. A near-enough substitute applied silently is worse than
# a cartoon plus one line telling you what to type: the figure looks finished
# and is not what you asked for.
#
CX_REP = {
    "cartoon":    ["hide atoms", "show cartoons"],
    "ribbon":     ["hide atoms", "show cartoons"],
    "rope":       ["hide atoms", "show cartoons"],
    "tube":       ["hide atoms", "show cartoons"],
    "backbone":   ["hide cartoons", "show @N,CA,C,O atoms", "style stick"],
    "licorice":   ["hide cartoons", "show atoms", "style stick"],
    "ball+stick": ["hide cartoons", "show atoms", "style ball"],
    "spacefill":  ["hide cartoons", "show atoms", "style sphere"],
    "point":      ["hide cartoons", "show atoms", "style stick"],
    "surface":    ["show surfaces"],
}

#
# Colour schemes. A list, because some need more than one command.
#
# `sstruc` is the least certain entry here: it relies on helix/strand/coil
# being usable as atom specs. It is included rather than downgraded to
# `bychain` because a figure coloured by the wrong scheme looks finished, and
# by the time the colour matters the structure is already open — see the
# command-order rule in the module docstring for what a failure here costs.
#
#
# Cartoon proportions.
#
# ChimeraX's defaults draw helices and strands at the same thickness, which on
# a 403-residue protein reads as one undifferentiated ribbon. These are the
# values the user had been typing by hand after every open — a flatter coil and
# strand against a chunkier helix, so secondary structure is legible at figure
# size without needing colour to carry it.
#
# Emitted verbatim, and only when the script actually shows cartoons.
#
CX_CARTOON_STYLE = [
    "cartoon style strand thickness 0.6 width 2.5",
    "cartoon style coil thickness 0.6",
    "cartoon style helix width 3.0 thickness 1.0",
]

#
# A highlight's overlay representation, in ChimeraX terms.
#
# `{spec}` is substituted with the highlight's own atom spec. 'none' means
# colour only — the common case, and the reason the list can be empty: a
# highlight that paints a loop orange on the cartoon needs no overlay at all.
#
CX_LAYER_REP = {
    "none":       [],
    "licorice":   ["show {spec} atoms", "style {spec} stick"],
    "ball+stick": ["show {spec} atoms", "style {spec} ball"],
    "spacefill":  ["show {spec} atoms", "style {spec} sphere"],
    "hyperball":  ["show {spec} atoms", "style {spec} ball"],
    "cartoon":    ["show {spec} cartoons"],
    "tube":       ["show {spec} cartoons"],
    "surface":    ["show {spec} surfaces"],
    "point":      ["show {spec} atoms", "style {spec} stick"],
}

#: Representations with no faithful ChimeraX equivalent, noted in the script so
#: the substitution is visible rather than silent.
CX_LAYER_APPROX = {"hyperball": "ball+stick", "tube": "cartoon",
                   "point": "thin sticks"}

CX_COLOUR = {
    "chainname": ["color bychain"],
    "element":   ["color byelement"],
    "resindex":  ["rainbow residues"],
    "bfactor":   ["color byattribute bfactor palette ^RdYlBu"],
    "sstruc":    ["color helix #ff4d4d", "color strand #ffd24d",
                  "color coil #cfcfcf"],
}


def chimerax_script(structure_path: str, view: ViewSpec,
                    generated: Optional[str] = None) -> str:
    """
    A .cxc reproducing the app's view, as a starting point for a figure.

    Readability is a requirement, not a nicety: the user is going to edit this
    by hand, and a generated script nobody can read gets deleted and redone
    from scratch, which defeats the point of generating it.
    """
    stamp = generated or datetime.now().strftime("%Y-%m-%d %H:%M")
    L: list[str] = [
        f"# {view.title or 'GroMax GUI snapshot'}",
    ]
    if view.source_note:
        L.append(f"# {view.source_note}")
    L += [
        f"# Written by GroMax GUI, {stamp}. Edit freely — this is a starting point.",
        "#",
        "# Commands are ordered so that a failure costs as little as possible:",
        "# the structure opens and is coloured before anything optional runs.",
        "",
        f"open {_quote_cx(structure_path)}",
        "",
        "# ── Representation ──────────────────────────────────────────────────",
    ]

    rep_cmds = CX_REP.get(view.rep)
    if rep_cmds:
        L += rep_cmds
    else:
        rep_cmds = ["hide atoms", "show cartoons"]
        L += rep_cmds + [
            f"# The app was showing '{view.rep}', which has no direct",
            "# ChimeraX equivalent — cartoon used instead."]
    cartoons = "show cartoons" in rep_cmds

    L += ["", "# ── Colour ─────────────────────────────────────────────────────────"]
    if view.color_scheme in CX_COLOUR:
        L += CX_COLOUR[view.color_scheme]
    elif view.color_scheme == "value":
        L += [
            "color bychain",
            "#",
            "# The app was colouring by an analysis result. That needs the",
            "# per-residue values as a ChimeraX attribute, which GroMax writes",
            "# separately: Results tab → the analysis → Export for ChimeraX.",
            "# Open the .defattr it produces alongside this file, then:",
            "#     color byattribute <name> palette ^RdYlBu",
        ]
    else:
        L += ["color bychain",
              f"# The app was colouring by '{view.color_scheme}', which has no",
              "# ChimeraX equivalent this can be sure of — by chain instead."]

    #
    # The highlights: the figure's real colouring, so they come straight after
    # the base colour and before everything optional. Within each highlight the
    # colour is emitted FIRST, so a representation command that fails leaves a
    # correctly coloured figure rather than an uncoloured one.
    #
    if view.highlights:
        L += ["", "# ── Highlights ─────────────────────────────────────────────────────",
              "# Each is a named selection: `view hl_<name>`, `hide hl_<name>`, …"]
        for i, h in enumerate(view.highlights):
            spec = chimerax_spec(h.get("residues") or [])
            if not spec:
                continue
            nm = _safe_name(h.get("name") or "", str(i + 1))
            colour = _safe_colour(h.get("color") or "", "#f79f4f")
            rep = str(h.get("rep") or "none").lower()
            L += ["", f"name frozen {nm} {spec}"]
            #
            # colorBase off means "do not repaint the ribbon underneath", so
            # the colour is restricted to atoms and bonds. On, it paints
            # everything, which is what makes a highlighted loop a coloured
            # stretch of cartoon.
            #
            if h.get("color_base", True):
                L.append(f"color {nm} {colour}")
            else:
                L.append(f"color {nm} {colour} target ab")

            opacity = h.get("opacity", 1)
            try:
                pct = max(0, min(100, round((1.0 - float(opacity)) * 100)))
            except (TypeError, ValueError):
                pct = 0
            if pct:
                L.append(f"transparency {nm} {pct}")

            rep_spec = f"{nm} & sidechain" if h.get("side_chains_only") else nm
            for cmd in CX_LAYER_REP.get(rep, []):
                L.append(cmd.format(spec=rep_spec))
            if rep in CX_LAYER_APPROX:
                L.append(f"# '{rep}' has no ChimeraX equivalent — "
                         f"{CX_LAYER_APPROX[rep]} used instead.")
            elif rep not in CX_LAYER_REP:
                L.append(f"# '{rep}' is not a representation this knows; "
                         f"coloured only.")

    filters = []
    if not view.filters["solvent"]:
        filters.append("hide solvent")
    if not view.filters["ions"]:
        filters.append("hide ions")
    if not view.filters["hetero"]:
        filters.append("hide ligand")
    if not view.filters["hydrogens"]:
        filters.append("hide H")
    if filters:
        L += ["", "# ── What the app had hidden ────────────────────────────────────────"]
        L += filters

    if view.selection:
        spec = chimerax_spec(view.selection)
        if spec:
            L += [
                "",
                "# ── The residues picked in the app ────────────────────────────────",
            ]
            #
            # The picked selection is the ANALYSIS selection — the residues
            # that will be measured — not a figure. When highlights exist they
            # are what the figure is coloured by, so this is named and left
            # alone; colouring it too would paint over them with a colour that
            # means something else.
            #
            if view.highlights:
                L += [
                    "# This is what the app will MEASURE, not part of the",
                    "# colouring — the highlights above are. Named so you can",
                    "# reach it: `color gromax red`, `view gromax`, …",
                    f"name frozen gromax {spec}",
                ]
            else:
                L += [
                    "# Named so you can reuse it: `color gromax red`, `view gromax`, …",
                    f"name frozen gromax {spec}",
                    f"color gromax {view.selection_color}",
                    "show gromax atoms",
                    "style gromax stick",
                ]

    if cartoons:
        #
        # After the colour and the selection, not with the representation.
        #
        # ChimeraX stops a script at the first command that errors, so the
        # module's ordering rule puts each command after everything it would be
        # worse to lose. Proportions are a refinement; the colouring and the
        # picked residues are the figure. Moving these three lines up to sit
        # beside `show cartoons` would read more tidily and would cost all of
        # that if one of them ever failed.
        #
        L += ["",
              "# ── Cartoon proportions ───────────────────────────────────────────"]
        L += CX_CARTOON_STYLE

    L += [
        "",
        "# ── Figure defaults — change these first ──────────────────────────",
        "set bgColor white",
        "lighting soft",
        "graphics silhouettes true",
        "view",
        "",
        "# To save the image:",
        "#     save ~/Desktop/figure.png width 2000 supersample 3 "
        "transparentBackground true",
    ]
    return "\n".join(L) + "\n"


def _quote_cx(path: str) -> str:
    """
    ChimeraX paths: quote only when needed.

    A space in the path splits the command into arguments and `open` then
    reports that it cannot find a file whose name is the first half of the real
    one. Quoting unconditionally would be safer still but makes every generated
    script look like it expects trouble.
    """
    return f'"{path}"' if any(c in path for c in ' \t"') else path


# ─── PyMOL ───────────────────────────────────────────────────────────────────

PM_REP = {
    "cartoon":    ["show cartoon, snapshot"],
    "ribbon":     ["show ribbon, snapshot"],
    "rope":       ["show cartoon, snapshot", "set cartoon_tube_radius, 0.5, snapshot"],
    "tube":       ["show cartoon, snapshot", "cartoon tube, snapshot"],
    "backbone":   ["show sticks, snapshot and name N+CA+C+O"],
    "licorice":   ["show sticks, snapshot"],
    "ball+stick": ["show sticks, snapshot", "show spheres, snapshot",
                   "set sphere_scale, 0.25, snapshot"],
    "spacefill":  ["show spheres, snapshot"],
    "point":      ["show lines, snapshot"],
    "surface":    ["show surface, snapshot"],
}

PM_LAYER_REP = {
    "none":       [],
    "licorice":   ["show sticks, {spec}"],
    "ball+stick": ["show sticks, {spec}", "show spheres, {spec}",
                   "set sphere_scale, 0.25, {spec}"],
    "spacefill":  ["show spheres, {spec}"],
    "hyperball":  ["show sticks, {spec}", "show spheres, {spec}",
                   "set sphere_scale, 0.25, {spec}"],
    "cartoon":    ["show cartoon, {spec}"],
    "tube":       ["show cartoon, {spec}"],
    "surface":    ["show surface, {spec}"],
    "point":      ["show lines, {spec}"],
}

PM_COLOUR = {
    "chainname": ["util.cbc"],
    "element":   ["util.cnc"],
    "sstruc":    ["color red, ss H", "color yellow, ss S", "color grey80, ss L+''"],
    "resindex":  ["spectrum count, rainbow, snapshot and name CA"],
    "bfactor":   ["spectrum b, blue_white_red, snapshot"],
}


def pymol_script(structure_path: str, view: ViewSpec,
                 generated: Optional[str] = None) -> str:
    """A .pml reproducing the app's view. Same ordering rule as the .cxc."""
    stamp = generated or datetime.now().strftime("%Y-%m-%d %H:%M")
    L: list[str] = [f"# {view.title or 'GroMax GUI snapshot'}"]
    if view.source_note:
        L.append(f"# {view.source_note}")
    L += [
        f"# Written by GroMax GUI, {stamp}. Edit freely — this is a starting point.",
        "",
        f"load {structure_path}, snapshot",
        "hide everything, snapshot",
        "",
        "# ── Representation ──────────────────────────────────────────────────",
    ]
    L += PM_REP.get(view.rep, ["show cartoon, snapshot"])

    L += ["", "# ── Colour ─────────────────────────────────────────────────────────"]
    if view.color_scheme in PM_COLOUR:
        L += PM_COLOUR[view.color_scheme]
    elif view.color_scheme == "value":
        L += ["util.cbc",
              "# The app was colouring by an analysis result; PyMOL can read",
              "# those from a B-factor column. Results tab → Export, then:",
              "#     spectrum b, blue_white_red, snapshot"]
    else:
        L += ["util.cbc"]

    if view.highlights:
        L += ["", "# ── Highlights ─────────────────────────────────────────────────────"]
        for i, h in enumerate(view.highlights):
            spec = pymol_spec(h.get("residues") or [])
            if not spec:
                continue
            nm = _safe_name(h.get("name") or "", str(i + 1))
            colour = _safe_colour(h.get("color") or "", "#f79f4f")
            rep = str(h.get("rep") or "none").lower()
            sel = f"{nm} and sidechain" if h.get("side_chains_only") else nm
            L += ["", f"select {nm}, snapshot and ({spec})",
                  f"color 0x{colour.lstrip('#')}, {nm}"]
            try:
                opacity = float(h.get("opacity", 1))
            except (TypeError, ValueError):
                opacity = 1.0
            if rep == "surface" and opacity < 1:
                # PyMOL spells surface opacity as its inverse, per object.
                L.append(f"set transparency, {round(1.0 - opacity, 2)}, {nm}")
            for cmd in PM_LAYER_REP.get(rep, []):
                L.append(cmd.format(spec=sel))
        L.append("deselect")

    hides = []
    if not view.filters["solvent"]:
        hides.append("hide everything, snapshot and solvent")
    if not view.filters["ions"]:
        hides.append("hide everything, snapshot and inorganic")
    if not view.filters["hetero"]:
        hides.append("hide everything, snapshot and hetatm and not solvent")
    if not view.filters["hydrogens"]:
        hides.append("hide everything, snapshot and hydro")
    if hides:
        L += ["", "# ── What the app had hidden ────────────────────────────────────────"]
        L += hides

    if view.selection:
        spec = pymol_spec(view.selection)
        if spec:
            L += [
                "",
                "# ── The residues picked in the app ────────────────────────────────",
                f"select gromax, snapshot and ({spec})",
                f"color 0x{view.selection_color.lstrip('#')}, gromax",
                "show sticks, gromax",
                # PyMOL leaves the selection's pink squares on top of the
                # colour otherwise, which hides the very thing it marks.
                "deselect",
            ]

    L += [
        "",
        "# ── Figure defaults — change these first ──────────────────────────",
        "bg_color white",
        "set ray_opaque_background, 0",
        "set ray_shadows, 0",
        "orient snapshot",
        "",
        "# To save the image:",
        "#     png ~/Desktop/figure.png, width=2000, dpi=300, ray=1",
    ]
    return "\n".join(L) + "\n"
