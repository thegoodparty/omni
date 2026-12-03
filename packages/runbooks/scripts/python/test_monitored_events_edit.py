import json
from pathlib import Path

import pytest
import yaml

import analytics_event_health as aeh
import intent_ledger as il
import monitored_events_edit as me
import sem_anchors as sa


def test_dated_dismissal_does_not_collide_with_the_general_dismissal(tmp_path, monkeypatch):
    records = tmp_path / "records"
    records.mkdir()
    monkeypatch.setattr(il, "INTENT_DIR", records)
    filename = "2026-12-03-101500-settings-saved.yaml"
    (records / filename).write_text("event: Settings Saved\nmetrics: [a, b]\nintent: retire_activity\n")
    watchlist = tmp_path / "watchlist.yaml"
    watchlist.write_text(FIXTURE)
    args = ["--file", str(watchlist), "dismiss", "--event", "Settings Saved",
            "--metric", "b", "--reason", "Keep it", "--date", "2026-12-03"]
    assert me.main(args) == 0
    assert me.main([*args, "--intent-file", filename]) == 0
    changed = watchlist.read_text()
    rows = [r for r in yaml.safe_load(changed)["dismissed"] if r.get("event") == "Settings Saved"]
    assert [r.get("intent_file") for r in rows] == [None, filename]
    assert me.main([*args, "--intent-file", filename]) == 0
    assert watchlist.read_text() == changed
    assert me.main([*args, "--intent-file", "missing.yaml"]) == 2


def test_marks_a_dated_intent_synced_without_changing_the_record(tmp_path, monkeypatch):
    records = tmp_path / "records"
    records.mkdir()
    monkeypatch.setattr(il, "INTENT_DIR", records)
    filename = "2026-12-03-101500-settings-saved.yaml"
    original = "event: Settings Saved\nintent: changed\nreason: Keep a record.\ndate: '2026-12-03'\n"
    (records / filename).write_text(original)
    watchlist = tmp_path / "watchlist.yaml"
    watchlist.write_text(FIXTURE)
    args = ["--file", str(watchlist), "mark-intent-synced", "--record", filename]
    assert me.main(args) == 0
    changed = watchlist.read_text()
    assert yaml.safe_load(changed)["synced_intent_files"] == [{"file": filename}]
    assert (records / filename).read_text() == original
    assert me.main(args) == 0
    assert watchlist.read_text() == changed
    assert me.main([*args[:-1], "missing.yaml"]) == 2


FIXTURE = """\
# header banner that a YAML dumper would strip
watched_families:
  - win_onboarding

events:
  # ---- Win · onboarding ----
  - {event: "Sign Up Clicked", product: win, family: win_onboarding, floor: null, owner: TBD}
  # ---- Serve ----
  - {event: "Serve Onboarding - Welcome Viewed", product: serve, family: serve, floor: null, owner: TBD}

# behaviors banner
behaviors:
  - id: voter_file_exported
    surfaces:
      - path: app/x.tsx
        label: export
        instrumented_by: "Voter File - Exported"

# dismissed banner
dismissed:
  - {event: "Briefing Assistant - Attachment Clicked", reason: "micro-interaction", date: "2026-08-06"}

# intents banner
intents:
"""


@pytest.fixture
def path(tmp_path: Path) -> Path:
    p = tmp_path / "monitored_events.yaml"
    p.write_text(FIXTURE)
    return p


def _doc(path: Path) -> dict:
    return yaml.safe_load(path.read_text())


def test_add_event_appends_a_proposal_shaped_row_and_keeps_comments(path):
    assert me.main(["--file", str(path), "add-event", "--event", "Pro Upgrade - Done",
                    "--family", "win_pro_upgrade"]) == 0
    text = path.read_text()
    assert "# header banner" in text and "# ---- Serve ----" in text
    rows = _doc(path)["events"]
    assert rows[-1] == {"event": "Pro Upgrade - Done", "product": "win",
                        "family": "win_pro_upgrade", "floor": None, "owner": "TBD"}
    # Lands at the end of events:, not after the next section's banner.
    assert text.index("Pro Upgrade - Done") < text.index("# behaviors banner")


def test_add_event_twice_is_a_no_op(path, capsys):
    for _ in range(2):
        me.main(["--file", str(path), "add-event", "--event", "Sign Up Clicked",
                 "--family", "win_onboarding"])
    assert [r["event"] for r in _doc(path)["events"]].count("Sign Up Clicked") == 1
    assert "skipped" in capsys.readouterr().out


def test_add_event_skips_a_behavior_instrument(path):
    before = path.read_text()
    message = me.add_event(path, "Voter File - Exported", "win_voter_data")
    assert message.startswith("skipped") and path.read_text() == before


def test_a_page_path_surface_does_not_claim_the_bare_event(tmp_path):
    # The monitor watches it as "Viewed[path=/dashboard]", not site-wide "Viewed".
    p = tmp_path / "m.yaml"
    p.write_text("events:\n  - {event: \"A\", product: win, family: f, floor: null, owner: TBD}\n"
                 "behaviors:\n  - id: b\n    surfaces:\n      - path: x.tsx\n"
                 "        instrumented_by: Viewed\n        page_path: /dashboard\n")
    assert me.add_event(p, "Viewed", "win_dashboard").startswith("added")
    assert me.add_event(p, "Viewed[path=/dashboard]", "win_dashboard").startswith("skipped")


def test_dismiss_event_with_metric_and_its_membership_is_per_metric(path):
    me.dismiss(path, event="Robocall - Scheduled", metric="win_activated_users",
               reason='draft "create", not pay', date="2026-11-30")
    me.dismiss(path, event="Robocall - Scheduled", metric="win_activated_users",
               reason="again", date="2026-11-30")
    rows = [r for r in _doc(path)["dismissed"] if r["event"] == "Robocall - Scheduled"]
    assert rows == [{"metric": "win_activated_users", "event": "Robocall - Scheduled",
                     "reason": 'draft "create", not pay', "date": "2026-11-30"}]
    # The same event without a metric is a different (Queue B) dismissal.
    me.dismiss(path, event="Robocall - Scheduled", reason="noise", date="2026-11-30")
    assert len([r for r in _doc(path)["dismissed"] if r["event"] == "Robocall - Scheduled"]) == 2


def test_dismiss_into_a_placeholder_list(tmp_path):
    p = tmp_path / "m.yaml"
    p.write_text("events:\n  - {event: \"A\", product: win, family: f, floor: null, owner: TBD}\n"
                 "dismissed: []\n\n# next\nintents:\n")
    me.dismiss(p, event="B", reason="r", date="2026-11-30")
    assert _doc(p)["dismissed"] == [{"event": "B", "reason": "r", "date": "2026-11-30"}]
    assert "# next" in p.read_text()


def test_keep_creates_the_section_once(path):
    me.keep(path, event="Old Event", reason="still wanted", date="2026-11-30")
    me.keep(path, event="Old Event", reason="still wanted", date="2026-11-30")
    assert _doc(path)["kept"] == [{"event": "Old Event", "reason": "still wanted",
                                   "date": "2026-11-30"}]
    assert aeh.load_watchlist_kept(path) == {"Old Event"}


def test_remove_event_deletes_one_row_only(path):
    me.remove_event(path, "Sign Up Clicked", okr_events=set())
    doc = _doc(path)
    assert [r["event"] for r in doc["events"]] == ["Serve Onboarding - Welcome Viewed"]
    assert doc["behaviors"][0]["id"] == "voter_file_exported"
    assert "# ---- Win · onboarding ----" in path.read_text()
    assert me.remove_event(path, "Sign Up Clicked", okr_events=set()).startswith("skipped")


def test_remove_event_refuses_an_okr_leg(path):
    before = path.read_text()
    with pytest.raises(me.Refused):
        me.remove_event(path, "Sign Up Clicked", okr_events={"Sign Up Clicked"})
    assert path.read_text() == before


def test_remove_event_reads_okr_legs_from_the_committed_semantic_layer(tmp_path):
    declared, _ = sa.load_vendored_anchors()
    leg = next(leg.event for legs in declared.values() for leg in legs)
    p = tmp_path / "m.yaml"
    p.write_text(f"events:\n  - {{event: {json.dumps(leg)}, product: win, family: f, "
                 "floor: null, owner: TBD}\n")
    with pytest.raises(me.Refused):
        me.remove_event(p, leg)


def test_remove_event_refuses_a_row_split_across_lines(tmp_path):
    p = tmp_path / "m.yaml"
    p.write_text('events:\n  - {event: "A", product: win,\n     family: f, floor: null, owner: TBD}\n')
    with pytest.raises(me.Refused):
        me.remove_event(p, "A", okr_events=set())


def test_add_event_quotes_a_name_with_quotes(path):
    me.add_event(path, 'Poll - "Quick" Sent', "serve")
    assert _doc(path)["events"][-1]["event"] == 'Poll - "Quick" Sent'


def test_a_write_that_touches_another_section_is_refused(path, monkeypatch):
    real_insert = me._insert_row
    monkeypatch.setattr(me, "_insert_row", lambda text, key, row: real_insert(
        text, key, row).replace("  - win_onboarding\n", "  - serve\n", 1))
    before = path.read_text()
    with pytest.raises(me.Refused):
        me.dismiss(path, event="X", reason="r", date="2026-11-30")
    assert path.read_text() == before


def test_the_committed_registry_round_trips_through_every_command(tmp_path):
    p = tmp_path / "monitored_events.yaml"
    p.write_text(aeh.WATCHLIST.read_text())
    before = _doc(p)
    me.add_event(p, "Zz Test - Event", "serve")
    me.dismiss(p, event="Zz Dismissed", reason="r", date="2026-11-30")
    me.keep(p, event="Zz Kept", reason="r", date="2026-11-30")
    me.remove_event(p, "Zz Test - Event", okr_events=set())
    after = _doc(p)
    assert after["events"] == before["events"]
    assert after["dismissed"][-1]["event"] == "Zz Dismissed"
    assert {k: v for k, v in after.items() if k not in ("dismissed", "kept")} == {
        k: v for k, v in before.items() if k not in ("dismissed", "kept")
    }


def test_clear_intent_deletes_only_the_named_row(path):
    path.write_text(FIXTURE
                    + '  - {event: "A", intent: added, reason: "r", date: "2026-11-01"}\n'
                    + '  - {event: "A", intent: retire_activity, reason: "r", date: "2026-12-01"}\n'
                    + '  - {event: "B", intent: added, reason: "r", date: "2026-11-01"}\n')
    assert me.main(["--file", str(path), "clear-intent", "--event", "A",
                    "--intent", "added", "--date", "2026-11-01"]) == 0
    assert [(r["event"], r["intent"]) for r in _doc(path)["intents"]] == [
        ("A", "retire_activity"), ("B", "added")]
    assert "# intents banner" in path.read_text()
    assert me.clear_intent(path, event="A", intent="added",
                           date="2026-11-01").startswith("skipped")
