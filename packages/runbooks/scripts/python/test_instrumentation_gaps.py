import json
from datetime import date
from pathlib import Path

import pytest

import instrumentation_gaps as ig


@pytest.fixture(autouse=True)
def _isolate_run_state(tmp_path_factory, monkeypatch):
    """main() defaults --run-state and --prior-rulings into the committed instrumentation_data/
    dir, so without this every sweep-running test would write the repo's real files."""
    monkeypatch.setattr(
        ig, "DEFAULT_RUN_STATE", tmp_path_factory.mktemp("run_state") / "run_state.json"
    )
    monkeypatch.setattr(
        ig, "DEFAULT_PRIOR_RULINGS",
        tmp_path_factory.mktemp("prior_rulings") / "prior_rulings.json",
    )


def test_is_excluded_matches_package_and_file_globs():
    globs = [
        "packages/gp-admin/**",
        "packages/prototypes/**",
        "**/*.test.tsx",
        "**/*.stories.tsx",
        "packages/gp-webapp/app/api/health/**",
    ]
    assert ig.is_excluded("packages/gp-admin/app/page.tsx", globs) is True
    assert ig.is_excluded("packages/gp-webapp/components/Foo.test.tsx", globs) is True
    assert ig.is_excluded("packages/gp-webapp/app/api/health/route.ts", globs) is True
    assert ig.is_excluded("packages/gp-webapp/app/dashboard/page.tsx", globs) is False


def test_load_gap_config_missing_file_returns_empty(tmp_path):
    cfg = ig.load_gap_config(tmp_path / "nope.yaml")
    assert cfg["exclude_globs"] == []
    # Missing file predates scan_roots entirely -> falls back to the default roots.
    assert {r["path"] for r in cfg["scan_roots"]} == {
        "packages/gp-webapp", "packages/gp-api/src"
    }


def test_route_pattern_from_page_path():
    f = ig.route_pattern_from_page_path
    assert f("packages/gp-webapp/app/dashboard/page.tsx") == "/dashboard"
    assert f("packages/gp-webapp/app/page.tsx") == "/"
    assert (
        f("packages/gp-webapp/app/dashboard/campaign/[slug]/edit/page.tsx")
        == "/dashboard/campaign/[slug]/edit"
    )
    # route groups (parenthesized dirs) are not URL segments
    assert f("packages/gp-webapp/app/(marketing)/about/page.tsx") == "/about"


def test_enumerate_route_surfaces_skips_excluded():
    pages = [
        "packages/gp-webapp/app/dashboard/page.tsx",
        "packages/gp-webapp/app/api/health/route.ts",  # not a page, and excluded
        "packages/gp-webapp/app/logout/page.tsx",       # excluded
    ]
    globs = ["packages/gp-webapp/app/api/**", "packages/gp-webapp/app/logout/**"]
    out = ig.enumerate_route_surfaces(pages, globs)
    assert [s["id"] for s in out] == ["/dashboard"]
    assert out[0]["surface_type"] == "route"
    assert out[0]["location"] == "packages/gp-webapp/app/dashboard/page.tsx"


def test_detect_webapp_wizard_and_form_and_cta():
    text = (
        "const [currentStep, setCurrentStep] = useState(0)\n"
        "export function Wizard() {\n"
        "  return <form onSubmit={handleSubmit}>\n"
        "    <Button onClick={handlePublish}>Publish</Button>\n"
        "  </form>\n"
        "}\n"
    )
    out = ig.detect_surfaces_in_file("packages/gp-webapp/components/Wizard.tsx", text, "webapp")
    kinds = {s["surface_type"] for s in out}
    assert "wizard_stage" in kinds
    assert "form_submit" in kinds
    assert "cta" in kinds
    assert all(s["id"].startswith("packages/gp-webapp/components/Wizard.tsx#") for s in out)


def test_detect_api_job_webhook_status():
    text = (
        "@Processor('briefing')\n"
        "export class BriefingWorker {\n"
        "  @Post('webhook')\n"
        "  handleWebhook() {}\n"
        "  async complete() { this.status = 'COMPLETED' }\n"
        "}\n"
    )
    out = ig.detect_surfaces_in_file("packages/gp-api/src/briefing/briefing.worker.ts", text, "api")
    kinds = {s["surface_type"] for s in out}
    assert "api_job" in kinds
    assert "api_webhook" in kinds
    assert "api_status" in kinds


def test_detect_returns_nothing_for_plain_file():
    assert ig.detect_surfaces_in_file("packages/gp-webapp/helpers/x.ts", "export const x = 1\n", "webapp") == []


def test_extract_context_windows_around_match():
    text = "\n".join(f"line{i}" for i in range(100))
    pat = __import__("re").compile(r"line50")
    out = ig.extract_context(text, pat, max_lines=10)
    assert "line50" in out
    assert out.count("\n") <= 10
    assert "line0" not in out  # windowed, not from the top


def test_extract_context_no_pattern_takes_head():
    text = "\n".join(f"line{i}" for i in range(100))
    out = ig.extract_context(text, None, max_lines=5)
    assert out.startswith("line0")
    assert "line50" not in out


def test_extract_context_short_file_returns_all():
    assert ig.extract_context("a\nb\nc", None, max_lines=40) == "a\nb\nc"


def test_has_tracking_call():
    assert ig.has_tracking_call("trackEvent(EVENTS.Foo.Bar, {})") is True
    assert ig.has_tracking_call("this.analytics.track(userId, EVENTS.X.Y)") is True
    assert ig.has_tracking_call("const x = 1") is False


def test_find_gaps_filters_files_with_tracking():
    surfaces = [
        {"id": "/dashboard", "surface_type": "route", "location": "a/page.tsx"},
        {"id": "/settings", "surface_type": "route", "location": "b/page.tsx"},
    ]
    gaps = ig.find_gaps(surfaces, files_with_tracking={"a/page.tsx"})
    assert [g["id"] for g in gaps] == ["/settings"]


def test_rank_gap_orders_wizard_before_route_before_cta():
    assert ig.rank_gap({"surface_type": "wizard_stage"}) < ig.rank_gap({"surface_type": "route"})
    assert ig.rank_gap({"surface_type": "route"}) < ig.rank_gap({"surface_type": "cta"})
    assert ig.rank_gap({"surface_type": "mystery"}) == 5


def test_md_cell_escapes_pipes_and_newlines_and_blanks():
    assert ig._md_cell(None) == "-"
    assert ig._md_cell("   ") == "-"
    assert ig._md_cell("a | b") == r"a \| b"
    assert ig._md_cell("line1\nline2") == "line1 line2"


def test_merge_judged_state_adds_confirmed_and_preserves_dispositions():
    prior = {
        "/kept": {"id": "/kept", "surface_type": "route", "location": "k.tsx",
                  "disposition": "dismissed", "reason": "human said chrome", "rank": 3,
                  "rubric_rule": "old", "dashboard_question": "oldq", "judge_reason": "old",
                  "first_seen": "2026-07-01", "last_seen": "2026-07-14"},
    }
    verdicts = {
        "/new": {"id": "/new", "is_gap": True, "rubric_rule": "flow",
                 "dashboard_question": "drop-off?", "rank": 0, "reason": "stage"},
        "/kept": {"id": "/kept", "is_gap": True, "rubric_rule": "route-x",
                  "dashboard_question": "q2", "rank": 2, "reason": "judge thinks gap"},
        "/notgap": {"id": "/notgap", "is_gap": False, "rubric_rule": "chrome",
                    "dashboard_question": "", "rank": 5, "reason": "toggle"},
    }
    cands = {
        "/new": {"id": "/new", "surface_type": "wizard_stage", "location": "n.tsx"},
        "/kept": {"id": "/kept", "surface_type": "route", "location": "k.tsx"},
        "/notgap": {"id": "/notgap", "surface_type": "cta", "location": "c.tsx"},
    }
    out = ig.merge_judged_state(prior, verdicts, cands, date(2026, 7, 20))

    # new confirmed gap enters as new with judged fields
    assert out["/new"]["disposition"] == "new"
    assert out["/new"]["rubric_rule"] == "flow"
    assert out["/new"]["dashboard_question"] == "drop-off?"
    assert out["/new"]["judge_reason"] == "stage"
    assert out["/new"]["reason"] == ""          # human field stays empty
    assert out["/new"]["first_seen"] == "2026-07-20"

    # existing dismissed: disposition + human reason + first_seen preserved; judged fields refreshed
    assert out["/kept"]["disposition"] == "dismissed"
    assert out["/kept"]["reason"] == "human said chrome"
    assert out["/kept"]["first_seen"] == "2026-07-01"
    assert out["/kept"]["last_seen"] == "2026-07-20"
    assert out["/kept"]["rubric_rule"] == "route-x"
    assert out["/kept"]["judge_reason"] == "judge thinks gap"

    # is_gap=False never enters state
    assert "/notgap" not in out


def test_merge_judged_state_leaves_unseen_prior_untouched():
    prior = {"/old": {"id": "/old", "disposition": "open", "reason": "", "rank": 3,
                      "last_seen": "2026-07-14"}}
    out = ig.merge_judged_state(prior, {}, {}, date(2026, 7, 20))
    assert out["/old"]["last_seen"] == "2026-07-14"
    assert out["/old"]["disposition"] == "open"


def test_is_visible_only_new():
    assert ig.is_visible({"disposition": "new"}) is True
    assert ig.is_visible({"disposition": "open"}) is False
    assert ig.is_visible({"disposition": "dismissed"}) is False


def test_coverage_stats_counts_by_disposition():
    state = {
        "a": {"disposition": "new"}, "b": {"disposition": "new"},
        "c": {"disposition": "open"}, "d": {"disposition": "dismissed"},
    }
    assert ig.coverage_stats(state) == {
        "tracked_gaps": 4, "new": 2, "open": 1, "accepted": 0, "dismissed": 1,
        "resolved": 0, "retired": 0,
    }


def _entry(gid, disposition="accepted", **kw):
    return {"id": gid, "surface_type": "form_submit", "location": "a/B.tsx",
            "disposition": disposition, "reason": "human reason", "rank": 2,
            "first_seen": "2026-08-01", "last_seen": "2026-08-06", **kw}


def test_instrumented_surface_closes_as_resolved_preserving_human_fields():
    state = {"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit", ticket_url="http://t/1")}
    surfaces = [{"id": "a/B.tsx#form_submit", "location": "a/B.tsx", "surface_type": "form_submit"}]
    out, closed = ig.close_resolved_entries(state, surfaces, gap_ids=set(), today=date(2026, 9, 25))
    e = out["a/B.tsx#form_submit"]
    assert closed == 1
    assert e["disposition"] == "resolved"
    assert e["resolved_cause"] == "instrumented"
    assert e["resolved_at"] == "2026-09-25"
    assert e["reason"] == "human reason"
    assert e["first_seen"] == "2026-08-01"
    assert e["ticket_url"] == "http://t/1"


def test_vanished_surface_closes_as_retired():
    state = {"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit")}
    out, closed = ig.close_resolved_entries(state, [], gap_ids=set(), today=date(2026, 9, 25))
    assert closed == 1
    assert out["a/B.tsx#form_submit"]["disposition"] == "retired"
    assert out["a/B.tsx#form_submit"]["resolved_cause"] == "surface_gone"


def test_a_resplit_surface_retires_with_its_own_cause():
    # The id changed but the file still offers surfaces of this type: the surface lives, so
    # this must not read as a disappearance. Task 7 relies on the cause to decide which
    # entries hand their ruling to successors.
    state = {"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit")}
    surfaces = [
        {"id": "a/B.tsx#form_submit#Alpha", "location": "a/B.tsx", "surface_type": "form_submit"},
        {"id": "a/B.tsx#form_submit#Beta", "location": "a/B.tsx", "surface_type": "form_submit"},
    ]
    out, closed = ig.close_resolved_entries(state, surfaces, set(), date(2026, 9, 25))
    assert closed == 1
    e = out["a/B.tsx#form_submit"]
    assert e["disposition"] == "retired"
    assert e["resolved_cause"] == "resplit"
    assert e["reason"] == "human reason"


def test_a_vanished_surface_is_distinguished_from_a_resplit_one():
    state = {"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit")}
    out, closed = ig.close_resolved_entries(state, [], set(), date(2026, 9, 25))
    assert out["a/B.tsx#form_submit"]["resolved_cause"] == "surface_gone"


def test_still_a_gap_is_left_alone():
    state = {"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit", disposition="new")}
    surfaces = [{"id": "a/B.tsx#form_submit", "location": "a/B.tsx", "surface_type": "form_submit"}]
    out, closed = ig.close_resolved_entries(
        state, surfaces, gap_ids={"a/B.tsx#form_submit"}, today=date(2026, 9, 25),
    )
    assert closed == 0
    assert out["a/B.tsx#form_submit"]["disposition"] == "new"


def test_already_closed_entries_are_not_reclosed():
    state = {"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit", disposition="resolved",
                                           resolved_at="2026-09-01")}
    out, closed = ig.close_resolved_entries(state, [], gap_ids=set(), today=date(2026, 9, 25))
    assert closed == 0
    assert out["a/B.tsx#form_submit"]["resolved_at"] == "2026-09-01"


def test_coverage_stats_counts_the_closed_buckets():
    state = {
        "a": _entry("a", disposition="new"),
        "b": _entry("b", disposition="resolved"),
        "c": _entry("c", disposition="retired"),
    }
    cov = ig.coverage_stats(state)
    assert cov["resolved"] == 1 and cov["retired"] == 1 and cov["new"] == 1


# --- prior rulings carried across an id-scheme migration (DATA-2539) ---------------------


def test_resplit_predecessors_ruling_attaches_to_each_live_sibling():
    # The predecessor id closes as resplit; every live surface sharing its (location,
    # surface_type) should see the predecessor's own ruling as context.
    state = {"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit", disposition="accepted",
                                           reason="known handler")}
    surfaces = [
        {"id": "a/B.tsx#form_submit#Alpha", "location": "a/B.tsx", "surface_type": "form_submit"},
        {"id": "a/B.tsx#form_submit#Beta", "location": "a/B.tsx", "surface_type": "form_submit"},
    ]
    rulings = ig.build_prior_rulings(state, surfaces, gap_ids=set(), today=date(2026, 9, 25))
    assert set(rulings) == {"a/B.tsx#form_submit#Alpha", "a/B.tsx#form_submit#Beta"}
    assert all(r["id"] == "a/B.tsx#form_submit" for r in rulings.values())
    assert all(r["disposition"] == "accepted" for r in rulings.values())
    assert all(r["reason"] == "known handler" for r in rulings.values())


def test_successor_enters_as_new_never_inheriting_the_predecessors_disposition():
    # The safety property this whole ticket exists to guarantee: a dismissed predecessor
    # auto-dismissing a genuinely untracked sibling handler would be exactly the silent miss
    # DATA-2539 removes. prior_ruling is context on the entry, never its disposition.
    prior = {"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit", disposition="dismissed",
                                           reason="not worth it")}
    ruling = {"id": "a/B.tsx#form_submit", "disposition": "dismissed",
              "reason": "not worth it", "ruled_on": "2026-08-06"}
    verdicts = {"a/B.tsx#form_submit#Alpha": {
        "id": "a/B.tsx#form_submit#Alpha", "is_gap": True, "rubric_rule": "flow",
        "dashboard_question": "q", "rank": 1, "reason": "judge says gap",
    }}
    cands = {"a/B.tsx#form_submit#Alpha": {
        "id": "a/B.tsx#form_submit#Alpha", "surface_type": "form_submit", "location": "a/B.tsx",
    }}
    out = ig.merge_judged_state(
        prior, verdicts, cands, date(2026, 9, 25),
        prior_rulings={"a/B.tsx#form_submit#Alpha": ruling},
    )
    entry = out["a/B.tsx#form_submit#Alpha"]
    assert entry["disposition"] == "new"  # NOT "dismissed" — the safety property
    assert entry["prior_ruling"] == ruling


def test_prior_ruling_attaches_on_creation_only_and_is_not_overwritten():
    ruling = {"id": "old", "disposition": "accepted", "reason": "r", "ruled_on": "2026-08-01"}
    verdicts = {"new_id": {"id": "new_id", "is_gap": True, "rubric_rule": "flow",
                           "dashboard_question": "q", "rank": 1, "reason": "gap"}}
    cands = {"new_id": {"id": "new_id", "surface_type": "form_submit", "location": "a.tsx"}}
    out1 = ig.merge_judged_state(
        {}, verdicts, cands, date(2026, 9, 25), prior_rulings={"new_id": ruling},
    )
    assert out1["new_id"]["prior_ruling"] == ruling

    # Second run: a different ruling is offered for the same id, but the entry already
    # exists — the field records what was true at creation and must not be refreshed.
    verdicts2 = {"new_id": {"id": "new_id", "is_gap": True, "rubric_rule": "flow",
                            "dashboard_question": "q", "rank": 1, "reason": "still a gap"}}
    other_ruling = {"id": "old", "disposition": "dismissed", "reason": "different",
                    "ruled_on": "2026-09-01"}
    out2 = ig.merge_judged_state(
        out1, verdicts2, cands, date(2026, 9, 26), prior_rulings={"new_id": other_ruling},
    )
    assert out2["new_id"]["prior_ruling"] == ruling  # unchanged


def test_run_sweep_survives_a_corrupt_prior_rulings_file(tmp_path):
    # Same never-raise contract as the run-state file: a bad side file must not break the
    # unattended cron, and must degrade to {} rather than raising.
    state_path = tmp_path / "state.json"
    state_path.write_text("{}")
    prior_rulings = tmp_path / "prior_rulings.json"
    prior_rulings.write_text("{ not json")
    app = tmp_path / "packages/gp-webapp/app/x"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")

    *_rest, rulings = ig.run_sweep(
        tmp_path, tmp_path / "none.yaml", state_path, date(2026, 9, 25),
        api_key=None, enable_judge=False, prior_rulings_path=prior_rulings,
    )
    assert rulings == {}


def test_a_collapsed_scan_closes_nothing(tmp_path, capsys):
    # Review Focus 3: a broken glob must not retire the backlog.
    state_path = tmp_path / "state.json"
    state_path.write_text(json.dumps({"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit")}))
    run_state = tmp_path / "run.json"
    run_state.write_text(json.dumps({"surface_count": 400}))
    app = tmp_path / "packages/gp-webapp/app/x"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")

    new_state, *_ = ig.run_sweep(
        tmp_path, tmp_path / "none.yaml", state_path, date(2026, 9, 25),
        api_key=None, enable_judge=False, run_state_path=run_state,
    )
    assert new_state["a/B.tsx#form_submit"]["disposition"] == "accepted"
    assert "closing skipped" in capsys.readouterr().err


def test_main_on_a_collapsed_scan_keeps_the_old_surface_count(tmp_path, capsys):
    # The highest-risk invariant in this ticket. If a collapsed run writes its own tiny count
    # back as the baseline, the guard is disarmed for every future run and nothing reports it.
    state_path = tmp_path / "state.json"
    state_path.write_text(json.dumps({"a/B.tsx#form_submit": _entry("a/B.tsx#form_submit")}))
    run_state = tmp_path / "run.json"
    run_state.write_text(json.dumps({"surface_count": 400}))
    app = tmp_path / "packages/gp-webapp/app/x"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")

    rc = ig.main([
        "--repo", str(tmp_path), "--state", str(state_path), "--run-state", str(run_state),
        "--config", str(tmp_path / "none.yaml"), "--no-judge", "--no-log",
        "--today", "2026-09-25",
    ])
    assert rc == 0
    assert "closing skipped" in capsys.readouterr().err
    assert json.loads(state_path.read_text())["a/B.tsx#form_submit"]["disposition"] == "accepted"
    # the point of the test: the baseline was NOT overwritten with the collapsed count
    assert json.loads(run_state.read_text())["surface_count"] == 400


def test_render_gap_section_shows_judged_columns():
    state = {
        "/wiz": {"id": "/wiz", "surface_type": "wizard_stage", "location": "a.tsx",
                 "disposition": "new", "rank": 0, "rubric_rule": "flow stage",
                 "dashboard_question": "where do users drop off?"},
        "/plain": {"id": "/plain", "surface_type": "route", "location": "b.tsx",
                   "disposition": "new", "rank": 3},  # no judged fields -> dashes
    }
    out = ig.render_gap_section(state, "2026-07-20")
    assert "rubric rule" in out and "dashboard question" in out
    assert "flow stage" in out and "where do users drop off?" in out
    assert out.index("/wiz") < out.index("/plain")
    # the un-judged row renders dashes for the judged cells
    plain_row = [ln for ln in out.splitlines() if "/plain" in ln][0]
    assert "| - |" in plain_row


def test_render_gap_section_reports_judgment_unavailable():
    state = {}
    out = ig.render_gap_section(
        state, "2026-07-20", judgment_status="skipped: ANTHROPIC_API_KEY unset",
        pending_count=42,
    )
    assert "Judgment unavailable" in out
    assert "42 candidate" in out
    assert "ANTHROPIC_API_KEY unset" in out


def test_render_gap_section_ok_status_has_no_unavailable_line():
    state = {"/x": {"id": "/x", "surface_type": "route", "location": "x.tsx",
                    "disposition": "new", "rank": 3}}
    out = ig.render_gap_section(state, "2026-07-20", judgment_status="ok")
    assert "Judgment unavailable" not in out


def test_coverage_line_reports_enumeration_and_suppression():
    section = ig.render_gap_section(
        {"a": _entry("a", disposition="new")}, "2026-09-25",
        surfaces_enumerated=402, suppressed_by_tracking=110,
    )
    assert "402 surfaces enumerated" in section
    assert "110 already tracked" in section


def test_coverage_line_numbers_reconcile():
    state = {
        "a": _entry("a", disposition="new"),
        "b": _entry("b", disposition="resolved"),
        "c": _entry("c", disposition="retired"),
    }
    section = ig.render_gap_section(
        state, "2026-09-25", surfaces_enumerated=448, suppressed_by_tracking=107,
    )
    # every bucket coverage_stats counts is visible, so the total reconciles
    assert "3 tracked" in section
    assert "1 resolved" in section and "1 retired" in section
    # and the scan line's own arithmetic holds
    assert "448 surfaces enumerated" in section
    assert "107 already tracked" in section
    assert "341 candidates" in section


def test_load_state_missing_file_returns_empty(tmp_path):
    assert ig.load_state(tmp_path / "nope.json") == {}
    assert ig.load_state(None) == {}


def test_load_state_corrupt_json_raises(tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text("{ not json")
    with pytest.raises(ig.CorruptStateError):
        ig.load_state(bad)


def test_load_state_non_dict_json_raises(tmp_path):
    bad = tmp_path / "list.json"
    bad.write_text("[1, 2, 3]")
    with pytest.raises(ig.CorruptStateError):
        ig.load_state(bad)


def test_scan_repo_finds_route_gap_and_ignores_tracked(tmp_path):
    # minimal fake repo tree
    app = tmp_path / "packages/gp-webapp/app"
    (app / "dashboard").mkdir(parents=True)
    (app / "settings").mkdir(parents=True)
    (app / "dashboard" / "page.tsx").write_text("export default function P(){return null}")
    (app / "settings" / "page.tsx").write_text(
        "import {trackEvent} from 'helpers/analyticsHelper'\nexport default function S(){ trackEvent('x'); return null }"
    )
    surfaces, tracked = ig.scan_repo(tmp_path, exclude_globs=[])
    ids = {s["id"] for s in surfaces}
    assert "/dashboard" in ids and "/settings" in ids
    assert "packages/gp-webapp/app/settings/page.tsx" in tracked

    gaps = ig.find_gaps(surfaces, tracked)
    gap_ids = {g["id"] for g in gaps}
    assert "/dashboard" in gap_ids
    assert "/settings" not in gap_ids


def test_run_sweep_idempotent_same_day(tmp_path):
    app = tmp_path / "packages/gp-webapp/app/dashboard"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")
    state = tmp_path / "state.json"

    def fake_factory(_key):
        return _FakeClient(payload={
            "results": [{"id": "/dashboard", "is_gap": True, "rubric_rule": "route",
                         "dashboard_question": "q", "rank": 3, "reason": "r"}]
        })

    kwargs = dict(api_key="sk-ant-x", model="m", client_factory=fake_factory)
    s1, *_ = ig.run_sweep(tmp_path, tmp_path / "n.yaml", state, date(2026, 7, 20), **kwargs)
    ig._atomic_write(state, json.dumps(s1, indent=2, sort_keys=True) + "\n")
    s2, *_ = ig.run_sweep(tmp_path, tmp_path / "n.yaml", state, date(2026, 7, 20), **kwargs)
    assert len(s2) == 1
    assert s2["/dashboard"]["first_seen"] == "2026-07-20"


def test_main_skips_and_leaves_state_untouched_when_corrupt(tmp_path, capsys):
    app = tmp_path / "packages/gp-webapp/app/dashboard"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")
    state = tmp_path / "state.json"
    log = tmp_path / "log.md"

    # first run: a known-good state file with a human `dismissed` disposition
    good_state = {
        "/settings": {
            "id": "/settings", "surface_type": "route", "location": "b/page.tsx",
            "disposition": "dismissed", "reason": "chrome", "rank": 3,
            "first_seen": "2026-06-01", "last_seen": "2026-06-01",
        }
    }
    state.write_text(json.dumps(good_state, indent=2, sort_keys=True) + "\n")
    before = state.read_text()

    # second run: the state file is corrupt on disk (e.g. a stray hand-edit)
    state.write_text("{ this is not valid json")
    corrupt = state.read_text()

    rc = ig.main([
        "--repo", str(tmp_path), "--config", str(tmp_path / "none.yaml"),
        "--state", str(state), "--log", str(log), "--today", "2026-07-17",
    ])

    assert rc == 0
    # the file must be left byte-for-byte as the corrupt content was — never overwritten
    assert state.read_text() == corrupt
    assert state.read_text() != before
    assert not log.exists()
    err = capsys.readouterr().err
    assert "unreadable" in err or "corrupt" in err.lower()


def test_main_warns_when_neither_scan_root_exists(tmp_path, capsys):
    state = tmp_path / "state.json"
    log = tmp_path / "log.md"
    rc = ig.main([
        "--repo", str(tmp_path), "--config", str(tmp_path / "none.yaml"),
        "--state", str(state), "--log", str(log), "--today", "2026-07-17",
    ])
    assert rc == 0
    err = capsys.readouterr().err
    assert "no configured scan root found" in err


def test_main_survives_a_malformed_config_file(tmp_path, capsys):
    """The scan-roots pre-check in main() must degrade like every other failure path here —
    one stderr line and rc 0 — never a raw traceback from yaml.safe_load. The real sweep
    below has its own try/except and reports the substantive error; this guard only exists
    to warn about missing roots and must not itself be able to crash the cron."""
    bad_config = tmp_path / "bad.yaml"
    bad_config.write_text('exclude_globs: [\n  - "unclosed\n')
    state = tmp_path / "state.json"

    rc = ig.main([
        "--config", str(bad_config), "--no-judge", "--no-log",
        "--state", str(state), "--today", "2026-07-17",
    ])

    assert rc == 0
    err = capsys.readouterr().err
    assert "gap-sweep:" in err


def test_judge_verdict_schema_roundtrips():
    v = ig.JudgeVerdict(
        id="/dashboard/wizard#wizard_stage",
        is_gap=True,
        rubric_rule="multi-step flow stage",
        dashboard_question="Where do users drop off in the wizard?",
        rank=0,
        reason="URL-stable stage RouteTracker cannot see.",
    )
    assert v.is_gap is True
    assert v.rank == 0
    schema = ig.JudgeBatch.model_json_schema()
    assert "results" in schema["properties"]


def test_load_rubric_reads_file(tmp_path):
    p = tmp_path / "SKILL.md"
    p.write_text("# Instrument an analytics event\n\n## Procedure\n...")
    assert "Instrument an analytics event" in ig.load_rubric(p)


def test_load_rubric_missing_raises(tmp_path):
    import pytest
    with pytest.raises(FileNotFoundError):
        ig.load_rubric(tmp_path / "nope.md")


def test_select_candidates_drops_triaged_and_caps():
    gaps = [
        {"id": "/a", "surface_type": "wizard_stage", "location": "a.tsx"},   # rank 0
        {"id": "/b", "surface_type": "cta", "location": "b.tsx"},            # rank 4
        {"id": "/c", "surface_type": "route", "location": "c.tsx"},          # rank 3, dismissed
        {"id": "/d", "surface_type": "form_submit", "location": "d.tsx"},    # rank 2
    ]
    prior = {
        "/c": {"disposition": "dismissed"},
        "/b": {"disposition": "new"},  # still untriaged -> eligible
    }
    out = ig.select_candidates(gaps, prior, limit=2)
    # /c dropped (dismissed); remaining sorted by rank: /a(0), /d(2), /b(4); cap 2
    assert [g["id"] for g in out] == ["/a", "/d"]


def test_select_candidates_keeps_new_disposition():
    gaps = [{"id": "/x", "surface_type": "route", "location": "x.tsx"}]
    out = ig.select_candidates(gaps, {"/x": {"disposition": "new"}}, limit=10)
    assert [g["id"] for g in out] == ["/x"]


class _FakeBlock:
    def __init__(self, input_):
        self.type = "tool_use"
        self.input = input_


class _FakeResp:
    def __init__(self, content, stop_reason="tool_use"):
        self.content = content
        self.stop_reason = stop_reason


def test_build_judge_messages_carries_candidates():
    cands = [{"id": "/a", "surface_type": "route", "location": "a.tsx", "snippet": "x"}]
    msgs = ig.build_judge_messages(cands)
    assert msgs[0]["role"] == "user"
    assert "/a" in msgs[0]["content"]


def test_hook_fires_events_follows_only_hook_imports():
    text = (
        "import { useThing } from './useThing'\n"
        "import { Child } from './Child'\n"
        "const C = () => <form onSubmit={x} />\n"
    )
    known = {"a/useThing.ts", "a/Child.tsx"}
    # the hook fires events -> true
    assert ig.hook_fires_events("a/C.tsx", text, {"a/useThing.ts"}, lambda r: r in known)
    # only an ordinary child component fires -> false, because a parent importing a tracked
    # child says nothing about the parent's own surface
    assert not ig.hook_fires_events("a/C.tsx", text, {"a/Child.tsx"}, lambda r: r in known)


def test_hook_hint_rides_in_the_judge_payload():
    msgs = ig.build_judge_messages([{
        "id": "a/B.tsx#form_submit", "surface_type": "form_submit",
        "location": "a/B.tsx", "snippet": "x", "tracked_in_hook": True,
    }])
    assert '"tracked_in_hook": true' in msgs[0]["content"]


def test_hook_hint_never_removes_a_candidate(tmp_path):
    app = tmp_path / "packages/gp-webapp/app/x"
    app.mkdir(parents=True)
    (app / "useForm.ts").write_text(
        "import { trackEvent } from 'h'\nexport const useForm = () => trackEvent('S', {})\n"
    )
    (app / "C.tsx").write_text(
        "import { useForm } from './useForm'\nconst C = () => <form onSubmit={s} />\n"
    )
    surfaces, tracked = ig.scan_repo(
        tmp_path, exclude_globs=[],
        scan_roots=[{"path": "packages/gp-webapp", "detectors": "webapp"}],
    )
    gaps = ig.find_gaps(surfaces, tracked)
    hinted = [g for g in gaps if g["location"].endswith("C.tsx")]
    assert hinted, "the hint must inform the judge, never drop the candidate"
    assert hinted[0]["tracked_in_hook"] is True


def test_judge_system_prompt_includes_rubric():
    sp = ig.judge_system_prompt("RUBRIC-BODY-MARKER")
    assert "RUBRIC-BODY-MARKER" in sp


def test_run_seed_threads_the_gotchas_book_into_the_prompt(tmp_path, monkeypatch):
    """The seed CALL SITE, not just judge_all's parameter. Testing the helper with an
    explicit ``gotchas=`` proves nothing about whether run_seed passes one — deleting the
    argument at the call site left every other test green, twice."""
    import governance_gotchas as gg

    book = tmp_path / "book.md"
    book.write_text("GOTCHAS-BODY-MARKER")
    monkeypatch.setattr(gg, "DEFAULT_GOTCHAS_PATH", book)
    rubric = tmp_path / "SKILL.md"
    rubric.write_text("RUBRIC-BODY")
    app = tmp_path / "packages/gp-webapp/app/dashboard"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")
    seen = {}

    class _Msgs:
        def create(self, *, system, **kw):
            seen["system"] = system
            raise RuntimeError("stop after prompt assembly")

    class _Client:
        messages = _Msgs()

    ig.run_seed(
        tmp_path, tmp_path / "none.yaml", tmp_path / "state.json", date(2026, 7, 20),
        api_key="sk-ant-x", model="m", rubric_path=rubric,
        client_factory=lambda _k: _Client(),
    )
    assert "system" in seen, "run_seed never reached the API call"
    assert "RUBRIC-BODY" in seen["system"]
    assert "GOTCHAS-BODY-MARKER" in seen["system"]


def test_every_judge_prompt_call_site_passes_gotchas():
    """Structural guard for the whole class of bug this PR kept reproducing.

    Four times running, the substance was right and one call site silently defaulted
    ``gotchas`` to "" — the read step only, then the weekly path only, then the weekly
    happy path, then the seed call site. Each fix was a new one-off test. This asserts the
    invariant instead: any call that builds a judge system prompt, or hands candidates to
    the batching helpers, must pass a gotchas argument. A new judgment path added later
    fails here rather than shipping blind.
    """
    import ast
    import inspect

    watched = {"judge_system_prompt", "triage_system_prompt", "judge_all",
               "judge_candidates", "_judge_items"}
    offenders = []
    for module in (ig, __import__("digest_triage")):
        tree = ast.parse(inspect.getsource(module))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "attr", getattr(node.func, "id", None))
            if name not in watched:
                continue
            passes_gotchas = (
                any(k.arg == "gotchas" for k in node.keywords)
                or len(node.args) >= 2 and name in {"judge_system_prompt",
                                                    "triage_system_prompt"}
            )
            if not passes_gotchas:
                offenders.append(f"{module.__name__}: {name}() at line {node.lineno}")
    assert not offenders, (
        "judge prompt built without the gotchas book:\n  " + "\n  ".join(offenders)
    )


def test_judge_candidates_passes_gotchas_into_the_prompt():
    seen = {}

    class _Msgs:
        def create(self, *, system, **kw):
            seen["system"] = system
            raise RuntimeError("stop after prompt assembly")

    class _Client:
        messages = _Msgs()

    try:
        ig.judge_candidates([{"id": "/a", "surface_type": "route", "location": "a.tsx"}],
                            "RUBRIC-BODY", client=_Client(), model="m",
                            gotchas="GOTCHAS-BODY-MARKER")
    except RuntimeError:
        pass
    assert "RUBRIC-BODY" in seen["system"]
    assert "GOTCHAS-BODY-MARKER" in seen["system"]


def test_judge_system_prompt_includes_gotchas_when_given(tmp_path):
    sp = ig.judge_system_prompt("RUBRIC-BODY", gotchas="GOTCHAS-BODY-MARKER")
    assert "RUBRIC-BODY" in sp
    assert "GOTCHAS-BODY-MARKER" in sp


def test_judge_system_prompt_omits_gotchas_header_when_book_is_missing():
    sp = ig.judge_system_prompt("RUBRIC-BODY", gotchas="")
    assert "RUBRIC-BODY" in sp
    assert "Known gotchas" not in sp


def test_run_judgment_sends_the_gotchas_book_to_the_judge(tmp_path, monkeypatch):
    """The weekly path's happy case. Without this, dropping ``load_gotchas()`` from
    ``run_judgment``'s system_factory leaves every test green — the degraded-path test
    below passes precisely when the book is absent."""
    import governance_gotchas as gg

    book = tmp_path / "book.md"
    book.write_text("GOTCHAS-BODY-MARKER")
    monkeypatch.setattr(gg, "DEFAULT_GOTCHAS_PATH", book)
    rubric = tmp_path / "SKILL.md"
    rubric.write_text("RUBRIC-BODY")
    seen = {}

    class _Msgs:
        def create(self, *, system, **kw):
            seen["system"] = system
            raise RuntimeError("stop after prompt assembly")

    class _Client:
        messages = _Msgs()

    verdicts, status = ig.run_judgment(
        [{"id": "/a", "surface_type": "route", "location": "a.tsx"}],
        api_key="k", model="m", rubric_path=rubric, client_factory=lambda _k: _Client(),
    )
    assert verdicts == {}
    assert status.startswith("failed:")
    assert "RUBRIC-BODY" in seen["system"]
    assert "GOTCHAS-BODY-MARKER" in seen["system"]


def test_run_judgment_still_judges_when_the_gotchas_book_is_unreadable(tmp_path, monkeypatch):
    """The book is documentation; a missing one must never cost us the judgment pass."""
    import governance_gotchas as gg

    monkeypatch.setattr(gg, "DEFAULT_GOTCHAS_PATH", tmp_path / "nope.md")
    rubric = tmp_path / "SKILL.md"
    rubric.write_text("# rubric\n")
    seen = {}

    class _Msgs:
        def create(self, *, system, **kw):
            seen["system"] = system
            raise RuntimeError("stop after prompt assembly")

    class _Client:
        messages = _Msgs()

    verdicts, status = ig.run_judgment(
        [{"id": "/a", "surface_type": "route", "location": "a.tsx"}],
        api_key="k", model="m", rubric_path=rubric, client_factory=lambda _k: _Client(),
    )
    assert verdicts == {}
    assert status.startswith("failed:")
    assert "# rubric" in seen["system"]
    assert "Known gotchas" not in seen["system"]


def test_parse_judge_response_validates_and_filters_unknown_ids():
    payload = {
        "results": [
            {"id": "/a", "is_gap": True, "rubric_rule": "flow", "dashboard_question": "q",
             "rank": 0, "reason": "r"},
            {"id": "/hallucinated", "is_gap": True, "rubric_rule": "x",
             "dashboard_question": "q", "rank": 1, "reason": "r"},
        ]
    }
    resp = _FakeResp([_FakeBlock(payload)])
    out = ig.parse_judge_response(resp, candidate_ids=["/a"])
    assert set(out) == {"/a"}
    assert out["/a"]["is_gap"] is True


def test_parse_judge_response_no_tool_use_raises():
    import pytest
    with pytest.raises(RuntimeError):
        ig.parse_judge_response(_FakeResp([]), candidate_ids=["/a"])


def test_parse_judge_response_raises_named_error_on_truncation():
    """A max_tokens stop truncates the tool_use block to `{}`. Left to pydantic that
    surfaces as "results Field required", which points at the schema instead of the
    budget — the exact misdirection that hid this for a month. The error must name
    truncation so the log line alone is diagnosable."""
    resp = _FakeResp([_FakeBlock({})], stop_reason="max_tokens")
    with pytest.raises(RuntimeError, match="truncated"):
        ig.parse_judge_response(resp, candidate_ids=["/a"])


def test_parse_judge_response_rejects_malformed_verdict_with_valid_id():
    """A verdict can carry a real, non-hallucinated id and still be garbage: missing
    is_gap/rubric_rule/dashboard_question/rank/reason. That must raise, not silently hand a
    half-empty dict to merge_judged_state as a confirmed gap."""
    payload = {"results": [{"id": "/a"}]}
    resp = _FakeResp([_FakeBlock(payload)])
    with pytest.raises(Exception):
        ig.parse_judge_response(resp, candidate_ids=["/a"])


def test_judge_candidates_rejects_malformed_verdict_with_valid_id():
    client = _FakeClient(payload={"results": [{"id": "/a"}]})
    cands = [{"id": "/a", "surface_type": "route", "location": "a.tsx", "snippet": ""}]
    with pytest.raises(Exception):
        ig.judge_candidates(cands, "RUBRIC", client=client, model="m")


def test_parse_judge_response_fails_whole_batch_on_malformed_hallucinated_verdict():
    """A malformed verdict can ride in on an id that was never sent — a plausible forced-
    tool-use failure mode. Validation must run before the allowed-id filter (matching the
    pre-extraction original's JudgeBatch.model_validate(block.input) ordering), so this
    fails the whole batch instead of silently dropping /c and returning only /a as if the
    batch were clean."""
    payload = {
        "results": [
            {"id": "/a", "is_gap": True, "rubric_rule": "flow", "dashboard_question": "q",
             "rank": 0, "reason": "r"},
            {"id": "/c"},
        ]
    }
    resp = _FakeResp([_FakeBlock(payload)])
    with pytest.raises(Exception):
        ig.parse_judge_response(resp, candidate_ids=["/a", "/b"])


def test_judge_max_tokens_scales_with_batch_size():
    """The budget is derived from the batch, never a constant: 25 verdicts measured at
    4.1k-4.8k output tokens, so the cap must clear the larger observation with headroom
    and still grow if the batch does."""
    assert ig.judge_max_tokens(1) < ig.judge_max_tokens(25)
    assert ig.judge_max_tokens(25) >= 10_000


def test_judge_max_tokens_is_bounded():
    """Headroom is not a blank cheque — a pathological batch stays under a hard ceiling
    so worst-case spend per call is provable."""
    assert ig.judge_max_tokens(10_000) <= 32_000


def test_judge_candidates_sends_the_derived_budget():
    client = _FakeClient(payload=_VERDICT_PAYLOAD)
    cands = [{"id": "/a", "surface_type": "wizard_stage", "location": "a.tsx", "snippet": "x"}]
    ig.judge_candidates(cands, "RUBRIC", client=client, model="m")
    assert client.messages.calls[0]["max_tokens"] == ig.judge_max_tokens(1)


class _FakeMessages:
    def __init__(self, payload=None, raise_exc=None):
        self._payload = payload
        self._raise = raise_exc
        self.calls = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        if self._raise is not None:
            raise self._raise
        return _FakeResp([_FakeBlock(self._payload)])


class _FakeClient:
    def __init__(self, payload=None, raise_exc=None):
        self.messages = _FakeMessages(payload, raise_exc)


_VERDICT_PAYLOAD = {
    "results": [
        {"id": "/a", "is_gap": True, "rubric_rule": "flow", "dashboard_question": "q",
         "rank": 0, "reason": "r"},
    ]
}


def test_judge_candidates_uses_forced_tool_and_parses():
    client = _FakeClient(payload=_VERDICT_PAYLOAD)
    cands = [{"id": "/a", "surface_type": "wizard_stage", "location": "a.tsx", "snippet": "x"}]
    out = ig.judge_candidates(cands, "RUBRIC", client=client, model="claude-sonnet-5")
    assert out["/a"]["is_gap"] is True
    sent = client.messages.calls[0]
    assert sent["model"] == "claude-sonnet-5"
    assert sent["tool_choice"] == {"type": "tool", "name": "report_gap_verdicts"}
    assert sent["system"].startswith("RUBRIC")


class _PerChunkClient:
    """Returns is_gap verdicts for exactly the ids present in the request, so a chunked
    call sees only its own chunk's verdicts (mirrors parse_judge_response's id filter)."""
    def __init__(self):
        self.messages = self
        self.calls = 0

    def create(self, **kwargs):
        self.calls += 1
        content = kwargs["messages"][0]["content"]
        ids = [c["id"] for c in json.loads(content.split("\n\n", 1)[1])]
        return _FakeResp([_FakeBlock({"results": [
            {"id": i, "is_gap": True, "rubric_rule": "r", "dashboard_question": "q",
             "rank": 1, "reason": "x"} for i in ids]})])


def test_judge_all_chunks_and_merges():
    cands = [{"id": f"/x{i}", "surface_type": "route", "location": f"{i}.tsx", "snippet": ""}
             for i in range(5)]
    client = _PerChunkClient()
    out = ig.judge_all(cands, "RUBRIC", client=client, model="m", chunk_size=2)
    assert set(out) == {f"/x{i}" for i in range(5)}
    assert client.calls == 3  # 2 + 2 + 1


class _SystemRecordingPerChunkClient(_PerChunkClient):
    """_PerChunkClient, but keeps every system prompt it was called with.

    Succeeding on each call is the point. A fake that raises on the first one stops
    judge_all after chunk 1, and then "every chunk carries the book" is asserted over a
    single element and holds vacuously — which is what the first version of the test
    below did.
    """

    def __init__(self):
        super().__init__()
        self.systems = []

    def create(self, **kwargs):
        self.systems.append(kwargs["system"])
        return super().create(**kwargs)


def test_judge_all_threads_gotchas_to_every_chunk():
    """The seed path judges the whole repo in chunks; a chunk without the book is a
    judgement made blind to the traps this book exists to surface."""
    candidates = [{"id": f"/c{i}", "surface_type": "route", "location": f"c{i}.tsx",
                   "snippet": ""} for i in range(5)]
    client = _SystemRecordingPerChunkClient()

    ig.judge_all(candidates, "RUBRIC-BODY", client=client, model="m",
                 chunk_size=2, gotchas="GOTCHAS-BODY-MARKER")

    # 5 candidates at chunk_size 2 is three calls. Asserting the count first is what
    # keeps the "every chunk" assertions below from passing vacuously.
    assert client.calls == 3
    assert len(client.systems) == 3
    assert all("GOTCHAS-BODY-MARKER" in s for s in client.systems)
    assert all("RUBRIC-BODY" in s for s in client.systems)


def test_select_candidates_limit_none_returns_all():
    gaps = [{"id": f"/x{i}", "surface_type": "route", "location": f"{i}.tsx"} for i in range(40)]
    assert len(ig.select_candidates(gaps, {}, limit=None)) == 40


def test_run_judgment_skips_without_key(tmp_path):
    cands = [{"id": "/a", "surface_type": "route", "location": "a.tsx", "snippet": ""}]
    out, status = ig.run_judgment(cands, api_key=None, model="m", rubric_path=tmp_path / "r.md")
    assert out == {}
    assert "ANTHROPIC_API_KEY" in status


def test_run_judgment_no_candidates_is_noop():
    out, status = ig.run_judgment([], api_key="sk-ant-x", model="m")
    assert out == {} and status == "no-candidates"


def test_run_judgment_skips_when_rubric_unreadable(tmp_path):
    # rubric_path points at a directory -> IsADirectoryError (an OSError, not FileNotFoundError);
    # run_judgment must still degrade to a skip and never raise.
    cands = [{"id": "/a", "surface_type": "route", "location": "a.tsx", "snippet": ""}]
    out, status = ig.run_judgment(cands, api_key="sk-ant-x", model="m", rubric_path=tmp_path)
    assert out == {}
    assert status == "skipped: rubric unavailable"


def test_run_judgment_swallows_sdk_error(tmp_path):
    rubric = tmp_path / "r.md"
    rubric.write_text("RUBRIC")
    cands = [{"id": "/a", "surface_type": "route", "location": "a.tsx", "snippet": ""}]
    boom = _FakeClient(raise_exc=RuntimeError("429 overloaded"))
    out, status = ig.run_judgment(
        cands, api_key="sk-ant-x", model="m", rubric_path=rubric,
        client_factory=lambda _k: boom,
    )
    assert out == {}
    assert status.startswith("failed:")


def test_run_judgment_ok_path(tmp_path):
    rubric = tmp_path / "r.md"
    rubric.write_text("RUBRIC")
    cands = [{"id": "/a", "surface_type": "wizard_stage", "location": "a.tsx", "snippet": "x"}]
    client = _FakeClient(payload=_VERDICT_PAYLOAD)
    out, status = ig.run_judgment(
        cands, api_key="sk-ant-x", model="claude-sonnet-5", rubric_path=rubric,
        client_factory=lambda _k: client,
    )
    assert status == "ok"
    assert out["/a"]["rubric_rule"] == "flow"


def test_run_judgment_fails_closed_on_malformed_verdict(tmp_path):
    """A well-formed id with missing required fields must degrade to a failed status, not
    reach merge_judged_state as a silently-confirmed gap (regression: the shared llm_judge
    plumbing has no notion of a gap-shaped verdict, so this gate must live here)."""
    rubric = tmp_path / "r.md"
    rubric.write_text("RUBRIC")
    cands = [{"id": "/a", "surface_type": "route", "location": "a.tsx", "snippet": ""}]
    client = _FakeClient(payload={"results": [{"id": "/a"}]})
    out, status = ig.run_judgment(
        cands, api_key="sk-ant-x", model="m", rubric_path=rubric,
        client_factory=lambda _k: client,
    )
    assert out == {}
    assert status.startswith("failed:")


def test_scan_repo_enriches_snippet(tmp_path):
    app = tmp_path / "packages/gp-webapp/app/dashboard"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return <div>hi</div>}")
    surfaces, _ = ig.scan_repo(tmp_path, exclude_globs=[])
    route = next(s for s in surfaces if s["id"] == "/dashboard")
    assert "snippet" in route and route["snippet"]


def test_run_sweep_no_judge_adds_nothing_and_reports_pending(tmp_path):
    app = tmp_path / "packages/gp-webapp/app/dashboard"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")
    new_state, gaps, status, pending, *_ = ig.run_sweep(
        tmp_path, tmp_path / "none.yaml", tmp_path / "state.json", date(2026, 7, 20),
        enable_judge=False,
    )
    assert gaps  # deterministic gap found
    assert new_state == {}  # nothing enters state without judgment
    assert status.startswith("skipped")
    assert pending >= 1


def test_run_sweep_with_fake_judge_adds_confirmed(tmp_path):
    app = tmp_path / "packages/gp-webapp/app/dashboard"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")

    def fake_factory(_key):
        return _FakeClient(payload={
            "results": [
                {"id": "/dashboard", "is_gap": True, "rubric_rule": "route",
                 "dashboard_question": "q", "rank": 3, "reason": "r"},
            ]
        })

    new_state, gaps, status, pending, *_ = ig.run_sweep(
        tmp_path, tmp_path / "none.yaml", tmp_path / "state.json", date(2026, 7, 20),
        api_key="sk-ant-x", model="claude-sonnet-5", client_factory=fake_factory,
    )
    assert status == "ok"
    assert new_state["/dashboard"]["disposition"] == "new"
    assert new_state["/dashboard"]["rubric_rule"] == "route"


def test_main_no_judge_writes_empty_state_with_pending_note(tmp_path):
    app = tmp_path / "packages/gp-webapp/app/dashboard"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")
    state = tmp_path / "state.json"
    log = tmp_path / "log.md"
    rc = ig.main([
        "--repo", str(tmp_path), "--config", str(tmp_path / "none.yaml"),
        "--state", str(state), "--log", str(log), "--today", "2026-07-20", "--no-judge",
    ])
    assert rc == 0
    assert json.loads(state.read_text()) == {}
    assert "Judgment unavailable" in log.read_text()


def test_gaps_urls_env_overrides_and_defaults(monkeypatch):
    monkeypatch.delenv("GP_GAPS_BROWSE_URL", raising=False)
    assert ig.gaps_browse_url().startswith("https://claude.ai/artifact/")
    monkeypatch.setenv("GP_GAPS_BROWSE_URL", "https://x")
    assert ig.gaps_browse_url() == "https://x"
    monkeypatch.setenv("GP_GAPS_FEEDBACK_URL", "https://fb")
    assert ig.gaps_feedback_url() == "https://fb"


def test_build_slack_payload_caps_and_shapes_new_gaps():
    run_date = "2026-07-21"
    state = {
        f"/r{i}": {"id": f"/r{i}", "surface_type": "route", "disposition": "new",
                   "rubric_rule": "rr", "dashboard_question": "q", "location": f"r{i}.tsx",
                   "rank": i % 3, "first_seen": run_date}
        for i in range(15)
    }
    state["/done"] = {"id": "/done", "surface_type": "route", "disposition": "accepted", "rank": 0}
    # carried-over untriaged gap: disposition "new" but first_seen from an earlier run —
    # must be excluded from new_count/new_gaps (delta, not existence, based).
    state["/carried"] = {"id": "/carried", "surface_type": "route", "disposition": "new",
                         "rubric_rule": "rr", "dashboard_question": "q", "location": "old.tsx",
                         "rank": 0, "first_seen": "2026-07-01"}
    payload = ig.build_slack_payload(state, run_date, "ok", 0,
                                     browse_url="b", feedback_url="f", top_n=10)
    assert payload["new_count"] == 15          # accepted excluded, carried-over excluded
    assert len(payload["new_gaps"]) == 10      # capped
    assert payload["new_gaps"][0]["rank"] <= payload["new_gaps"][-1]["rank"]
    assert all(g["id"] != "/carried" for g in payload["new_gaps"])
    assert payload["status"] == "ok" and payload["browse_url"] == "b"


def test_build_slack_payload_excludes_carried_over_new_gaps():
    run_date = "2026-07-21"
    state = {
        "/fresh": {"id": "/fresh", "surface_type": "route", "disposition": "new",
                   "rubric_rule": "rr", "dashboard_question": "q", "location": "fresh.tsx",
                   "rank": 0, "first_seen": run_date},
        "/carried": {"id": "/carried", "surface_type": "route", "disposition": "new",
                     "rubric_rule": "rr", "dashboard_question": "q", "location": "old.tsx",
                     "rank": 0, "first_seen": "2026-07-01"},
    }
    payload = ig.build_slack_payload(state, run_date, "ok", 0,
                                     browse_url="b", feedback_url="f", top_n=10)
    assert payload["new_count"] == 1
    assert [g["id"] for g in payload["new_gaps"]] == ["/fresh"]


def test_main_writes_slack_out_file(tmp_path, monkeypatch):
    # a fake repo with one untracked route gap + a fake judge confirming it
    (tmp_path / "packages/gp-webapp/app/foo").mkdir(parents=True)
    (tmp_path / "packages/gp-webapp/app/foo/page.tsx").write_text("export default () => <div/>")
    (tmp_path / "packages/gp-api/src").mkdir(parents=True)
    cfg = tmp_path / "cfg.yaml"; cfg.write_text("exclude_globs: []\n")
    rubric = tmp_path / "rub.md"; rubric.write_text("RUBRIC")
    state = tmp_path / "state.json"
    out = tmp_path / "gap_slack.json"
    payload = {"results": [{"id": "/foo", "is_gap": True, "rubric_rule": "route",
                            "dashboard_question": "q", "rank": 3, "reason": "r"}]}
    monkeypatch.setattr(ig, "make_anthropic_client", lambda k: _FakeClient(payload=payload))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-x")
    rc = ig.main(["--repo", str(tmp_path), "--config", str(cfg), "--state", str(state),
                  "--rubric", str(rubric), "--no-log", "--today", "2026-07-21",
                  "--slack-out", str(out)])
    assert rc == 0
    data = json.loads(out.read_text())
    assert data["status"] == "ok"
    # The fake judge names no real question, so the gap is counted, not listed (DATA-2676).
    assert data["new_gaps"] == [] and data["low_value_count"] == 1


def test_render_seed_artifact_has_parseable_blocks():
    state = {"/a": {"id": "/a", "surface_type": "route", "rank": 0, "location": "a.tsx",
                    "rubric_rule": "flow", "dashboard_question": "q", "judge_reason": "jr",
                    "disposition": "new", "reason": ""}}
    md = ig.render_seed_artifact(state)
    assert "## /a" in md
    assert "- disposition:" in md and "- reason:" in md
    assert "- location: a.tsx" in md


def test_run_seed_scans_whole_repo_and_confirms(tmp_path):
    (tmp_path / "packages/gp-webapp/app/foo").mkdir(parents=True)
    (tmp_path / "packages/gp-webapp/app/foo/page.tsx").write_text("export default () => <div/>")
    (tmp_path / "packages/gp-api/src").mkdir(parents=True)
    cfg = tmp_path / "c.yaml"; cfg.write_text("exclude_globs: []\n")
    rub = tmp_path / "r.md"; rub.write_text("RUBRIC")
    payload = {"results": [{"id": "/foo", "is_gap": True, "rubric_rule": "route",
                            "dashboard_question": "q", "rank": 3, "reason": "r"}]}
    new_state, status, judged = ig.run_seed(
        tmp_path, cfg, tmp_path / "s.json", date(2026, 7, 21),
        api_key="sk-ant-x", model="m", rubric_path=rub,
        client_factory=lambda _k: _FakeClient(payload=payload))
    assert status == "ok"
    assert new_state["/foo"]["disposition"] == "new"
    assert judged == 1


def test_run_seed_no_candidates(tmp_path):
    cfg = tmp_path / "c.yaml"; cfg.write_text("exclude_globs: []\n")
    new_state, status, judged = ig.run_seed(
        tmp_path, cfg, tmp_path / "s.json", date(2026, 7, 21),
        api_key="sk-ant-x", model="m", rubric_path=tmp_path / "r.md",
        client_factory=lambda _k: _FakeClient(payload=_VERDICT_PAYLOAD))
    assert status == "no-candidates"
    assert judged == 0
    assert new_state == {}


def test_run_seed_skips_without_key(tmp_path):
    (tmp_path / "packages/gp-webapp/app/foo").mkdir(parents=True)
    (tmp_path / "packages/gp-webapp/app/foo/page.tsx").write_text("export default () => <div/>")
    cfg = tmp_path / "c.yaml"; cfg.write_text("exclude_globs: []\n")
    prior = {"/keep": {"id": "/keep", "disposition": "accepted"}}
    state_path = tmp_path / "s.json"
    state_path.write_text(json.dumps(prior))
    new_state, status, judged = ig.run_seed(
        tmp_path, cfg, state_path, date(2026, 7, 21),
        api_key=None, model="m", rubric_path=tmp_path / "r.md",
    )
    assert status == "skipped: ANTHROPIC_API_KEY unset"
    assert judged == 0
    assert new_state == prior
    assert new_state is not prior  # must not alias the prior mapping


def test_run_seed_skips_when_rubric_unreadable(tmp_path):
    (tmp_path / "packages/gp-webapp/app/foo").mkdir(parents=True)
    (tmp_path / "packages/gp-webapp/app/foo/page.tsx").write_text("export default () => <div/>")
    cfg = tmp_path / "c.yaml"; cfg.write_text("exclude_globs: []\n")
    new_state, status, judged = ig.run_seed(
        tmp_path, cfg, tmp_path / "s.json", date(2026, 7, 21),
        api_key="sk-ant-x", model="m", rubric_path=tmp_path,  # a directory -> OSError
    )
    assert status == "skipped: rubric unavailable"
    assert judged == 0
    assert new_state == {}


def test_run_seed_swallows_judge_exception(tmp_path):
    (tmp_path / "packages/gp-webapp/app/foo").mkdir(parents=True)
    (tmp_path / "packages/gp-webapp/app/foo/page.tsx").write_text("export default () => <div/>")
    cfg = tmp_path / "c.yaml"; cfg.write_text("exclude_globs: []\n")
    rub = tmp_path / "r.md"; rub.write_text("RUBRIC")
    boom = _FakeClient(raise_exc=RuntimeError("429 overloaded"))
    new_state, status, judged = ig.run_seed(
        tmp_path, cfg, tmp_path / "s.json", date(2026, 7, 21),
        api_key="sk-ant-x", model="m", rubric_path=rub,
        client_factory=lambda _k: boom,
    )
    assert status.startswith("failed:")
    assert judged == 0
    assert new_state == {}


def test_main_seed_writes_state_and_artifact(tmp_path, monkeypatch):
    (tmp_path / "packages/gp-webapp/app/foo").mkdir(parents=True)
    (tmp_path / "packages/gp-webapp/app/foo/page.tsx").write_text("export default () => <div/>")
    (tmp_path / "packages/gp-api/src").mkdir(parents=True)
    cfg = tmp_path / "cfg.yaml"; cfg.write_text("exclude_globs: []\n")
    rubric = tmp_path / "rub.md"; rubric.write_text("RUBRIC")
    state = tmp_path / "state.json"
    log = tmp_path / "log.md"
    artifact = tmp_path / "seed.md"
    payload = {"results": [{"id": "/foo", "is_gap": True, "rubric_rule": "route",
                            "dashboard_question": "q", "rank": 3, "reason": "r"}]}
    monkeypatch.setattr(ig, "make_anthropic_client", lambda k: _FakeClient(payload=payload))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-x")
    rc = ig.main(["--repo", str(tmp_path), "--config", str(cfg), "--state", str(state),
                  "--rubric", str(rubric), "--log", str(log), "--today", "2026-07-21",
                  "--seed", "--seed-artifact", str(artifact)])
    assert rc == 0
    data = json.loads(state.read_text())
    assert data["/foo"]["disposition"] == "new"
    assert not log.exists()  # --seed skips the log write
    md = artifact.read_text()
    assert "## /foo" in md
    assert "- disposition:" in md


def test_parse_seed_artifact_reads_filled_only():
    md = (
        "# header\n\n"
        "## /a\n- surface_type: route\n- disposition: dismissed\n- reason: chrome\n\n"
        "## /b\n- surface_type: route\n- disposition:\n- reason:\n\n"
    )
    parsed = ig.parse_seed_artifact(md)
    assert set(parsed) == {"/a"}
    assert parsed["/a"] == {"disposition": "dismissed", "reason": "chrome"}


def test_apply_seed_dispositions_updates_known_ids_only():
    state = {"/a": {"id": "/a", "disposition": "new", "reason": "", "first_seen": "2026-07-01"}}
    parsed = {"/a": {"disposition": "dismissed", "reason": "chrome"},
              "/gone": {"disposition": "accepted", "reason": ""}}
    new_state, applied = ig.apply_seed_dispositions(state, parsed, date(2026, 7, 21))
    assert applied == 1
    assert new_state["/a"]["disposition"] == "dismissed"
    assert new_state["/a"]["reason"] == "chrome"
    assert new_state["/a"]["first_seen"] == "2026-07-01"  # preserved
    assert "/gone" not in new_state


def test_apply_seed_dispositions_skips_invalid_value(capsys):
    state = {
        "/a": {"id": "/a", "disposition": "new", "reason": "", "first_seen": "2026-07-01"},
        "/b": {"id": "/b", "disposition": "new", "reason": "", "first_seen": "2026-07-01"},
    }
    parsed = {
        "/a": {"disposition": "dismissed", "reason": "chrome"},
        "/b": {"disposition": "dismised", "reason": "typo'd disposition"},  # invalid
    }
    new_state, applied = ig.apply_seed_dispositions(state, parsed, date(2026, 7, 21))
    assert applied == 1
    assert new_state["/a"]["disposition"] == "dismissed"
    assert new_state["/b"]["disposition"] == "new"  # invalid value never applied
    err = capsys.readouterr().err
    assert "/b" in err and "dismised" in err


def test_load_review_reads_the_reviewer_verbs_as_written():
    # A console handoff says accept / dismiss / defer; the artifact used to need the
    # stored values, and a verb written as-is was dropped with only a stderr line.
    state = {g: {"id": g, "disposition": "new", "reason": "", "first_seen": "2026-07-01"}
             for g in ("/a", "/b", "/c")}
    text = (
        "## /a\n- disposition: accept\n- reason:\n\n"
        "## /b\n- disposition: dismiss\n- reason: chrome\n\n"
        "## /c\n- disposition: defer\n- reason:\n"
    )
    new_state, applied = ig.apply_seed_dispositions(
        state, ig.parse_seed_artifact(text), date(2026, 7, 21)
    )
    assert applied == 3
    assert [new_state[g]["disposition"] for g in ("/a", "/b", "/c")] == [
        "accepted", "dismissed", "open"
    ]
    assert new_state["/b"]["reason"] == "chrome"


def test_seed_artifact_round_trip_after_hand_edit():
    """Render an artifact, hand-edit one disposition/reason in the raw text, parse it back —
    the round trip must recover exactly the edited fields without needing the original dict."""
    state = {
        "/a": {"id": "/a", "surface_type": "route", "rank": 0, "location": "a.tsx",
               "rubric_rule": "flow", "dashboard_question": "q", "judge_reason": "jr",
               "disposition": "new", "reason": "", "first_seen": "2026-07-01"},
        "/b": {"id": "/b", "surface_type": "route", "rank": 3, "location": "b.tsx",
               "rubric_rule": "flow", "dashboard_question": "q", "judge_reason": "jr",
               "disposition": "new", "reason": "", "first_seen": "2026-07-01"},
    }
    md = ig.render_seed_artifact(state)
    edited = md.replace("## /a\n- surface_type: route\n- rank: 0\n- location: a.tsx\n"
                         "- rubric_rule: flow\n- dashboard_question: q\n- judge_reason: jr\n"
                         "- disposition:\n- reason:",
                         "## /a\n- surface_type: route\n- rank: 0\n- location: a.tsx\n"
                         "- rubric_rule: flow\n- dashboard_question: q\n- judge_reason: jr\n"
                         "- disposition: accepted\n- reason: real gap")
    parsed = ig.parse_seed_artifact(edited)
    assert set(parsed) == {"/a"}  # /b left blank -> skipped
    new_state, applied = ig.apply_seed_dispositions(state, parsed, date(2026, 7, 21))
    assert applied == 1
    assert new_state["/a"]["disposition"] == "accepted"
    assert new_state["/a"]["reason"] == "real gap"
    assert new_state["/a"]["last_seen"] == "2026-07-21"
    assert new_state["/b"]["disposition"] == "new"  # untouched


def test_main_load_seed_applies_dispositions_and_prints_counts(tmp_path, capsys):
    state = tmp_path / "state.json"
    prior = {
        "/a": {"id": "/a", "disposition": "new", "reason": "", "first_seen": "2026-07-01",
               "last_seen": "2026-07-01"},
    }
    state.write_text(json.dumps(prior, indent=2, sort_keys=True) + "\n")
    artifact = tmp_path / "seed.md"
    artifact.write_text(
        "## /a\n- disposition: dismissed\n- reason: chrome\n\n"
        "## /gone\n- disposition: accepted\n- reason:\n\n"
    )

    rc = ig.main(["--state", str(state), "--load-seed", str(artifact), "--today", "2026-07-21"])

    assert rc == 0
    new_state = json.loads(state.read_text())
    assert new_state["/a"]["disposition"] == "dismissed"
    assert new_state["/a"]["reason"] == "chrome"
    assert new_state["/a"]["last_seen"] == "2026-07-21"
    assert "/gone" not in new_state
    out = capsys.readouterr().out
    assert "applied 1" in out and "skipped 1" in out


def test_main_load_seed_skips_on_corrupt_state(tmp_path, capsys):
    state = tmp_path / "state.json"
    state.write_text("{ not valid json")
    before = state.read_text()
    artifact = tmp_path / "seed.md"
    artifact.write_text("## /a\n- disposition: dismissed\n- reason: chrome\n\n")

    rc = ig.main(["--state", str(state), "--load-seed", str(artifact), "--today", "2026-07-21"])

    assert rc == 0
    assert state.read_text() == before
    err = capsys.readouterr().err
    assert "unreadable" in err or "corrupt" in err.lower()


def test_main_load_seed_missing_file_is_graceful(tmp_path, capsys):
    state = tmp_path / "state.json"
    prior = {"/a": {"id": "/a", "disposition": "new", "reason": "", "first_seen": "2026-07-01"}}
    state.write_text(json.dumps(prior, indent=2, sort_keys=True) + "\n")
    missing = tmp_path / "does-not-exist.md"

    rc = ig.main(["--state", str(state), "--load-seed", str(missing), "--today", "2026-07-21"])

    assert rc == 0
    assert json.loads(state.read_text()) == prior  # untouched
    err = capsys.readouterr().err
    assert str(missing) in err


def test_main_load_seed_and_load_review_are_mutually_exclusive(tmp_path, capsys):
    seed = tmp_path / "seed.md"
    seed.write_text("# seed\n")
    review = tmp_path / "review.md"
    review.write_text("# review\n")

    rc = ig.main(["--load-seed", str(seed), "--load-review", str(review)])

    assert rc == 1
    assert "mutually exclusive" in capsys.readouterr().err


def test_new_this_run_filters_by_disposition_and_first_seen():
    state = {
        "a": {"id": "a", "disposition": "new", "first_seen": "2026-08-03", "rank": 2},
        "b": {"id": "b", "disposition": "new", "first_seen": "2026-07-27", "rank": 1},
        "c": {"id": "c", "disposition": "dismissed", "first_seen": "2026-08-03", "rank": 0},
        "d": {"id": "d", "disposition": "new", "first_seen": "2026-08-03", "rank": 1},
    }
    out = ig.new_this_run(state, "2026-08-03")
    assert [e["id"] for e in out] == ["d", "a"]  # rank asc, then id; b (old) and c (dismissed) excluded


def test_weekly_review_artifact_round_trips(tmp_path):
    state = {
        "a": {"id": "a", "disposition": "new", "first_seen": "2026-08-03", "rank": 1,
              "surface_type": "route", "location": "app/x/page.tsx", "rubric_rule": "flow",
              "dashboard_question": "q", "judge_reason": "jr"},
        "old": {"id": "old", "disposition": "new", "first_seen": "2026-07-01", "rank": 1},
    }
    art = ig.render_review_artifact(state, "2026-08-03")
    assert "## a" in art and "## old" not in art  # only this run's batch
    filled = art.replace("- disposition:", "- disposition: dismissed", 1) \
                .replace("- reason:", "- reason: not a funnel step", 1)
    parsed = ig.parse_seed_artifact(filled)
    new_state, applied = ig.apply_seed_dispositions(state, parsed, date(2026, 8, 3))
    assert applied == 1
    assert new_state["a"]["disposition"] == "dismissed"
    assert new_state["a"]["reason"] == "not a funnel step"


def test_cli_list_new_outputs_this_run(tmp_path, capsys):
    state_path = tmp_path / "gaps.json"
    state_path.write_text(json.dumps({
        "a": {"id": "a", "disposition": "new", "first_seen": "2026-08-03", "rank": 1},
        "old": {"id": "old", "disposition": "new", "first_seen": "2026-07-01", "rank": 1},
    }))
    rc = ig.main(["--state", str(state_path), "--today", "2026-08-03", "--list-new"])
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert [e["id"] for e in payload] == ["a"]


def test_cli_list_new_skips_on_corrupt_state(tmp_path, capsys):
    state_path = tmp_path / "gaps.json"
    state_path.write_text("{ not valid json")
    before = state_path.read_text()

    rc = ig.main(["--state", str(state_path), "--today", "2026-08-03", "--list-new"])

    assert rc == 0
    assert state_path.read_text() == before
    err = capsys.readouterr().err
    assert "unreadable" in err or "corrupt" in err.lower()


def test_cli_review_artifact_writes_this_run_batch(tmp_path):
    state_path = tmp_path / "gaps.json"
    state_path.write_text(json.dumps({
        "a": {"id": "a", "disposition": "new", "first_seen": "2026-08-03", "rank": 1,
              "surface_type": "route", "location": "app/x/page.tsx"},
        "old": {"id": "old", "disposition": "new", "first_seen": "2026-07-01", "rank": 1},
    }))
    out = tmp_path / "review.md"

    rc = ig.main(["--state", str(state_path), "--today", "2026-08-03",
                  "--review-artifact", str(out)])

    assert rc == 0
    text = out.read_text()
    assert "## a" in text and "## old" not in text        # only this run's batch
    assert "- disposition:" in text                        # fillable review artifact


def test_cli_review_artifact_and_load_seed_are_mutually_exclusive(tmp_path, capsys):
    out = tmp_path / "review.md"
    seed = tmp_path / "seed.md"
    seed.write_text("# seed\n")

    rc = ig.main(["--review-artifact", str(out), "--load-seed", str(seed)])

    assert rc == 1                                         # caught before the early return
    assert "mutually exclusive" in capsys.readouterr().err
    assert not out.exists()                                # no artifact written


def test_stamp_gap_and_is_actioned():
    state = {"a": {"id": "a", "disposition": "accepted"}}
    ig.stamp_gap(state, "a", ticket_url="https://clickup.com/t/DATA-9999", actioned_at="2026-08-03")
    assert state["a"]["ticket_url"].endswith("DATA-9999")
    assert state["a"]["actioned_at"] == "2026-08-03"
    assert ig.is_actioned(state["a"]) is True
    assert ig.is_actioned({"id": "b", "disposition": "accepted"}) is False


def test_merge_preserves_ticket_stamp():
    prior = {"a": {"id": "a", "surface_type": "route", "location": "app/x/page.tsx",
                   "disposition": "accepted", "reason": "", "first_seen": "2026-08-03",
                   "last_seen": "2026-08-03", "ticket_url": "https://clickup.com/t/DATA-1",
                   "actioned_at": "2026-08-03", "rank": 1}}
    verdicts = {"a": {"is_gap": True, "rubric_rule": "flow", "dashboard_question": "q",
                      "reason": "still a gap", "rank": 1}}
    cand = {"a": {"id": "a", "surface_type": "route", "location": "app/x/page.tsx"}}
    out = ig.merge_judged_state(prior, verdicts, cand, date(2026, 8, 10))
    assert out["a"]["ticket_url"].endswith("DATA-1")
    assert out["a"]["actioned_at"] == "2026-08-03"
    assert out["a"]["disposition"] == "accepted"


# --- judge-failure streak (DATA-2425) -----------------------------------------
# The truncation bug ran for ~10 scheduled runs and every digest read identically, so run 10
# looked like run 1. The streak is what makes a sustained degradation legible.


def test_load_run_state_missing_is_empty(tmp_path):
    assert ig.load_run_state(tmp_path / "nope.json") == {}
    assert ig.load_run_state(None) == {}


def test_load_run_state_never_raises_on_a_bad_file(tmp_path):
    """Unlike load_state, this one degrades instead of raising: the streak counter is a
    reporting nicety and must never be able to fail the unattended cron."""
    bad = tmp_path / "bad.json"
    bad.write_text("{ not json")
    assert ig.load_run_state(bad) == {}
    notdict = tmp_path / "arr.json"
    notdict.write_text("[]")
    assert ig.load_run_state(notdict) == {}


def test_judge_streak_increments_on_a_failure():
    prior = {"judge_consecutive_failures": 3, "last_ok": "2026-08-17"}
    out = ig.next_run_state(prior, "failed: overloaded", date(2026, 9, 9))
    assert out["judge_consecutive_failures"] == 4
    assert out["last_ok"] == "2026-08-17"        # preserved, it is when it last worked


def test_judge_streak_resets_and_stamps_last_ok():
    prior = {"judge_consecutive_failures": 9, "last_ok": "2026-08-17"}
    out = ig.next_run_state(prior, "ok", date(2026, 9, 9))
    assert out["judge_consecutive_failures"] == 0
    assert out["last_ok"] == "2026-09-09"


@pytest.mark.parametrize("status", ["no-candidates", ig.NO_JUDGE_STATUS])
def test_judge_streak_holds_when_the_judge_never_ran(status):
    """Neither evidence of health nor of failure. "no-candidates" had nothing to judge, and
    --no-judge is a deliberate opt-out — a local run of it must not commit a spurious streak,
    and neither may silently clear a real one."""
    prior = {"judge_consecutive_failures": 4, "last_ok": "2026-08-17"}
    out = ig.next_run_state(prior, status, date(2026, 9, 9))
    assert out["judge_consecutive_failures"] == 4
    assert out["last_ok"] == "2026-08-17"


def test_judge_streak_counts_a_missing_api_key():
    """A standing "skipped: ANTHROPIC_API_KEY unset" is exactly the silent degradation this
    counter exists to surface, so unlike --no-judge it does count."""
    out = ig.next_run_state({}, "skipped: ANTHROPIC_API_KEY unset", date(2026, 9, 9))
    assert out["judge_consecutive_failures"] == 1


def test_judge_streak_treats_a_garbage_counter_as_zero():
    out = ig.next_run_state({"judge_consecutive_failures": "lots"}, "failed: x", date(2026, 9, 9))
    assert out["judge_consecutive_failures"] == 1


def test_build_slack_payload_carries_the_judge_failure_streak():
    payload = ig.build_slack_payload({}, "2026-09-09", "failed: overloaded", 25,
                                     browse_url=None, feedback_url=None,
                                     judge_consecutive_failures=4)
    assert payload["judge_consecutive_failures"] == 4


def test_build_slack_payload_defaults_the_streak_to_zero():
    payload = ig.build_slack_payload({}, "2026-09-09", "ok", 0,
                                     browse_url=None, feedback_url=None)
    assert payload["judge_consecutive_failures"] == 0


def test_build_slack_payload_carries_scan_coverage_counts():
    payload = ig.build_slack_payload({}, "2026-09-09", "ok", 0,
                                     browse_url=None, feedback_url=None,
                                     surfaces_enumerated=402, suppressed_by_tracking=110)
    assert payload["surfaces_enumerated"] == 402
    assert payload["suppressed_by_tracking"] == 110


def _fake_repo(tmp_path):
    (tmp_path / "packages/gp-webapp/app/foo").mkdir(parents=True)
    (tmp_path / "packages/gp-webapp/app/foo/page.tsx").write_text("export default () => <div/>")
    (tmp_path / "packages/gp-api/src").mkdir(parents=True)
    cfg = tmp_path / "cfg.yaml"; cfg.write_text("exclude_globs: []\n")
    rubric = tmp_path / "rub.md"; rubric.write_text("RUBRIC")
    return cfg, rubric


def test_main_accumulates_the_judge_streak_across_runs_and_resets(tmp_path, monkeypatch):
    """End to end over three runs: two failures accumulate through the run-state file, and a
    successful judge run clears the counter."""
    cfg, rubric = _fake_repo(tmp_path)
    state = tmp_path / "state.json"
    run_state = tmp_path / "run_state.json"
    out = tmp_path / "gap_slack.json"

    def run(day):
        rc = ig.main(["--repo", str(tmp_path), "--config", str(cfg), "--state", str(state),
                      "--rubric", str(rubric), "--no-log", "--today", day,
                      "--run-state", str(run_state), "--slack-out", str(out)])
        assert rc == 0
        return json.loads(out.read_text())

    # the judge is reachable but broken — the shape the truncation bug actually had
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-ant-x")
    def _broken(_key):
        raise RuntimeError("overloaded")
    monkeypatch.setattr(ig, "make_anthropic_client", _broken)
    assert run("2026-09-01")["judge_consecutive_failures"] == 1
    assert run("2026-09-02")["judge_consecutive_failures"] == 2
    assert json.loads(run_state.read_text())["judge_consecutive_failures"] == 2

    payload = {"results": [{"id": "/foo", "is_gap": True, "rubric_rule": "route",
                            "dashboard_question": "q", "rank": 3, "reason": "r"}]}
    monkeypatch.setattr(ig, "make_anthropic_client", lambda k: _FakeClient(payload=payload))
    assert run("2026-09-03")["judge_consecutive_failures"] == 0
    assert json.loads(run_state.read_text())["last_ok"] == "2026-09-03"


def test_main_survives_a_corrupt_run_state_file(tmp_path, monkeypatch):
    """This file must never be able to break the cron: a bad one restarts the count at 1
    rather than failing the run."""
    cfg, rubric = _fake_repo(tmp_path)
    run_state = tmp_path / "run_state.json"
    run_state.write_text("{ broken")
    out = tmp_path / "gap_slack.json"
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    rc = ig.main(["--repo", str(tmp_path), "--config", str(cfg),
                  "--state", str(tmp_path / "state.json"), "--rubric", str(rubric),
                  "--no-log", "--today", "2026-09-09",
                  "--run-state", str(run_state), "--slack-out", str(out)])
    assert rc == 0
    assert json.loads(out.read_text())["judge_consecutive_failures"] == 1


def test_main_no_judge_leaves_the_streak_alone(tmp_path):
    """A local --no-judge run must not write a streak that the next digest would report."""
    cfg, rubric = _fake_repo(tmp_path)
    run_state = tmp_path / "run_state.json"
    out = tmp_path / "gap_slack.json"
    rc = ig.main(["--repo", str(tmp_path), "--config", str(cfg),
                  "--state", str(tmp_path / "state.json"), "--rubric", str(rubric),
                  "--no-log", "--today", "2026-09-09", "--no-judge",
                  "--run-state", str(run_state), "--slack-out", str(out)])
    assert rc == 0
    assert json.loads(out.read_text())["judge_consecutive_failures"] == 0


def test_load_gap_config_defaults_scan_roots_when_absent(tmp_path):
    p = tmp_path / "c.yaml"
    p.write_text("exclude_globs: []\n")
    cfg = ig.load_gap_config(p)
    # A config predating this key must keep scanning the two original roots rather than
    # silently scanning nothing.
    assert {r["path"] for r in cfg["scan_roots"]} == {
        "packages/gp-webapp", "packages/gp-api/src"
    }


def test_load_gap_config_reads_scan_roots():
    cfg = ig.load_gap_config(ig.CONFIG_PATH)
    paths = {r["path"] for r in cfg["scan_roots"]}
    assert "packages/gp-api/src" in paths
    assert "packages/gp-admin" not in paths
    assert all(r["detectors"] in ("webapp", "api") for r in cfg["scan_roots"])


def test_detect_surfaces_takes_detector_set_explicitly():
    api_text = "@Processor('queue')\nclass W {}\n"
    assert ig.detect_surfaces_in_file("packages/gp-api/src/w.ts", api_text, "api")
    # the same text under the webapp detector set matches nothing
    assert ig.detect_surfaces_in_file("packages/gp-api/src/w.ts", api_text, "webapp") == []


def test_scan_repo_walks_a_configured_third_root(tmp_path):
    root = tmp_path / "packages/other-api/src/jobs"
    root.mkdir(parents=True)
    (root / "sender.ts").write_text("@Processor('send')\nclass S { run(){} }\n")
    surfaces, _tracked = ig.scan_repo(
        tmp_path,
        exclude_globs=[],
        scan_roots=[{"path": "packages/other-api/src", "detectors": "api"}],
    )
    assert any(s["location"] == "packages/other-api/src/jobs/sender.ts" for s in surfaces)


# --- per-surface detection + scoping (DATA-2539 task 4) -----------------------

_TWO_FORMS = """\
import { trackEvent } from 'helpers/analyticsHelper'

const Tracked = () => {
  const onSave = () => { trackEvent('Saved', {}) }
  return <form onSubmit={onSave} />
}

const Untracked = () => {
  const onSend = () => { void send() }
  return <form onSubmit={onSend} />
}
"""


def test_partly_instrumented_file_yields_exactly_one_gap():
    surfaces = ig.detect_surfaces_in_file("packages/gp-webapp/app/x/F.tsx", _TWO_FORMS, "webapp")
    forms = [s for s in surfaces if s["surface_type"] == "form_submit"]
    assert len(forms) == 2
    gaps = ig.find_gaps(surfaces, files_with_tracking={"packages/gp-webapp/app/x/F.tsx"})
    gap_ids = {g["id"] for g in gaps if g["surface_type"] == "form_submit"}
    assert gap_ids == {"packages/gp-webapp/app/x/F.tsx#form_submit#Untracked"}


def test_single_match_keeps_the_historic_id():
    # The 17 existing single-match state entries must survive untouched.
    text = "const Only = () => <form onSubmit={onSend} />\n"
    surfaces = ig.detect_surfaces_in_file("a/B.tsx", text, "webapp")
    assert surfaces[0]["id"] == "a/B.tsx#form_submit"


def test_cta_stays_one_surface_per_file():
    text = (
        "const P = () => (<div>"
        "<Button onClick={a}>A</Button>"
        "<Button onClick={b}>B</Button>"
        "</div>)\n"
    )
    ctas = [s for s in ig.detect_surfaces_in_file("a/B.tsx", text, "webapp")
            if s["surface_type"] == "cta"]
    assert len(ctas) == 1
    assert ctas[0]["id"] == "a/B.tsx#cta"


def test_two_matches_in_one_symbol_do_not_collide():
    # Review Focus 2: same enclosing symbol, so the second must fall to a line-keyed id
    # rather than overwriting the first.
    text = (
        "const Both = () => {\n"
        "  return (<div>\n"
        "    <form onSubmit={a} />\n"
        "    <form onSubmit={b} />\n"
        "  </div>)\n"
        "}\n"
    )
    ids = [s["id"] for s in ig.detect_surfaces_in_file("a/B.tsx", text, "webapp")
           if s["surface_type"] == "form_submit"]
    assert len(ids) == len(set(ids)) == 2
    assert "a/B.tsx#form_submit#Both" in ids
    assert any(i.startswith("a/B.tsx#form_submit#L") for i in ids)


def test_handler_declared_far_from_the_jsx_is_the_scope():
    # The regression that decides DATA-2539. A component that fires unrelated events must not
    # mask an untracked submit whose handler is declared elsewhere in the same component.
    text = (
        "const Body = () => {\n"
        "  useEffect(() => { trackEvent('Peripheral', {}) }, [])\n"
        + "  // filler\n" * 30
        + "  const onSend = useCallback(() => {\n"
        "    void send()\n"
        "  }, [])\n"
        + "  // filler\n" * 30
        + "  return <form onSubmit={onSend} />\n"
        "}\n"
    )
    surfaces = ig.detect_surfaces_in_file("a/Body.tsx", text, "webapp")
    form = next(s for s in surfaces if s["surface_type"] == "form_submit")
    assert form["scope_kind"] == "handler"
    assert form["has_tracking"] is False, "scoped to the component, not the handler"


def test_wizard_match_inside_a_type_declaration_is_dropped():
    text = (
        "interface Props {\n  currentStep?: string\n}\n"
        "const C = () => { const x = currentStep; return null }\n"
    )
    wiz = [s for s in ig.detect_surfaces_in_file("a/B.tsx", text, "webapp")
           if s["surface_type"] == "wizard_stage"]
    assert len(wiz) == 1, "the props-type occurrence must not become its own candidate"


def test_surface_ids_are_safe_for_the_digest_table():
    # Review Focus 4: an id reaches a committed markdown table via _md_cell.
    surfaces = ig.detect_surfaces_in_file("a/B.tsx", _TWO_FORMS, "webapp")
    assert all("|" not in s["id"] and "\n" not in s["id"] for s in surfaces)


def test_snippet_windows_on_the_surfaces_own_match(tmp_path):
    app = tmp_path / "packages/gp-webapp/app/x"
    app.mkdir(parents=True)
    (app / "F.tsx").write_text(_TWO_FORMS)
    surfaces, _ = ig.scan_repo(
        tmp_path, exclude_globs=[],
        scan_roots=[{"path": "packages/gp-webapp", "detectors": "webapp"}],
    )
    untracked = next(s for s in surfaces if s["id"].endswith("#form_submit#Untracked"))
    assert "onSend" in untracked["snippet"]


def test_two_matches_on_one_line_get_distinct_ids():
    # Without the ordinal tiebreak both collapse to the same #L key and one surface is
    # silently lost from the state file.
    text = "const B = () => (<div><form onSubmit={a} /><form onSubmit={b} /></div>)\n"
    ids = [s["id"] for s in ig.detect_surfaces_in_file("a/B.tsx", text, "webapp")
           if s["surface_type"] == "form_submit"]
    assert len(ids) == 2
    assert len(set(ids)) == 2, f"duplicate ids: {ids}"


def test_wizard_is_one_surface_per_file_with_a_scope_level_check():
    text = (
        "const Flow = () => {\n"
        "  const [currentStep, setCurrentStep] = useState(0)\n"
        "  const next = () => { setCurrentStep(currentStep + 1) }\n"
        "  return <div>{currentStep}</div>\n"
        "}\n"
    )
    wiz = [s for s in ig.detect_surfaces_in_file("a/F.tsx", text, "webapp")
           if s["surface_type"] == "wizard_stage"]
    assert len(wiz) == 1, "a wizard's many currentStep references are one surface"
    assert wiz[0]["id"] == "a/F.tsx#wizard_stage"
    assert wiz[0]["has_tracking"] is False


def test_a_second_collision_on_one_line_gets_an_ordinal():
    # Three matches, all in the same named scope (`Both`) and on the same source line: the
    # name key collides for all three, then the line-key fallback collides too for the second
    # and third. Without the ordinal tiebreak the third surface silently overwrites the second
    # in the state file.
    text = (
        "const Both = () => {\n"
        "  return (<div><form onSubmit={a} /><form onSubmit={b} /><form onSubmit={d} />"
        "</div>)\n"
        "}\n"
    )
    ids = [s["id"] for s in ig.detect_surfaces_in_file("a/B.tsx", text, "webapp")
           if s["surface_type"] == "form_submit"]
    assert len(ids) == 3
    assert len(set(ids)) == 3, f"duplicate ids: {ids}"
    assert any(i.endswith(".2") for i in ids), f"ordinal tiebreak never fired: {ids}"


def test_handler_with_destructured_params_sees_its_own_tracking():
    # `const onSend = ({ id }: Args) => {...}` opens a brace for the destructured params
    # before the body. Picking that one scopes the tracking check to the parameter list, so
    # a handler that DOES fire an event reads as untracked and false-alarms.
    text = (
        "const Comp = () => {\n"
        "  const onSend = ({ id }: Args) => { trackEvent('Sent', {}) }\n"
        "  return <form onSubmit={onSend} />\n"
        "}\n"
    )
    surface = next(
        s for s in ig.detect_surfaces_in_file("a/C.tsx", text, "webapp")
        if s["surface_type"] == "form_submit"
    )
    assert surface["scope_kind"] == "handler"
    assert surface["has_tracking"] is True


def test_prior_rulings_are_not_regenerated_for_an_already_closed_entry():
    # An entry closed as resplit on an earlier run already handed its ruling to the
    # successors that existed then. Re-emitting every run keeps an ancient predecessor's
    # reason alive and can attach it to a surface that only appeared months later.
    state = {
        "a/B.tsx#form_submit": _entry(
            "a/B.tsx#form_submit", disposition="retired",
            resolved_cause="resplit", resolved_at="2026-09-01",
        )
    }
    surfaces = [
        {"id": "a/B.tsx#form_submit#Alpha", "location": "a/B.tsx", "surface_type": "form_submit"},
        {"id": "a/B.tsx#form_submit#Beta", "location": "a/B.tsx", "surface_type": "form_submit"},
    ]
    assert ig.build_prior_rulings(state, surfaces, set(), date(2026, 9, 28)) == {}


# --- real questions + extend-existing (DATA-2676) -------------------------------

_SEM = """version: 2
semantic_models:
  - name: users
    metrics: []
metrics:
  - name: live_metric
    config:
      meta:
        anchored_on:
          - event: "Live Event"
  - name: old_metric
    config:
      meta:
        anchored_on:
          - event: "Old Event"
            era: historical
"""


def _questions_env(tmp_path):
    wl = tmp_path / "w.yaml"
    wl.write_text(
        "behaviors:\n"
        "  - id: live_q\n"
        "    question: How many export?\n"
        "    surfaces: []\n"
        "  - id: old_q\n"
        "    question: Old question?\n"
        "    superseded: [{event: X}]\n"
        "    surfaces: []\n"
    )
    sem = tmp_path / "sem"
    sem.mkdir()
    (sem / "sem_analytics__users_win.yml").write_text(_SEM)
    return wl, sem


def test_load_real_questions_reads_live_behaviors_and_watched_metrics(tmp_path):
    wl, sem = _questions_env(tmp_path)
    qs = ig.load_real_questions(wl, sem)
    assert [q["id"] for q in qs] == ["live_q", "metric:live_metric"]
    assert qs[0]["question"] == "How many export?"
    assert qs[1]["question"] == "OKR metric live_metric, counted from: Live Event"


def test_load_real_questions_never_raises_on_missing_sources(tmp_path):
    assert ig.load_real_questions(tmp_path / "none.yaml", tmp_path / "nosem") == []


def test_questions_prompt_section_is_empty_without_questions():
    assert ig.questions_prompt_section([]) == ""
    section = ig.questions_prompt_section([{"id": "q1", "question": "Why?"}])
    assert "q1" in section and "Why?" in section


def test_judge_system_prompt_places_questions_before_the_instructions():
    sp = ig.judge_system_prompt("RUBRIC", "", "Q-SECTION-MARKER")
    assert sp.index("Q-SECTION-MARKER") < sp.index("Copy each id verbatim")
    assert "answers_question" in sp


def test_judge_verdict_defaults_keep_old_verdicts_valid():
    old = {"results": [{"id": "a", "is_gap": True, "rubric_rule": "r",
                        "dashboard_question": "q", "rank": 1, "reason": "x"}]}
    [v] = ig.JudgeBatch.model_validate(old).model_dump()["results"]
    assert v["answers_question"] == "" and v["fix"] == "new_event"
    assert v["extend_event"] == "" and v["extend_property"] == ""


def test_judge_verdict_rejects_an_unknown_fix():
    import pydantic
    bad = {"results": [{"id": "a", "is_gap": True, "rubric_rule": "r",
                        "dashboard_question": "q", "rank": 1, "reason": "x", "fix": "other"}]}
    with pytest.raises(pydantic.ValidationError):
        ig.JudgeBatch.model_validate(bad)


def test_nearby_event_refs_reads_sibling_files_and_caps(tmp_path):
    d = tmp_path / "packages/gp-webapp/app/x"
    d.mkdir(parents=True)
    (d / "C.tsx").write_text("const C = () => <form />\n")
    (d / "useThing.ts").write_text(
        "trackEvent(EVENTS.Outreach.CampaignCompleted)\ntrackEvent(EVENTS.Outreach.A)\n")
    assert ig.nearby_event_refs(tmp_path, "packages/gp-webapp/app/x/C.tsx") == [
        "EVENTS.Outreach.A", "EVENTS.Outreach.CampaignCompleted"]
    assert ig.nearby_event_refs(tmp_path, "packages/gp-webapp/app/x/C.tsx", cap=1) == [
        "EVENTS.Outreach.A"]


def test_build_judge_messages_carries_nearby_events():
    msgs = ig.build_judge_messages([{"id": "a", "surface_type": "form_submit",
                                     "location": "a.tsx", "nearby_events": ["EVENTS.X.Y"]}])
    assert '"nearby_events": [' in msgs[0]["content"]


def test_every_judge_prompt_call_site_passes_questions():
    """Same guard as the gotchas one: a judgment path that drops the questions silently
    marks every gap low value, which reads as a quiet week rather than a broken one."""
    import ast
    import inspect

    watched = {"judge_system_prompt", "judge_all", "judge_candidates", "run_judgment"}
    offenders = []
    for node in ast.walk(ast.parse(inspect.getsource(ig))):
        if not isinstance(node, ast.Call):
            continue
        name = getattr(node.func, "attr", getattr(node.func, "id", None))
        if name not in watched:
            continue
        passes = any(k.arg == "questions" for k in node.keywords) or (
            name == "judge_system_prompt" and len(node.args) >= 3)
        if not passes:
            offenders.append(f"{name}() at line {node.lineno}")
    assert not offenders, "judge prompt built without the questions:\n  " + "\n  ".join(offenders)


def _capture_system(seen):
    class _Msgs:
        def create(self, *, system, **kw):
            seen["system"] = system
            raise RuntimeError("stop after prompt assembly")

    class _Client:
        messages = _Msgs()

    return lambda _k: _Client()


def _one_page_repo(tmp_path):
    rubric = tmp_path / "SKILL.md"
    rubric.write_text("RUBRIC-BODY")
    app = tmp_path / "packages/gp-webapp/app/dashboard"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")
    return rubric


def test_run_seed_threads_the_questions_into_the_prompt(tmp_path):
    rubric = _one_page_repo(tmp_path)
    wl, sem = _questions_env(tmp_path)
    seen = {}
    ig.run_seed(tmp_path, tmp_path / "none.yaml", tmp_path / "state.json",
                date(2026, 7, 20), api_key="sk-ant-x", model="m", rubric_path=rubric,
                client_factory=_capture_system(seen), watchlist_path=wl, sem_dir=sem)
    assert "How many export?" in seen["system"]


def test_run_sweep_threads_the_questions_into_the_prompt(tmp_path):
    rubric = _one_page_repo(tmp_path)
    wl, sem = _questions_env(tmp_path)
    seen = {}
    ig.run_sweep(tmp_path, tmp_path / "none.yaml", tmp_path / "state.json",
                 date(2026, 7, 20), api_key="sk-ant-x", model="m", rubric_path=rubric,
                 client_factory=_capture_system(seen), watchlist_path=wl, sem_dir=sem)
    assert "OKR metric live_metric" in seen["system"]


# --- gap value (DATA-2676) -------------------------------------------------------


def _verdict(**over):
    v = {"is_gap": True, "rubric_rule": "r", "dashboard_question": "q", "rank": 2,
         "reason": "x", "answers_question": "", "fix": "new_event",
         "extend_event": "", "extend_property": ""}
    v.update(over)
    return v


_CAND = {"a#form_submit": {"surface_type": "form_submit", "location": "a.tsx"}}


def test_merge_blanks_a_hallucinated_question_and_marks_it_low_value():
    out = ig.merge_judged_state({}, {"a#form_submit": _verdict(answers_question="made_up")},
                                _CAND, date(2026, 10, 21), question_ids={"real_q"})
    entry = out["a#form_submit"]
    assert entry["answers_question"] == "" and entry["value"] == "low"


def test_merge_keeps_a_real_question_and_marks_it_needed():
    out = ig.merge_judged_state({}, {"a#form_submit": _verdict(answers_question="real_q")},
                                _CAND, date(2026, 10, 21), question_ids={"real_q"})
    assert out["a#form_submit"]["value"] == "needed"


def test_merge_keeps_every_wizard_stage_needed():
    cand = {"w#wizard_stage": {"surface_type": "wizard_stage", "location": "w.tsx"}}
    out = ig.merge_judged_state({}, {"w#wizard_stage": _verdict()}, cand,
                                date(2026, 10, 21), question_ids=set())
    assert out["w#wizard_stage"]["value"] == "needed"


def test_merge_stores_the_extend_fix():
    out = ig.merge_judged_state(
        {}, {"a#form_submit": _verdict(fix="extend", extend_event="Outreach - Sent",
                                       extend_property="launchSource")},
        _CAND, date(2026, 10, 21), question_ids=set())
    e = out["a#form_submit"]
    assert (e["fix"], e["extend_event"], e["extend_property"]) == (
        "extend", "Outreach - Sent", "launchSource")


def test_rejudge_upgrades_low_to_needed_and_keeps_the_human_disposition():
    first = ig.merge_judged_state({}, {"a#form_submit": _verdict()}, _CAND,
                                  date(2026, 10, 21), question_ids={"real_q"})
    first["a#form_submit"]["disposition"] = "open"
    second = ig.merge_judged_state(first, {"a#form_submit": _verdict(answers_question="real_q")},
                                   _CAND, date(2026, 10, 28), question_ids={"real_q"})
    assert second["a#form_submit"]["value"] == "needed"
    assert second["a#form_submit"]["disposition"] == "open"


def _state_entry(gid, value, rank=1, run="2026-10-21", **over):
    e = {"id": gid, "surface_type": "form_submit", "location": f"{gid}.tsx",
         "disposition": "new", "first_seen": run, "last_seen": run, "rank": rank,
         "value": value, "rubric_rule": "r", "dashboard_question": "q",
         "fix": "new_event", "extend_event": "", "extend_property": ""}
    e.update(over)
    return e


def test_new_this_run_puts_needed_gaps_first():
    state = {"a": _state_entry("a", "low", rank=0), "b": _state_entry("b", "needed", rank=3)}
    assert [e["id"] for e in ig.new_this_run(state, "2026-10-21")] == ["b", "a"]


def test_slack_payload_lists_needed_and_counts_low():
    state = {"a": _state_entry("a", "needed"), "b": _state_entry("b", "low"),
             "c": _state_entry("c", "low")}
    payload = ig.build_slack_payload(state, "2026-10-21", "ok", 0,
                                     browse_url=None, feedback_url=None)
    assert payload["new_count"] == 1 and payload["low_value_count"] == 2
    assert [g["id"] for g in payload["new_gaps"]] == ["a"]


def test_all_low_value_gaps_are_not_slack_news():
    import event_state_slack as slk

    state = {"b": _state_entry("b", "low"), "c": _state_entry("c", "low")}
    payload = ig.build_slack_payload(state, "2026-10-21", "ok", 0,
                                     browse_url=None, feedback_url=None)
    assert slk.gap_has_news(payload) is False


def test_render_gap_section_counts_low_value_and_shows_the_fix():
    state = {"a": _state_entry("a", "needed", fix="extend", extend_event="E",
                               extend_property="p"),
             "b": _state_entry("b", "low"), "c": _state_entry("c", "low")}
    out = ig.render_gap_section(state, "2026-10-21")
    assert "| fix |" in out.replace("| fix | location |", "| fix |")
    assert "extend `E` with `p`" in out
    assert "| b |" not in out
    assert "2 low-value gap(s) not listed (no question anyone asked needs them)." in out


def test_run_sweep_blanks_a_hallucinated_question(tmp_path):
    app = tmp_path / "packages/gp-webapp/app/dashboard"
    app.mkdir(parents=True)
    (app / "page.tsx").write_text("export default function P(){return null}")
    wl, sem = _questions_env(tmp_path)

    def fake_factory(_key):
        return _FakeClient(payload={"results": [
            {"id": "/dashboard", "is_gap": True, "rubric_rule": "route",
             "dashboard_question": "q", "rank": 3, "reason": "r",
             "answers_question": "invented"}]})

    new_state, *_ = ig.run_sweep(
        tmp_path, tmp_path / "none.yaml", tmp_path / "state.json", date(2026, 7, 20),
        api_key="sk-ant-x", model="m", client_factory=fake_factory,
        watchlist_path=wl, sem_dir=sem)
    assert new_state["/dashboard"]["answers_question"] == ""
    assert new_state["/dashboard"]["value"] == "low"


def test_nearby_event_refs_keeps_a_nested_registry_path_whole(tmp_path):
    d = tmp_path / "packages/gp-webapp/app/x"
    d.mkdir(parents=True)
    (d / "C.tsx").write_text("trackEvent(EVENTS.Outreach.Flow.StepViewed)\n")
    assert ig.nearby_event_refs(tmp_path, "packages/gp-webapp/app/x/C.tsx") == [
        "EVENTS.Outreach.Flow.StepViewed"]


def test_select_candidates_judges_fresh_gaps_before_standing_low_value_ones():
    # A low gap stays `new` so it can turn needed, but it must not hold the judge window
    # against surfaces that were never judged (the DATA-2539 silent-backlog failure).
    gaps = [{"id": "a", "surface_type": "wizard_stage"},
            {"id": "z", "surface_type": "wizard_stage"}]
    prior = {"a": {"disposition": "new", "value": "low"}}
    assert [g["id"] for g in ig.select_candidates(gaps, prior, limit=1)] == ["z"]


def test_prepend_log_keeps_only_the_newest_runs(tmp_path):
    p = tmp_path / "log.md"
    p.write_text("## 2026-07-06\n\nb\n\n## 2026-06-29\n\na\n\n## 2026-06-22\n\noldest\n")
    ig.prepend_log(p, "## 2026-07-13\n\nnewest\n", keep_runs=2)
    assert p.read_text() == "## 2026-07-13\n\nnewest\n\n## 2026-07-06\n\nb\n"


def test_prepend_log_default_bound(tmp_path):
    p = tmp_path / "log.md"
    p.write_text("".join(f"## 2026-01-{d:02d}\n\nrun\n\n" for d in range(20, 0, -1)))
    ig.prepend_log(p, "## 2026-02-01\n\nnewest\n")
    dated = [ln for ln in p.read_text().splitlines() if ln.startswith("## 2026-")]
    assert len(dated) == ig.LOG_KEEP_RUNS
    assert dated[0] == "## 2026-02-01"
