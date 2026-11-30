"""Tests for the governance console snapshot builder (DATA-2546)."""

import importlib.util
import json
from pathlib import Path

import pytest

import analytics_event_health as aeh
import governance_console_snapshot as gcs


def aeh_cause_labels():
    """Every cause key the monitor can emit, base form."""
    return set(aeh.CAUSE_LABELS)


def _record(**over):
    """A flagged record with every field the real report carries."""
    base = {
        "event_type": "E", "family": "f", "status": "dormant", "elevated": False,
        "on_watchlist": True, "okr": None, "event_count_30d": 0,
        "last_seen_date": "2026-08-01", "anomaly": None, "instrumented_pr": "",
        "call_site_count": None, "call_site_retired_date": None, "divergence": None,
        "gpmeta": {}, "has_description": True, "rank": 8, "watchlist_status": "tracked",
    }
    base.update(over)
    return base


# --- overview -----------------------------------------------------------------


def test_build_overview_carries_totals_status_and_areas():
    report = {
        "run_date": "2026-09-28",
        "total_events": 3,
        "status_counts": {"active": 2, "dormant": 1},
        "metadata_coverage": {
            "scored": 3, "with_description": 2,
            "elevated_missing": ["A"], "other_missing_count": 1,
        },
        "flagged": [], "records": [], "proposals": [], "anchor_alignment": [],
    }
    explorer = {
        "areas": [{"name": "Outreach", "total": 2, "counts": {"active": 2}},
                  {"name": "Profile", "total": 1, "counts": {"dormant": 1}}],
    }

    overview = gcs.build_overview(report, explorer)

    assert overview["totals"] == {"events": 3, "flagged": 0}
    assert overview["by_status"] == {"active": 2, "dormant": 1}
    assert [a["name"] for a in overview["by_area"]] == ["Outreach", "Profile"]
    assert overview["metadata_coverage"]["with_description"] == 2
    assert overview["metadata_coverage"]["described_pct"] == 67


def test_build_overview_tolerates_an_explorer_with_no_areas():
    report = {
        "total_events": 0, "status_counts": {}, "flagged": [],
        "metadata_coverage": {"scored": 0, "with_description": 0,
                              "elevated_missing": [], "other_missing_count": 0},
    }

    overview = gcs.build_overview(report, {})

    assert overview["by_area"] == []
    assert overview["metadata_coverage"]["described_pct"] == 0


# --- flags queue --------------------------------------------------------------


def test_build_flag_queue_groups_by_cause_and_keeps_the_digest_key():
    report = {"flagged": [
        _record(event_type="A", rank=2, status="dormant",
                call_site_count=0, call_site_retired_date="2026-09-01"),
        _record(event_type="B", rank=2, status="dormant",
                call_site_count=0, call_site_retired_date="2026-09-01"),
        _record(event_type="C", rank=7, status="instrumented_never_observed"),
    ], "dismissed_causes": {}}

    queue = gcs.build_flag_queue(report)

    assert [item["id"] for item in queue] == [
        "call_site_removed@2026-09-01", "never_observed"]
    assert queue[0]["count"] == 2
    assert queue[0]["events"] == ["A", "B"]
    assert queue[0]["label"] == "call sites removed on 2026-09-01"
    assert all(item["queue"] == "flags" for item in queue)


def test_build_flag_queue_leads_with_the_cause_holding_an_okr_break():
    """The digest posts an OKR break as its one red item every run; the console must not
    bury it under worse-ranked causes (2026-10-01: SMS Poll Sent sat tenth of twelve)."""
    report = {"flagged": [
        _record(event_type="A", rank=0, status="active", call_site_count=0),
        _record(event_type="B", rank=2, status="dormant",
                call_site_count=0, call_site_retired_date="2026-09-01"),
        _record(event_type="OKR", rank=6, elevated=True, okr="activated_serve_users"),
        _record(event_type="D", rank=6, elevated=True),
    ], "dismissed_causes": {}}
    queue = gcs.build_flag_queue(report)
    assert queue[0]["okr_break"] == ["OKR"]
    assert all(item["okr_break"] == [] for item in queue[1:])
    assert [item["rank"] for item in queue[1:]] == sorted(item["rank"] for item in queue[1:])


def test_build_flag_queue_marks_undismissable_causes():
    report = {"flagged": [
        _record(event_type="Counter", rank=0, status="active",
                call_site_count=0, event_count_30d=1471),
    ], "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert item["id"] == "counter_blind_spot"
    assert item["dismissable"] is False


def test_build_flag_queue_marks_a_dated_call_site_cause_dismissable():
    report = {"flagged": [
        _record(event_type="A", rank=2, status="dormant",
                call_site_count=0, call_site_retired_date="2026-09-01"),
    ], "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert item["id"] == "call_site_removed@2026-09-01"
    assert item["dismissable"] is True


def test_build_flag_queue_carries_an_existing_dismissal_rather_than_hiding_it():
    report = {"flagged": [
        _record(event_type="A", rank=7, status="instrumented_never_observed",
                dismissed_cause="Serve has not shipped yet"),
    ], "dismissed_causes": {"never_observed": "Serve has not shipped yet"}}

    [item] = gcs.build_flag_queue(report)

    assert item["dismissed"] == {"reason": "Serve has not shipped yet"}
    assert item["count"] == 1


def test_build_flag_queue_evidence_carries_what_a_ruling_needs():
    report = {"flagged": [
        _record(event_type="A", rank=1, status="orphaned_firing",
                event_count_30d=373, last_seen_date="2026-09-13",
                divergence="declared not-in-use but still firing"),
    ], "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert item["evidence"] == [{
        "event_type": "A", "status": "orphaned_firing", "event_count_30d": 373,
        "last_seen_date": "2026-09-13",
        "divergence": "declared not-in-use but still firing",
        "instrumented_pr": "", "okr": None, "elevated": False,
        "instrumented_date": None, "days_since_instrumented": None,
        "provenance": "not found in code", "removed_by_pr": None,
    }]
    assert item["proof_hint"] == ""


def test_proof_hint_names_each_removing_pr_once():
    omni = "https://github.com/thegoodparty/omni/pull/"
    evidence = [
        {"removed_by_pr": omni + "1640"}, {"removed_by_pr": omni + "1636"},
        {"removed_by_pr": omni + "1640"}, {"removed_by_pr": None},
        {"removed_by_pr": "https://github.com/thegoodparty/gp-webapp/pull/88"},
    ]
    assert gcs.removal_proof(evidence) == (
        "#1640, #1636, https://github.com/thegoodparty/gp-webapp/pull/88"
    )


# --- recommendations ----------------------------------------------------------


def test_stranded_call_sites_recommend_a_govern_write_not_an_investigation():
    report = {"flagged": [
        _record(event_type="A", rank=2, status="dormant",
                call_site_count=0, call_site_retired_date="2026-09-01"),
    ], "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert item["recommended"] == "govern"
    assert "Retiring them is the fix" in item["recommendation_reason"]


def test_orphaned_firing_recommends_looking_because_it_points_both_ways():
    report = {"flagged": [
        _record(event_type="A", rank=1, status="orphaned_firing",
                divergence="declared not-in-use but still firing"),
    ], "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert item["recommended"] == "investigate"


def test_the_judgment_causes_get_no_recommendation():
    report = {"flagged": [
        _record(event_type="A", rank=7, status="instrumented_never_observed"),
        _record(event_type="B", rank=8, status="dormant"),
        _record(event_type="C", rank=6, status="dormant", elevated=True),
    ], "dismissed_causes": {}}

    queue = gcs.build_flag_queue(report)

    assert [item["recommended"] for item in queue] == ["", "", ""]


def test_an_undismissable_cause_is_not_offered_the_dismiss_verb():
    report = {"flagged": [
        _record(event_type="Counter", rank=0, status="active",
                call_site_count=0, event_count_30d=1471),
    ], "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert "dismiss" not in item["verbs"]
    assert set(item["verbs"]) == {"govern", "ticket", "investigate"}
    assert item["recommended"] == "ticket"


# --- event cards --------------------------------------------------------------


def _explorer_event(event_type, **over):
    base = {
        "event_type": event_type, "display_name": event_type, "area": "A",
        "description": "d", "status": "active", "fires_on": "somewhere",
        "url": "", "fires_on_source": "", "anchor_confidence": "",
        "anchor_flag_reason": "", "count_30d": 5, "count_total": 50,
        "last_seen": "2026-09-20", "first_seen": "2026-01-01", "series": [1, 2],
        "tags": [], "okr": "", "supersession": "", "declared_intent": "",
        "watchlist_status": "", "questions": [], "used_by": [],
        "provenance": {"instrumented_date": "2026-01-01"},
        "internal_only": "must not travel",
    }
    base.update(over)
    return base


def test_queue_event_types_collects_flag_members_and_proposed_events():
    queues = [
        {"queue": "flags", "items": [{"id": "c", "events": ["A", "B"]}]},
        {"queue": "proposals", "items": [{"id": "C"}]},
        {"queue": "gaps", "items": [{"id": "some/path#form"}]},
    ]

    assert gcs.queue_event_types(queues) == {"A", "B", "C"}


def test_build_event_cards_carries_only_the_events_under_a_decision():
    """The whole catalog would be most of a megabyte of page nobody opens."""
    explorer = {"events": [_explorer_event("A"), _explorer_event("Unrelated")]}

    cards = gcs.build_event_cards(explorer, {"A"})

    assert set(cards) == {"A"}
    assert "internal_only" not in cards["A"]
    assert cards["A"]["description"] == "d"


def test_an_event_the_catalog_never_saw_simply_has_no_card():
    """Normal for anything declared in Govern and never observed, which is a third of
    the flagged set. The page falls back to the evidence row it already shows."""
    explorer = {"events": [_explorer_event("A")]}

    cards = gcs.build_event_cards(explorer, {"A", "NeverArrived"})

    assert set(cards) == {"A"}


def test_a_card_carries_the_call_site_pair_not_just_the_name_dates():
    """Without it the card argues with the queue that opened it.

    `retired_date` is set only when the event's NAME has gone from the tree; the call
    site count is what still CALLS that name. An event under "call sites removed" has a
    surviving constant and no caller, and a card showing only the first half reads as a
    flat contradiction. Live case on 2026-09-28:
    `Onboarding V2 - Strategic Landscape Displayed`.
    """
    explorer = {"events": [_explorer_event("A")]}
    code = {"A": {"call_site_count": 0, "call_site_retired_date": "2026-09-01"}}

    cards = gcs.build_event_cards(explorer, {"A"}, code)

    assert cards["A"]["call_site_count"] == 0
    assert cards["A"]["call_site_retired_date"] == "2026-09-01"


def test_an_unresolvable_key_path_stays_null_on_the_card_never_zero():
    """Null means the walk found no key path; zero means it found one with no callers.

    Collapsing them would put "nothing calls this" on an event nobody ever measured.
    """
    explorer = {"events": [_explorer_event("A")]}
    code = {"A": {"call_site_count": None, "call_site_retired_date": ""}}

    cards = gcs.build_event_cards(explorer, {"A"}, code)

    assert cards["A"]["call_site_count"] is None
    assert cards["A"]["call_site_retired_date"] is None


def test_the_call_site_count_reaches_the_page_as_a_number():
    """The CSV hands back strings, and the page compares this one against 0.

    `"0" === 0` is false and `"1" > 0` is true by coercion, so a string count worked by
    luck in one direction and silently failed in the other.
    """
    explorer = {"events": [_explorer_event("A"), _explorer_event("B"),
                           _explorer_event("C")]}
    code = {
        "A": {"call_site_count": "0"},
        "B": {"call_site_count": "3"},
        "C": {"call_site_count": ""},
    }

    cards = gcs.build_event_cards(explorer, {"A", "B", "C"}, code)

    assert cards["A"]["call_site_count"] == 0
    assert cards["B"]["call_site_count"] == 3
    assert cards["C"]["call_site_count"] is None


def test_the_snapshot_carries_cards_for_its_own_queues():
    report = _min_report(flagged=[_record(event_type="A")])
    explorer = {"events": [_explorer_event("A"), _explorer_event("B")],
                "series_weeks": ["2026-09-14"]}

    snapshot = gcs.build_snapshot(report, {}, explorer, None)

    assert set(snapshot["event_cards"]) == {"A"}
    assert snapshot["series_weeks"] == ["2026-09-14"]


# --- what a verb does ---------------------------------------------------------


def test_every_verb_on_every_queue_says_what_it_does():
    """A verb with no effect line is a button whose consequence is unreadable."""
    verbs = {
        "flags": set(gcs.FLAG_VERBS) | {"unwatch"},
        "gaps": set(gcs.GAP_VERBS),
        "proposals": set(gcs.PROPOSAL_VERBS) | set(gcs.REMOVAL_VERBS),
        "alignment": set(gcs.ALIGNMENT_VERBS),
        "labels": set(gcs.LABEL_VERBS),
    }

    for queue, expected in verbs.items():
        # A key with a colon is a variant of a verb, not a verb: `govern:correction` is
        # what `govern` reads as once the operator declares it is not a retirement.
        plain = {k for k in gcs.VERB_EFFECTS[queue] if ":" not in k}
        assert plain == expected, queue


def test_a_govern_correction_is_not_described_as_a_retirement():
    retire = gcs.VERB_EFFECTS["flags"]["govern"]
    correct = gcs.VERB_EFFECTS["flags"]["govern:correction"]

    assert "dead" in retire
    assert "dead" not in correct
    assert "Nothing is retired" in correct


def test_a_permanent_verb_says_that_it_is_permanent():
    """Permanence is the property that decides how carefully a row is worth reading."""
    for queue, effects in gcs.VERB_EFFECTS.items():
        if queue == "surface":
            # Not forever like the other three: a relabel dismissal is read back
            # against the same signal, so it clears on its own once the event's code
            # actually moves again. Its sentence says so instead of claiming permanence.
            continue
        assert "no expiry" in effects["dismiss"] or "Permanent" in effects["dismiss"], (
            f"{queue} dismiss does not say it is permanent"
        )


def test_the_snapshot_carries_the_effects_once_not_per_item():
    report = _min_report(flagged=[_record(event_type="A")])

    snapshot = gcs.build_snapshot(report, {}, {}, None)

    assert snapshot["verb_effects"] == gcs.VERB_EFFECTS
    assert "verb_effects" not in snapshot["queues"][0]["items"][0]


# --- signal caveats -----------------------------------------------------------


def test_the_counter_canary_carries_its_blind_spot_and_how_to_check():
    """The worked example: the row that cost forty minutes on the first real run."""
    report = {"flagged": [
        _record(event_type="Counter", rank=0, status="active",
                call_site_count=0, event_count_30d=1471),
    ], "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)
    caveat = item["caveat"]

    assert "nothing in the code sends it" in caveat["means"]
    assert "really was deleted" in caveat["wrong"]
    assert "removal date" in caveat["check"]
    assert "count_call_sites" in caveat["names"]


PROSE_FIELDS = ("measured", "means", "wrong", "check")


def test_no_internal_name_leaks_into_the_prose():
    """The prose is for someone who has never worked on the pipeline.

    Every column, function and ticket belongs in `names`, which the page renders as its
    own line. A caveat only its author can read has not been written down -- which is
    the whole reason these exist.
    """
    jargon = (
        "_", "()", "instrumentation_gaps", "sem_", ".py", ".yaml",
        "DATA-21", "DATA-24", "DATA-25",
    )
    caveats = list(gcs.CAUSE_CAVEATS.items()) + list(gcs.QUEUE_CAVEATS.items())

    for name, caveat in caveats:
        for field in PROSE_FIELDS:
            text = caveat[field] or ""
            for token in jargon:
                assert token not in text, f"{name}.{field} leaks {token!r}: {text}"


def test_no_internal_name_leaks_into_a_suggestion_either():
    """The suggestion sits directly under the caveat, so it is held to the same bar.

    A row that explains itself plainly and then justifies its suggestion in our own
    vocabulary reads worse than one that does neither.
    """
    reasons = [why for _, why in gcs.FLAG_RECOMMENDATIONS.values()]
    reasons += [why for _, why in gcs.ALIGNMENT_RECOMMENDATIONS.values()]

    for why in reasons:
        for token in ("_", "()", ".py", ".yaml"):
            assert token not in why, f"suggestion leaks {token!r}: {why}"


def test_no_caveat_renders_a_literal_double_hyphen():
    """The page shows this prose verbatim, and `--` reads as a typo on screen."""
    caveats = list(gcs.CAUSE_CAVEATS.items()) + list(gcs.QUEUE_CAVEATS.items())

    for name, caveat in caveats:
        for field in PROSE_FIELDS:
            assert "--" not in (caveat[field] or ""), f"{name}.{field}"


def test_every_caveat_says_what_was_measured_and_what_it_means():
    caveats = list(gcs.CAUSE_CAVEATS.items()) + list(gcs.QUEUE_CAVEATS.items())

    for name, caveat in caveats:
        assert caveat["measured"], name
        assert caveat["means"], name
        assert caveat["names"], name


def test_a_dated_call_site_cause_carries_the_same_caveat_as_an_undated_one():
    """The qualifier separates two decisions, not two signals."""
    report = {"flagged": [
        _record(event_type="A", rank=2, status="dormant",
                call_site_count=0, call_site_retired_date="2026-09-01"),
        _record(event_type="B", rank=2, status="dormant",
                call_site_count=0, call_site_retired_date="2026-07-14"),
    ], "dismissed_causes": {}}

    first, second = gcs.build_flag_queue(report)

    assert first["id"] != second["id"]
    assert first["caveat"] == second["caveat"] == gcs.CAUSE_CAVEATS["call_site_removed"]


def test_every_cause_the_monitor_can_raise_has_a_caveat():
    """A row with no caveat is a row whose signal has to be re-derived by hand."""
    missing = set(aeh_cause_labels()) - set(gcs.CAUSE_CAVEATS)

    assert not missing, f"no signal caveat for {sorted(missing)}"


def test_a_known_problem_always_comes_with_a_way_to_check():
    """A warning with no way to act on it just makes the reader anxious."""
    for cause, caveat in gcs.CAUSE_CAVEATS.items():
        if caveat["wrong"]:
            assert caveat["check"], f"{cause} says it can be wrong and not how to tell"


def test_the_proposal_queue_says_its_signal_is_clean():
    """The absence of a residual is the load-bearing half: it says stop looking."""
    report = {"proposals": [{"event_type": "A", "family": "f",
                             "first_seen_date": "2026-09-01"}]}

    [item] = gcs.build_proposal_queue(report)

    assert item["caveat"]["wrong"] is None


def test_the_gap_queue_carries_the_blind_backend_detectors():
    gaps = {"a#b": {"id": "a#b", "disposition": "new", "rank": 0,
                    "dashboard_question": "q", "location": "a", "surface_type": "b",
                    "judge_reason": "r", "reason": ""}}

    [item] = gcs.build_gap_queue(gaps)

    assert "weak evidence, not proof" in item["caveat"]["check"]


def test_the_alignment_queue_carries_the_unqualified_leg_trap():
    report = {"anchor_alignment": [
        {"key": "m", "metric": "m", "case": 2, "summary": "s"},
    ]}

    [item] = gcs.build_alignment_queue(report)

    assert "one slice of a busy event" in item["caveat"]["wrong"]


def test_gap_verbs_are_not_the_stored_dispositions_and_must_be_mapped():
    """The reviewer's word and the storage value differ, and the gap is silent.

    `apply_seed_dispositions` validates against {new, open, accepted, dismissed} and
    skips anything else with a stderr warning only. So a handoff applied without the
    accept->accepted / dismiss->dismissed / defer->open mapping loses every Queue A
    ruling quietly. This test exists so that stays visible if either side moves.
    """
    import instrumentation_gaps as ig

    assert set(gcs.GAP_VERBS) == {"accept", "dismiss", "defer"}
    assert not set(gcs.GAP_VERBS) & ig._VALID_DISPOSITIONS


def test_a_gap_row_offers_the_three_verbs_and_the_judge_reason():
    gaps = {"a#b": {"id": "a#b", "disposition": "new", "rank": 0,
                    "dashboard_question": "q", "location": "a", "surface_type": "b",
                    "judge_reason": "submit handler with no track call", "reason": ""}}

    [item] = gcs.build_gap_queue(gaps)

    assert set(item["verbs"]) == {"accept", "dismiss", "defer"}
    assert item["recommended"] == "accept"
    assert item["recommendation_reason"] == "submit handler with no track call"


def test_a_prior_ruling_overrides_the_judge_and_says_so():
    gaps = {"a#b": {
        "id": "a#b", "disposition": "new", "rank": 0, "dashboard_question": "q",
        "location": "a", "surface_type": "b", "judge_reason": "j", "reason": "",
        "prior_ruling": {"id": "a#old", "disposition": "dismissed",
                         "reason": "belongs in Grafana", "ruled_on": "2026-08-06"},
    }}

    [item] = gcs.build_gap_queue(gaps)

    assert item["recommended"] == "dismiss"
    assert "2026-08-06" in item["recommendation_reason"]
    assert "belongs in Grafana" in item["recommendation_reason"]


def test_alignment_case_1_is_omnis_to_fix_and_cannot_be_dismissed():
    report = {"anchor_alignment": [
        {"key": "k", "case": 1, "metric": "win_activated_users", "summary": "s"},
    ]}

    [item] = gcs.build_alignment_queue(report)

    assert item["recommended"] == "fix_omni"
    assert "dismiss" not in item["verbs"]


def test_alignment_case_2_drafts_upstream_rather_than_editing_here():
    report = {"anchor_alignment": [
        {"key": "k", "case": 2, "metric": "win_activated_users", "summary": "s"},
    ]}

    [item] = gcs.build_alignment_queue(report)

    assert item["recommended"] == "draft_upstream"
    assert "dismiss" in item["verbs"]


# --- provenance + elevation evidence ------------------------------------------


def test_provenance_state_distinguishes_the_four_walk_outcomes():
    assert gcs.provenance_state({
        "instrumented_commit": "abc", "instrumented_pr": "12",
        "instrumented_date": "2026-09-01"}) == "full"
    # Pre-monorepo: the walk found the commit, but its (#123) does not resolve in omni.
    assert gcs.provenance_state({
        "instrumented_commit": "abc", "instrumented_pr": "",
        "instrumented_date": "2026-09-01"}) == "commit only"
    # Written by the instrument-analytics-event skill, not yet verified by the walk.
    assert gcs.provenance_state({
        "instrumented_commit": "", "instrumented_pr": "12",
        "instrumented_date": "2026-09-01"}) == "provisional"
    # The pickaxe never found the literal: a runtime-built name, or a backend event.
    assert gcs.provenance_state({
        "instrumented_commit": "", "instrumented_pr": "",
        "instrumented_date": ""}) == "not found in code"
    assert gcs.provenance_state(None) == "not found in code"


def test_evidence_carries_when_it_was_instrumented_and_how_long_ago():
    report = {
        "run_date": "2026-09-28",
        "flagged": [_record(event_type="A", rank=7,
                            status="instrumented_never_observed")],
        "dismissed_causes": {},
    }
    code = {"A": {"instrumented_commit": "abc", "instrumented_pr": "2002",
                  "instrumented_date": "2026-09-25"}}

    [item] = gcs.build_flag_queue(report, code)

    [row] = item["evidence"]
    assert row["instrumented_date"] == "2026-09-25"
    assert row["days_since_instrumented"] == 3
    assert row["provenance"] == "full"


def test_days_since_is_none_when_nothing_knows_the_date():
    report = {
        "run_date": "2026-09-28",
        "flagged": [_record(event_type="A", rank=7,
                            status="instrumented_never_observed")],
        "dismissed_causes": {},
    }

    [item] = gcs.build_flag_queue(report, {})

    [row] = item["evidence"]
    assert row["instrumented_date"] is None
    assert row["days_since_instrumented"] is None
    assert row["provenance"] == "not found in code"


def test_a_never_fired_cause_explains_why_none_of_it_is_elevated():
    report = {
        "run_date": "2026-09-28",
        "flagged": [_record(event_type="A", rank=7, family=None,
                            status="instrumented_never_observed")],
        "dismissed_causes": {},
    }

    [item] = gcs.build_flag_queue(report, {})

    assert "never fired" in item["elevated_note"]


def test_a_partly_elevated_cause_says_how_many_and_why():
    report = {
        "run_date": "2026-09-28",
        "flagged": [
            _record(event_type="A", rank=2, family="win_onboarding", elevated=True,
                    call_site_count=0, call_site_retired_date="2026-09-01"),
            _record(event_type="B", rank=2, family="win_outreach", elevated=False,
                    call_site_count=0, call_site_retired_date="2026-09-01"),
        ],
        "dismissed_causes": {},
    }

    [item] = gcs.build_flag_queue(report, {})

    assert item["elevated_note"].startswith("1 of 2")


def test_evidence_puts_the_oldest_first_and_the_undated_last():
    report = {
        "run_date": "2026-09-28",
        "flagged": [
            _record(event_type="fresh", rank=7,
                    status="instrumented_never_observed"),
            _record(event_type="undated", rank=7,
                    status="instrumented_never_observed"),
            _record(event_type="ancient", rank=7,
                    status="instrumented_never_observed"),
        ],
        "dismissed_causes": {},
    }
    code = {
        "fresh": {"instrumented_commit": "a", "instrumented_pr": "1",
                  "instrumented_date": "2026-09-25"},
        "ancient": {"instrumented_commit": "b", "instrumented_pr": "2",
                    "instrumented_date": "2026-06-28"},
    }

    [item] = gcs.build_flag_queue(report, code)

    assert [r["event_type"] for r in item["evidence"]] == [
        "ancient", "fresh", "undated"]


# --- changes ------------------------------------------------------------------


def test_build_changes_treats_a_first_run_as_all_new():
    report = {"flagged": [_record(event_type="A", status="dormant")]}

    changes = gcs.build_changes(report, None)

    assert changes == {"new": ["A"], "resolved": [], "still_open": [], "escalated": []}


def test_build_changes_reads_the_previous_snapshot_as_its_own_prior_state():
    previous = {"prior_flagged": {"A": "dormant", "B": "dormant", "D": "dormant"}}
    report = {"flagged": [
        _record(event_type="A", status="dormant"),
        _record(event_type="B", status="orphaned_firing"),
        _record(event_type="C", status="dormant"),
    ]}

    changes = gcs.build_changes(report, previous)

    assert changes["still_open"] == ["A"]
    assert changes["escalated"] == ["B"]
    assert changes["new"] == ["C"]
    assert changes["resolved"] == ["D"]


def test_current_flagged_map_maps_event_type_to_status():
    report = {"flagged": [
        _record(event_type="A", status="dormant"),
        _record(event_type="B", status="active"),
    ]}

    assert gcs.current_flagged_map(report) == {"A": "dormant", "B": "active"}


# --- the other three queues ---------------------------------------------------


def test_build_gap_queue_returns_only_untriaged_rows_worst_rank_first():
    gaps = {
        "a.tsx#form_submit": {
            "id": "a.tsx#form_submit", "disposition": "new", "rank": 1,
            "dashboard_question": "Do people finish this form?",
            "location": "a.tsx", "surface_type": "form_submit",
            "judge_reason": "submit handler with no track call", "reason": "",
        },
        "b.tsx#wizard_stage": {
            "id": "b.tsx#wizard_stage", "disposition": "new", "rank": 0,
            "dashboard_question": "Where do people drop out?",
            "location": "b.tsx", "surface_type": "wizard_stage",
            "judge_reason": "multi-step flow, no step events", "reason": "",
        },
        "c.tsx#form_submit": {
            "id": "c.tsx#form_submit", "disposition": "dismissed", "rank": 1,
            "dashboard_question": "q", "location": "c.tsx",
            "surface_type": "form_submit", "judge_reason": "j",
            "reason": "belongs in Grafana",
        },
    }

    queue = gcs.build_gap_queue(gaps)

    assert [item["id"] for item in queue] == ["b.tsx#wizard_stage", "a.tsx#form_submit"]
    assert queue[0]["queue"] == "gaps"
    assert queue[0]["label"] == "Where do people drop out?"
    assert queue[0]["dismissable"] is True
    assert queue[0]["count"] == 1


def test_build_proposal_queue_one_row_per_proposed_event():
    report = {"proposals": [
        {"event_type": "Robocall - Hold Failed", "family": "win_voter_outreach",
         "first_seen_date": "2026-09-26"},
    ]}

    [item] = gcs.build_proposal_queue(report)

    assert item["id"] == "Robocall - Hold Failed"
    assert item["queue"] == "proposals"
    assert item["dismissable"] is True


def test_build_alignment_queue_is_empty_when_there_are_no_findings():
    assert gcs.build_alignment_queue({"anchor_alignment": []}) == []


def test_build_alignment_queue_refuses_to_offer_dismissal_on_a_case_1_finding():
    report = {"anchor_alignment": [
        {"key": "win_activated_users:Door Knocking - List Created", "case": 1,
         "metric": "win_activated_users", "summary": "omni is behind the declaration"},
    ]}

    [item] = gcs.build_alignment_queue(report)

    assert item["dismissable"] is False


# --- the whole snapshot -------------------------------------------------------


def _min_report(**over):
    base = {
        "run_date": "2026-09-28", "total_events": 0, "status_counts": {},
        "flagged": [], "proposals": [], "anchor_alignment": [],
        "metadata_coverage": {"scored": 0, "with_description": 0,
                              "elevated_missing": [], "other_missing_count": 0},
    }
    base.update(over)
    return base


def test_build_snapshot_refuses_a_report_that_predates_the_gaps_state():
    report = _min_report(run_date="2026-09-21")
    gaps = {"a#b": {"id": "a#b", "disposition": "new", "rank": 0,
                    "dashboard_question": "q", "location": "a",
                    "surface_type": "b", "judge_reason": "j", "reason": "",
                    "last_seen": "2026-09-28"}}

    try:
        gcs.build_snapshot(report, gaps, {}, None)
    except gcs.StaleReport as exc:
        assert "2026-09-21" in str(exc)
    else:
        raise AssertionError("expected StaleReport")


def test_build_snapshot_stamps_its_own_prior_flagged_for_the_next_run():
    report = _min_report(
        total_events=1, status_counts={"dormant": 1},
        flagged=[_record(event_type="A", status="dormant")],
        metadata_coverage={"scored": 1, "with_description": 1,
                           "elevated_missing": [], "other_missing_count": 0},
    )

    snapshot = gcs.build_snapshot(report, {}, {}, None)

    assert snapshot["prior_flagged"] == {"A": "dormant"}
    assert snapshot["run_date"] == "2026-09-28"
    assert [q["queue"] for q in snapshot["queues"]] == [
        "flags", "gaps", "proposals", "alignment", "surface", "labels"]


def test_build_snapshot_counts_open_decisions_across_every_queue():
    report = _min_report(
        flagged=[_record(event_type="A", rank=7,
                         status="instrumented_never_observed")],
        proposals=[{"event_type": "P", "family": "f",
                    "first_seen_date": "2026-09-26"}],
    )
    gaps = {"a#b": {"id": "a#b", "disposition": "new", "rank": 0,
                    "dashboard_question": "q", "location": "a",
                    "surface_type": "b", "judge_reason": "j", "reason": ""}}

    snapshot = gcs.build_snapshot(report, gaps, {}, None)

    assert snapshot["overview"]["totals"]["open_decisions"] == 3


# --- page payload -------------------------------------------------------------

# The page builder is deliberately dependency-free (the republish routine runs it with a
# bare interpreter), so it lives outside this package and is loaded by path.
_BUILD = importlib.util.spec_from_file_location(
    "governance_console_build",
    Path(__file__).resolve().parents[2] / "surfaces/governance-console/build.py",
)
console_build = importlib.util.module_from_spec(_BUILD)
_BUILD.loader.exec_module(console_build)


def test_inline_payload_cannot_close_the_script_block():
    payload = console_build.inline_payload({"reason": "see </script> in the template"})

    assert "</script>" not in payload
    assert "<\\/script>" in payload


def test_inline_payload_round_trips_through_the_browser_unescape():
    doc = {"label": "a </div> and a — dash", "n": 3}

    payload = console_build.inline_payload(doc)

    assert json.loads(payload.replace("<\\/", "</")) == doc


# --- main() -------------------------------------------------------------------
#
# The scheduled workflow calls main(), not build_snapshot(). Every other test here
# reaches under it, so the --code wiring could be dropped from main() and stay green.


def _write(path: Path, doc) -> Path:
    path.write_text(json.dumps(doc) if not isinstance(doc, str) else doc)
    return path


def test_main_wires_the_code_axis_into_the_written_snapshot(tmp_path):
    report = _write(tmp_path / "report.json", {
        "run_date": "2026-09-28", "total_events": 1,
        "status_counts": {"dormant": 1},
        "metadata_coverage": {"scored": 1, "with_description": 1,
                              "elevated_missing": [], "other_missing_count": 0},
        "flagged": [_record(event_type="E", rank=2, status="dormant",
                            call_site_count=0, call_site_retired_date="2026-09-01")],
        "records": [], "proposals": [], "anchor_alignment": [], "dismissed_causes": {},
    })
    gaps = _write(tmp_path / "gaps.json", {})
    explorer = _write(tmp_path / "explorer.json", {
        "series_weeks": ["2026-09-14"], "areas": [],
        "events": [{"event_type": "E", "display_name": "E", "status": "dormant",
                    "count_30d": 0, "series": [0], "provenance": {}}],
    })
    code = _write(tmp_path / "code.csv",
                  "event_type,call_site_count,call_site_retired_date\nE,0,2026-09-01\n")
    out = tmp_path / "out" / "governance-console.json"

    rc = gcs.main(["--report", str(report), "--gaps", str(gaps), "--explorer", str(explorer),
                   "--code", str(code), "--drift", str(tmp_path / "no-drift.json"),
                   "-o", str(out)])

    assert rc == 0
    snapshot = json.loads(out.read_text())
    assert snapshot["event_cards"]["E"]["call_site_count"] == 0
    assert snapshot["event_cards"]["E"]["call_site_retired_date"] == "2026-09-01"
    assert snapshot["series_weeks"] == ["2026-09-14"]


def test_main_refuses_a_missing_input(tmp_path, capsys):
    rc = gcs.main(["--report", str(tmp_path / "nope.json"), "-o", str(tmp_path / "o.json")])

    assert rc == 1
    assert "missing input" in capsys.readouterr().err


def test_no_flag_sentence_promises_a_silence_the_pipeline_cannot_write():
    """Only a cause-level dismissal silences anything. A ticket, or any ruling on events
    picked out of a cause, is raised again next run, and its sentence must say so."""
    flags = gcs.VERB_EFFECTS["flags"]

    assert "stop" not in flags["ticket"].lower()
    for verdict in ("dismiss:event", "ticket:event"):
        assert "raised again next run" in flags[verdict], verdict
        assert "no expiry" not in flags[verdict] and "Permanent" not in flags[verdict]


# --- the surface queue ---------------------------------------------------------

DRIFT = {"rows": {
    "Profile - Running Against: Click Save": {
        "verdict": "moved", "confidence": "high", "claimed": "Profile", "areas": ["Additional Questions"],
        "live_routes": ["/dashboard/questions"], "removal_commit": "93cb4a414 2026-06-19",
        "signal": {"attributed": 15, "coverage": 0.75, "agreement": 0.93}, "okr": False,
        "proposed_surface": "additional-questions", "proposed_display_name": "Additional Questions - Running Against: Click Save",
        "proposed_fires_on": "Additional Questions (/dashboard/questions)", "disposition": "new", "source": "detector"},
    "Contacts - Segment Created": {
        "verdict": "stale_area_name", "confidence": "proposed", "claimed": "Contacts", "areas": ["Voter Data"],
        "live_routes": ["/dashboard/contacts"], "removal_commit": None, "signal": None, "okr": False,
        "proposed_surface": "voter-data", "proposed_display_name": "Voter Data - Segment Created",
        "proposed_fires_on": "Voter Data (/dashboard/contacts)", "disposition": "open", "source": "detector"},
    "Settled - X": {"verdict": "moved", "disposition": "applied"},
    "Accepted - Y": {"verdict": "relabel", "disposition": "accepted", "source": "relabels"},
}}


def test_surface_queue_lists_only_open_rows_and_prechecks_high_confidence():
    items = gcs.build_surface_queue(DRIFT)
    assert [i["id"] for i in items] == ["Contacts - Segment Created", "Profile - Running Against: Click Save"]
    by_id = {i["id"]: i for i in items}
    assert by_id["Profile - Running Against: Click Save"]["recommended"] == "accept"
    assert by_id["Contacts - Segment Created"]["recommended"] == ""
    assert all(i["queue"] == "surface" and i["verbs"] == gcs.SURFACE_VERBS for i in items)
    item = by_id["Profile - Running Against: Click Save"]
    assert item["relabel"]["proposed"]["surface"] == "additional-questions"
    assert item["relabel"]["proposed"]["display_name"] == "Additional Questions - Running Against: Click Save"
    assert item["relabel"]["now"]["claimed"] == "Profile"
    assert item["evidence"][0]["removal_commit"] == "93cb4a414 2026-06-19"
    assert "proposed_surface" not in item["evidence"][0]


def test_surface_verbs_all_have_effects_and_rows_get_event_cards():
    assert set(gcs.SURFACE_VERBS) <= set(gcs.VERB_EFFECTS["surface"])
    queues = [{"queue": "surface", "items": gcs.build_surface_queue(DRIFT)}]
    assert "Profile - Running Against: Click Save" in gcs.queue_event_types(queues)


def test_build_snapshot_without_drift_still_has_an_empty_surface_queue():
    report = {"run_date": "2026-10-02", "flagged": [], "status_counts": {}}
    snap = gcs.build_snapshot(report, {}, {"events": [], "areas": []}, None, {})
    assert {"queue": "surface", "items": []} in snap["queues"]


def test_surface_queue_shows_the_slug_options_and_uses_us_spelling():
    drift = {"rows": {"Settings - Personal Info: Click Upload": {
        "verdict": "moved", "confidence": "proposed", "claimed": "Settings", "areas": ["Profile"],
        "proposed_surface": "profile", "surface_options": ["my-profile", "profile"], "disposition": "new"}}}
    [item] = gcs.build_surface_queue(drift)
    assert item["relabel"]["proposed"]["surface_options"] == ["my-profile", "profile"]
    assert item["label"] == "Settings - Personal Info: Click Upload: labeled Settings, fires from Profile"


def test_a_multi_area_row_has_no_proposal_and_one_option_per_area():
    options = [{"area": "Your Story", "surface": "your-story", "display_name": "Your Story - Rewrite Accepted",
                "fires_on": "Your Story (/dashboard/campaign-story)", "url": "/dashboard/campaign-story"},
               {"area": "Candidate Onboarding", "surface": "candidate-onboarding",
                "display_name": "Candidate Onboarding - Rewrite Accepted",
                "fires_on": "Candidate Onboarding (/onboarding/office-selection)", "url": ""}]
    drift = {"rows": {"Campaign Story - Rewrite Accepted": {
        "verdict": "stale_area_name", "confidence": "proposed", "claimed": "Campaign Story",
        "claimed_kind": "prefix", "areas": ["Your Story", "Candidate Onboarding"], "proposed_surface": "",
        "display_name": "Campaign Story - Rewrite Accepted", "area_options": options, "disposition": "new"}}}
    [item] = gcs.build_surface_queue(drift)
    assert item["relabel"]["proposed"] is None
    assert item["relabel"]["options"] == options
    assert item["relabel"]["now"] == {"display_name": "Campaign Story - Rewrite Accepted",
                                      "claimed": "Campaign Story", "claimed_kind": "prefix"}


# --- watchlist cost (DATA-2676) -------------------------------------------------


def test_removal_proposals_join_the_proposal_queue_with_their_own_verbs():
    report = {"removal_proposals": [
        {"event_type": "Old", "reason": "retired", "retired_date": "2026-07-13"}]}

    [item] = gcs.build_proposal_queue(report)

    assert item["id"] == "remove:Old"
    assert item["label"] == "Remove from watchlist: Old"
    assert set(item["verbs"]) == {"remove", "keep", "defer"}
    assert item["recommended"] == "remove"
    assert item["evidence"] == [{"retired_date": "2026-07-13"}]
    effects = gcs.VERB_EFFECTS["proposals"]
    assert effects["remove"] and effects["keep"]


def test_a_report_without_removals_still_builds():
    assert gcs.build_proposal_queue({}) == []


def test_a_dormant_cause_with_a_watched_member_offers_unwatch():
    report = {"flagged": [_record(event_type="W", rank=6, elevated=True)],
              "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert item["id"] == "dormant_elevated"
    assert "unwatch" in item["verbs"]
    assert gcs.VERB_EFFECTS["flags"]["unwatch"]


def test_unwatch_is_not_offered_when_no_member_is_watched():
    report = {"flagged": [_record(event_type="W", rank=6, elevated=True, on_watchlist=False)],
              "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert "unwatch" not in item["verbs"]


def test_unwatch_is_not_offered_on_a_non_dormant_cause():
    report = {"flagged": [_record(event_type="A", rank=2, call_site_count=0,
                                  call_site_retired_date="2026-09-01")],
              "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert "unwatch" not in item["verbs"]


def test_a_low_value_gap_gets_no_recommendation_so_it_stays_rejudged():
    # defer writes `open`, and select_candidates never re-judges an open gap, so a
    # deferred low-value gap could never turn needed once someone asks its question.
    verdict, why = gcs.recommend_gap({"value": "low", "judge_reason": "r"})
    assert verdict == ""
    assert why == ("No question anyone asked needs this event yet. Leave it unruled and "
                   "it is judged again next run.")


def test_a_gap_without_a_value_keeps_accept():
    assert gcs.recommend_gap({"judge_reason": "r"})[0] == "accept"


def test_unwatch_is_not_offered_for_a_qualified_okr_legs_base_event():
    report = {"flagged": [_record(event_type="W", rank=6, elevated=True, okr_base=True)],
              "dismissed_causes": {}}

    [item] = gcs.build_flag_queue(report)

    assert "unwatch" not in item["verbs"]


def test_a_removal_items_event_gets_a_card():
    queues = [{"queue": "proposals", "items": gcs.build_proposal_queue({"removal_proposals": [
        {"event_type": "Old", "reason": "retired", "retired_date": "2026-07-13"}]})}]
    assert gcs.queue_event_types(queues) == {"Old"}


def test_every_removal_evidence_key_has_a_column_label():
    import re

    template = (Path(gcs.__file__).parent.parent.parent / "surfaces" / "governance-console"
                / "template.html").read_text()
    block = template.split("const EVIDENCE_LABELS = {", 1)[1].split("}", 1)[0]
    labelled = set(re.findall(r"^\s*(\w+):", block, re.M))
    [item] = gcs.build_proposal_queue({"removal_proposals": [
        {"event_type": "Old", "reason": "retired", "retired_date": "2026-07-13"}]})
    assert set(item["evidence"][0]) <= labelled


# --- the labels queue (Queue E) -------------------------------------------------

LABEL_FINDINGS = [
    {"event_type": "Poll - Shared", "kind": "product_label_conflict", "family": "serve",
     "first_seen_date": "2026-03-02"},
    {"event_type": "New - Thing Clicked", "kind": "no_product_label", "family": "other",
     "first_seen_date": "2026-11-20"},
]

TEMPLATE = Path(__file__).resolve().parents[2] / "surfaces/governance-console/template.html"


def test_label_queue_reads_the_same_findings_the_digest_prints_in_order():
    items = gcs.build_label_queue({"label_findings": LABEL_FINDINGS})

    assert [i["id"] for i in items] == ["Poll - Shared", "New - Thing Clicked"]
    assert all(i["queue"] == "labels" and i["events"] == [i["id"]] for i in items)


def test_a_missing_label_is_offered_label_and_a_conflict_fix_never_both():
    conflict, missing = gcs.build_label_queue({"label_findings": LABEL_FINDINGS})

    assert set(conflict["verbs"]) == {"fix", "dismiss"}
    assert conflict["recommended"] == "fix"
    assert set(missing["verbs"]) == {"label", "dismiss"}
    assert missing["recommended"] == "label"


TRIAGE_SKILL = Path(__file__).resolve().parents[4] / ".claude/skills/triage-instrumentation-gaps"


def test_label_verbs_are_the_triage_skills_queue_e_verbs():
    skill = (TRIAGE_SKILL / "queue-d-e-labels.md").read_text()
    queue_e = skill.split("## Queue E: product labels", 1)[1].split("\n## ", 1)[0]
    for verb in gcs.LABEL_VERBS:
        assert f"| `{verb}`" in queue_e, verb


@pytest.mark.parametrize("verbs, queue_file", [
    ({**gcs.FLAG_VERBS, "unwatch": ""}, "queue-0-flags.md"),
    (gcs.GAP_VERBS, "queue-a-gaps.md"),
    ({**gcs.PROPOSAL_VERBS, **gcs.REMOVAL_VERBS}, "queue-b-watchlist.md"),
    (gcs.ALIGNMENT_VERBS, "queue-c-alignment.md"),
    (gcs.SURFACE_VERBS, "queue-d-e-labels.md"),
])
def test_every_console_verb_is_mapped_in_its_triage_queue_file(verbs, queue_file):
    # A handoff verb the skill does not name is a ruling the applying session has to
    # guess at; fix_omni and draft_upstream went unmapped this way until DATA-2716.
    import re

    text = (TRIAGE_SKILL / queue_file).read_text()
    missing = [v for v in verbs
               if not re.search(rf"^\|\s*`{re.escape(v)}`", text, re.MULTILINE)]
    assert not missing, f"{queue_file} has no verb-table row for: {missing}"


def test_label_rows_get_event_cards_and_their_evidence_has_column_labels():
    import re

    items = gcs.build_label_queue({"label_findings": LABEL_FINDINGS})
    assert gcs.queue_event_types([{"queue": "labels", "items": items}]) == {
        "Poll - Shared", "New - Thing Clicked"}

    block = TEMPLATE.read_text().split("const EVIDENCE_LABELS = {", 1)[1].split("}", 1)[0]
    labelled = set(re.findall(r"^\s*(\w+):", block, re.M))
    assert set(items[0]["evidence"][0]) <= labelled


def test_the_page_renders_and_hands_off_the_labels_queue():
    template = TEMPLATE.read_text()
    meta = template.split("const QUEUE_META = {", 1)[1].split("\n  }\n", 1)[0]
    assert "\n    labels: {" in meta
    handoff = template.split("const buildHandoff", 1)[1]
    assert "'labels'" in handoff.split("const queues = [", 1)[1].split("]", 1)[0]


def test_build_snapshot_counts_label_findings_as_open_decisions():
    report = _min_report(label_findings=LABEL_FINDINGS)

    snapshot = gcs.build_snapshot(report, {}, {}, None)

    assert snapshot["overview"]["totals"]["open_decisions"] == 2
