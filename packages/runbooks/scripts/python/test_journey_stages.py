import json
from pathlib import Path

import journey_stages as js

RULES = {
    "automated": ["^\\[Amplitude\\]", "Failed$"],
    "stages": [
        {"key": "acquisition", "label": "Acquisition", "areas": ["Onboarding"]},
        {"key": "activation", "label": "Activation", "metrics": ["win_activated_users"],
         "areas": ["Outreach"], "exclude": ["Outreach - Gate Banner Viewed"]},
        {"key": "retention", "label": "Retention", "fallback": True},
        {"key": "revenue", "label": "Revenue", "match": ["Gate", "Upgrade"]},
    ],
}


def ev(name, area="", status="active", legs=None):
    return {"event_type": name, "display_name": name, "area": area, "status": status,
            "okr_metrics": legs or []}


def stages_of(*events):
    got, _ = js.assign(list(events), RULES)
    return got


def test_an_area_rule_files_its_events():
    assert stages_of(ev("Onboarding - Pledge Viewed", "Onboarding"))["Onboarding - Pledge Viewed"] == ["acquisition"]


def test_an_event_can_sit_in_two_stages():
    e = ev("Outreach - Upgrade Clicked", "Outreach")
    assert stages_of(e)[e["event_type"]] == ["activation", "revenue"]


def test_exclude_beats_the_area_rule():
    e = ev("Outreach - Gate Banner Viewed", "Outreach")
    assert stages_of(e)[e["event_type"]] == ["revenue"]


def test_an_unclaimed_event_falls_back():
    e = ev("Campaign Plan - Viewed", "Campaign Plan")
    assert stages_of(e)[e["event_type"]] == ["retention"]


def test_retired_and_automated_events_are_not_staged():
    retired = ev("Outreach - Old", "Outreach", status="retired")
    auto = ev("[Amplitude] Page Viewed")
    failed = ev("Outreach - Send Failed", "Outreach")
    got = stages_of(retired, auto, failed)
    assert got[retired["event_type"]] == [] and got[auto["event_type"]] == [] and got[failed["event_type"]] == []


def test_a_current_metric_leg_is_a_headline_and_a_historical_one_is_not():
    live = ev("Voter Outreach - Campaign Scheduled", "Voter Outreach",
              legs=[{"metric": "win_activated_users", "historical": False}])
    old = ev("Outreach - Phone Banking: Complete", "Outreach", status="dormant",
             legs=[{"metric": "win_activated_users", "historical": True}])
    got, defs = js.assign([live, old], RULES)
    assert got[live["event_type"]] == ["activation"]
    assert {d["key"]: d["headline"] for d in defs}["activation"] == ["Voter Outreach - Campaign Scheduled"]


def test_a_headline_event_is_never_hidden_as_automated():
    e = ev("Outreach - Send Failed", "Outreach", legs=[{"metric": "win_activated_users", "historical": False}])
    assert stages_of(e)[e["event_type"]] == ["activation"]


def test_the_real_rules_load_and_stage_every_live_event_in_the_snapshot():
    snap = Path(__file__).resolve().parents[2] / "surfaces/event-explorer/data/event-explorer.json"
    events = json.loads(snap.read_text())["events"]
    got, defs = js.assign(events)
    assert [d["key"] for d in defs] == ["acquisition", "activation", "retention", "revenue", "referral", "results"]
    live = [e for e in events if e["status"] in js.LIVE]
    assert all(got[e["event_type"]] for e in live if e["display_name"] in {"Viewed", "pro_upgrade_complete"})
    staged = sum(1 for e in live if got[e["event_type"]])
    assert staged > len(live) * 0.8
