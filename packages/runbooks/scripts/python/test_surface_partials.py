"""The three published surfaces build from one set of shared partials (DATA-2580).

Each build is a bare-interpreter script, so these run them as subprocesses the way the
republish routines do, and then check the one thing sharing is for: the card that opens
on every page is the same card.
"""
import re
import subprocess
import sys
from pathlib import Path

import pytest

PACKAGES = Path(__file__).resolve().parents[3]
SURFACES = PACKAGES / "runbooks/surfaces"

BUILDS = {
    "console": (
        SURFACES / "governance-console/build.py",
        SURFACES / "governance-console/governance-console.html",
    ),
    "map": (
        SURFACES / "product-map/build.py",
        SURFACES / "product-map/product-map.html",
    ),
    "explorer": (
        SURFACES / "event-explorer/build.py",
        SURFACES / "event-explorer/analytics-event-explorer.html",
    ),
}

# What the shared card promises on every page: both names, always, and the verdict.
CARD_SENTENCES = (
    "Display name · a label, changeable",
    "Event type · the identifier, fixed",
    "times in the last 30 days, most recently",
    "Feeds OKR metrics",
)


@pytest.fixture(scope="module")
def built():
    pages = {}
    for name, (script, out) in BUILDS.items():
        run = subprocess.run(
            [sys.executable, str(script)], capture_output=True, text=True, cwd=script.parent
        )
        assert run.returncode == 0, f"{name} build failed:\n{run.stdout}\n{run.stderr}"
        pages[name] = out.read_text()
    return pages


@pytest.mark.parametrize("name", list(BUILDS))
def test_every_placeholder_is_filled(built, name):
    assert not re.findall(r"__[A-Z][A-Z_]+__", built[name])


@pytest.mark.parametrize("name", list(BUILDS))
def test_the_shared_card_is_on_the_page(built, name):
    for sentence in CARD_SENTENCES:
        assert sentence in built[name], f"{name} is missing: {sentence}"


def test_the_shared_card_is_one_file():
    card = (SURFACES / "shared/card.js").read_text()
    for sentence in CARD_SENTENCES:
        assert sentence in card


def test_pages_link_to_each_other(built):
    sys.path.insert(0, str(SURFACES / "shared"))
    from partials import LINKS

    explorer, map_, console = LINKS["__EXPLORER_URL__"], LINKS["__MAP_URL__"], LINKS["__CONSOLE_URL__"]
    assert map_ in built["explorer"] and console in built["explorer"]
    assert explorer in built["map"] and console in built["map"]
    assert explorer in built["console"] and map_ in built["console"]


def test_slack_posts_link_the_published_pages(monkeypatch):
    sys.path.insert(0, str(SURFACES / "shared"))
    from partials import LINKS
    import event_state_slack
    import instrumentation_gaps

    monkeypatch.delenv("GP_GAPS_BROWSE_URL", raising=False)
    assert event_state_slack.EXPLORER_URL == LINKS["__EXPLORER_URL__"]
    assert instrumentation_gaps.gaps_browse_url() == LINKS["__CONSOLE_URL__"]


def test_inline_refuses_an_unfilled_placeholder():
    sys.path.insert(0, str(SURFACES / "shared"))
    from partials import inline

    with pytest.raises(SystemExit, match="__NOT_A_PARTIAL__"):
        inline("<style>/* __THEME_CSS__ */</style> __NOT_A_PARTIAL__ __DATA__")


def test_the_map_is_the_explorer_page_with_its_tree(built):
    # One template for both: the map carries the explorer's search and filters, and
    # only the map carries the tree.
    for page in ("explorer", "map"):
        assert 'id="q"' in built[page] and "function narrow(list)" in built[page]
    assert "var ProductMap" in built["map"] and "<title>Product map</title>" in built["map"]
    assert "var ProductMap" not in built["explorer"]
    assert "<title>Analytics Events Explorer</title>" in built["explorer"]


def test_inline_refuses_an_unknown_page_part():
    sys.path.insert(0, str(SURFACES / "shared"))
    from partials import inline

    with pytest.raises(SystemExit, match="__NOT_A_PART__"):
        inline("<title>__PAGE_TITLE__</title>", {"__NOT_A_PART__": "x"})


# Named on the map, and newer than the committed explorer snapshot (2026-10-19). The next
# scheduled snapshot carries them; delete an entry once it does. Never add one to make
# this pass: a name missing from the snapshot is a step the map says is instrumented
# while the page has nothing to show for it.
MAP_EVENTS_NEWER_THAN_SNAPSHOT: set[str] = set()


def _map_event_names() -> set[str]:
    js = (SURFACES / "product-map/map.js").read_text()
    string = r"'((?:[^'\\]|\\.)*)'|\"((?:[^\"\\]|\\.)*)\""

    def strings(block: str) -> list[str]:
        return [(a or b).replace("\\'", "'") for a, b in re.findall(string, block)]

    names: set[str] = set()
    for block in re.findall(r"\bevs:\s*\[(.*?)\]", js, re.S):
        names.update(strings(block))
    for block in re.findall(r"\bshared:\s*\[((?:\s*\[[^\]]*\]\s*,?)*)\s*\]", js, re.S):
        names.update(strings(pair)[0] for pair in re.findall(r"\[([^\]]*)\]", block))
    return names


def test_every_event_the_map_draws_is_in_the_snapshot():
    import json

    snapshot = json.loads(
        (SURFACES / "event-explorer/data/event-explorer.json").read_text()
    )
    known = {e["event_type"] for e in snapshot["events"]}
    names = _map_event_names()
    assert len(names) > 50, "the map.js parser found almost nothing; it has drifted from map.js"
    assert names - known <= MAP_EVENTS_NEWER_THAN_SNAPSHOT


# DATA-2835: the map takes its areas from the app's productMap.ts, so a released area
# appears without a map.js edit. The read is a regex, which fails quietly if the file
# changes shape, so these pin it to the file it reads.
def _map_build():
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "product_map_build", SURFACES / "product-map/build.py"
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_the_map_reads_every_area_in_productMap():
    build = _map_build()
    ts = build.PRODUCT_MAP_TS.read_text()
    areas = build.product_areas(ts)
    # Counted a second way, by the indented keys rather than the object split, so an
    # area the split drops cannot pass unnoticed.
    declared = len(re.findall(r"^    name: ", ts, re.M)) - len(
        re.findall(r"^    aliasOf: ", ts, re.M)
    )
    assert len(areas) == declared
    assert all(a["name"] and a["path"] and a["modes"] for a in areas)
    serve = {a["name"] for a in areas if "serve" in a["modes"]}
    assert {"Community Issues", "Briefing Assistant", "Chief of Staff"} <= serve


def test_a_productMap_the_map_cannot_read_fails_the_build():
    build = _map_build()
    with pytest.raises(ValueError):
        build.product_areas("const WIN_AREAS: ProductArea[] = [\n]\n")


def test_the_map_page_carries_the_app_areas(built):
    assert '"product_areas"' in built["map"]
    assert "Briefing Assistant" in built["map"]


# DATA-2586: the drift guard. A drawn flow whose code gains or loses a step is marked
# "changed since drawn" on the page. Drift never fails these tests (the person changing
# a flow is not the one keeping its drawing); a drawing with no sources entry does.
def _drift():
    sys.path.insert(0, str(SURFACES / "product-map"))
    import drift

    return drift


def _fake_repo(tmp_path: Path, code: str) -> Path:
    (tmp_path / "packages/gp-webapp").mkdir(parents=True)
    (tmp_path / "packages/gp-webapp/Flow.tsx").write_text(code)
    return tmp_path


def test_the_guard_catches_a_step_added_in_code_and_one_removed(tmp_path):
    drift = _drift()
    root = _fake_repo(tmp_path, "type StepId = 'purpose' | 'who' | 'review'\n")
    spec = {
        "files": ["packages/gp-webapp/Flow.tsx"],
        "lists": [{"file": "packages/gp-webapp/Flow.tsx", "from": "type StepId =", "to": "\n"}],
    }
    r = drift.check(root, "Flow", spec, ["purpose", "who", "schedule"])
    assert r["changed"] and r["added"] == ["review"] and r["removed"] == ["schedule"]
    assert not drift.check(root, "Flow", spec, ["purpose", "who", "review"])["changed"]
    # An exclusion with a reason is not drift, and an alias draws two code steps as one.
    assert not drift.check(
        root, "Flow", {**spec, "not_drawn": {"review": "why"}}, ["purpose", "who"]
    )["changed"]
    assert not drift.check(
        root, "Flow", {**spec, "aliases": {"who + review": ["who", "review"]}},
        ["purpose", "who + review"],
    )["changed"]


def test_the_weaker_check_matches_whole_tokens_only(tmp_path):
    drift = _drift()
    root = _fake_repo(tmp_path, "router.push(`/${id}/expand-payment-success`)\n")
    spec = {"files": ["packages/gp-webapp/Flow.tsx"]}
    r = drift.check(root, "Flow", spec, ["expand-payment", "expand-payment-success"])
    assert r["level"] == "ids" and r["removed"] == ["expand-payment"]


def test_a_gone_file_or_marker_marks_the_flow_and_never_raises(tmp_path):
    drift = _drift()
    root = _fake_repo(tmp_path, "nothing here\n")
    spec = {
        "files": ["packages/gp-webapp/Flow.tsx", "packages/gp-webapp/Gone.tsx"],
        "lists": [{"file": "packages/gp-webapp/Flow.tsx", "from": "type StepId =", "to": "\n"}],
    }
    r = drift.check(root, "Flow", spec, ["purpose"])
    assert r["changed"] and r["missing_files"] == ["packages/gp-webapp/Gone.tsx"]
    assert r["unreadable"] and not r["added"] and not r["removed"]


def test_every_drawn_surface_has_a_sources_entry():
    import json

    drift = _drift()
    js = (SURFACES / "product-map/map.js").read_text()
    sources = json.loads((SURFACES / "product-map/sources.json").read_text())
    drawn = drift.drawn_steps(js)
    # Counted a second way: the surface constants the TREE places under its areas.
    placed = set()
    for block in re.findall(r"surfaces: \[([^\]]*)\]", js):
        placed.update(re.findall(r"\b[A-Z][A-Z_]+\b", block))
    assert len(drawn) == len(placed)
    results = drift.check_all(PACKAGES.parent, sources, js)
    assert set(results) == set(drawn) == set(sources)
    assert results["Serve onboarding"]["level"] == "list"
    # Without its entry a drawing still builds, as unchecked, so the republish routine
    # keeps publishing; the set comparison above is what fails.
    partial = drift.check_all(
        PACKAGES.parent, {k: v for k, v in sources.items() if k != "Social wizard"}, js
    )
    assert partial["Social wizard"]["level"] == "none" and not partial["Social wizard"]["changed"]


def test_the_map_page_carries_the_drift_result(built):
    assert '"map_drift"' in built["map"] and "Changed since drawn" in built["map"]
