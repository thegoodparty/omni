"""Autopilot conductor: routing table + human-actor gate.

Deterministic — no LLM runs in this Lambda. Maps (card type, from-status,
to-status) to a stage dispatch, and gates the transitions that kick off paid
agent work so only a human decision can trigger them.

Deliberately decoupled from handler.py's AutopilotEvent/StatusTransition:
route() takes its own small, primitive-typed RoutableEvent/Transition shapes
so this module has no import-order dependency on the handler (which cannot be
a normal dotted import — `lambda` is a keyword — and is loaded by file path;
see tests/conftest.py). handler.py maps its parsed event into these shapes
before calling route().
"""

import importlib.util
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

CardType = Literal["feature_card", "story"]

FEATURE_CARD: CardType = "feature_card"
STORY_CARD: CardType = "story"

# --- Stages ------------------------------------------------------------

STAGE_EPIC_CREATE = "epic-create"
STAGE_STORY = "story"
STAGE_QA = "qa"
STAGE_RESUME = "resume"
# Sentinel stage for RoutingDecision.to_supervisor=True. Never looked up in
# STAGE_CEILINGS and never dispatched to Fargate — see dispatch_to_supervisor.
STAGE_SUPERVISOR = "supervisor"

# Stages whose stage-runner needs to know which epic a story belongs to.
# epic-create never gets one (it IS the epic run); resume is deliberately
# excluded too — the ticket's envelope spec calls out "story/qa only".
EPIC_SCOPED_STAGES = frozenset({STAGE_STORY, STAGE_QA})

DEFAULT_AGENT_MODEL = "sonnet"

# The park marker the agent's feedback primitive writes as the FIRST LINE of
# every parking comment. Deliberately duplicated from
# autopilot/agent/feedback.py (PARK_MARKER_PATTERN): the Lambda bundle stays
# dependency-light and cannot import the agent package, whose feedback module
# pulls in the shared ClickUp/Slack clients. A contract test asserts the two
# patterns stay character-identical.
PARK_MARKER_PATTERN = re.compile(r"\[autopilot:parked stage=([a-z0-9][a-z0-9-]*)\]", re.IGNORECASE)


def _comment_date_ms(comment: dict) -> int:
    try:
        return int(str(comment.get("date", "")))
    except ValueError:
        return 0


@dataclass(frozen=True)
class Park:
    stage: str
    question: str
    comment_id: str | None
    date_ms: int


def latest_park(comments: list[dict]) -> Park | None:
    """The most recent park in a comment thread, with the question text the
    auto-resume classifier keys on (the first numbered line after the marker)
    and the park comment's own id and date, so the sweep can dedup one
    auto-resume per park instance and detect replies posted after it."""
    for comment in sorted(comments, key=_comment_date_ms, reverse=True):
        text = comment.get("comment_text")
        if not isinstance(text, str):
            continue
        match = PARK_MARKER_PATTERN.search(text)
        if not match:
            continue
        question = ""
        for line in text.splitlines():
            stripped = line.strip()
            if stripped and not PARK_MARKER_PATTERN.search(stripped):
                question = stripped.lstrip("0123456789. ").strip()
                break
        comment_id = comment.get("id")
        return Park(
            stage=match.group(1).lower(),
            question=question,
            comment_id=comment_id if isinstance(comment_id, str) else None,
            date_ms=_comment_date_ms(comment),
        )
    return None


# The status note stages/story.md parks with once a PR is approved and
# auto-merge armed but hasn't merged yet (stages/story.md step 6). Scoped to
# THIS status note only: "Deploy pending" (qa.md) and stranded-run parks stay
# on the existing auto-resume/human path — the conductor can cheaply check a
# PR's merge state, but deploy verification stays agent work (see sweep.py's
# resolve_merge_pending_parks).
MERGE_PENDING_QUESTION_PATTERN = re.compile(r"^merge pending:\s*pr\s*#(\d+)", re.IGNORECASE)


def merge_pending_pr_number(question: str) -> int | None:
    """The PR number out of a Park's question text, or None if this park is
    some other status note (e.g. "Deploy pending") or a real question."""
    match = MERGE_PENDING_QUESTION_PATTERN.match(question.strip())
    return int(match.group(1)) if match else None


# Question prefixes of the mechanical status-note parks the sweep may
# auto-resume: nothing to answer, the story's own PR/deploy state carries
# whatever needs doing. An ALLOWLIST on purpose — any other question text (a
# free-form agent question, "QA failed: ...") waits for a human, because an
# auto-resume would build one guess at an answer a human then overrides
# (ENG-11383 built option (b), the human answered (a)). Stage text lives in:
#   - "Deploy pending:" — agent/stages/qa.md
#   - "This run ended while the card was still in" — feedback.park_if_stranded's
#     success branch (feedback.STRANDED_RUN_SUCCESS_PREFIX; the Lambda cannot
#     import the agent package, so a test pins the copies together)
#   - "This run ended in an error (" — park_if_stranded's error branch
# "Merge pending:" is deliberately absent: the sweep resolves those itself
# (merge_pending_pr_number).
AUTO_RESUMABLE_PARK_PREFIXES = (
    "deploy pending:",
    "this run ended while the card was still in",
    "this run ended in an error (",
)


def is_auto_resumable_park(question: str) -> bool:
    """Whether a Park's question text is one of the mechanical status notes in
    AUTO_RESUMABLE_PARK_PREFIXES, as opposed to a real question or a park a
    human must triage (e.g. "QA failed")."""
    return question.strip().lower().startswith(AUTO_RESUMABLE_PARK_PREFIXES)


# ClickUp tag applied when a parked story exhausts automation (sweep.py's
# park cap — see sweep._escalate_dead_letter). A board-visible, human-
# removable "I've got it" signal, not a status: a status change would need a
# routing-table entry (see the README's board contract), while a tag is
# API-manageable and board-filterable with zero routing changes. Named
# lowercase-with-hyphen to match this board's other tags (e.g.
# engineer_agent's "gpbot-work").
DEAD_LETTER_TAG_NAME = "dead-letter"


def has_dead_letter_tag(task: dict) -> bool:
    """Whether a task dict (as ClickUp's list/task-get endpoints return it)
    already carries DEAD_LETTER_TAG_NAME — mirrors engineer_agent's
    escalation.already_queued (same shape check, different tag; precedent,
    not shared code — see that module's docstring for why the two Lambdas
    don't share it)."""
    tags = task.get("tags")
    if not isinstance(tags, list):
        return False
    for tag in tags:
        if isinstance(tag, dict) and isinstance(tag.get("name"), str) and tag["name"].lower() == DEAD_LETTER_TAG_NAME:
            return True
    return False


def park_marker_count(comments: list[dict]) -> int:
    """How many park comments the thread carries, across stages — the sweep's
    loop bound: a story that keeps re-parking needs a human, not more laps."""
    count = 0
    for comment in comments:
        text = comment.get("comment_text")
        if isinstance(text, str) and PARK_MARKER_PATTERN.search(text):
            count += 1
    return count


def parked_stage_from_comments(comments: list[dict]) -> str | None:
    """The stage named by the MOST RECENT park marker in a comment thread, or
    None. Latest wins by the comment's own date (a card can park, resume, and
    re-park); an unparseable date sorts oldest, same fail-toward-not-blocking
    direction the agent-side parse takes."""
    park = latest_park(comments)
    return park.stage if park is not None else None


def latest_comment_text(comments: list[dict]) -> str | None:
    """The text of the most recently posted comment in a thread, by date —
    the ONE piece of comment content the self-resume guard below needs, to
    tell a genuine park/notify write from a Slack-answer relay when both
    share the same bot actor id (see is_slack_relay_comment)."""
    if not comments:
        return None
    newest = max(comments, key=_comment_date_ms)
    text = newest.get("comment_text")
    return text if isinstance(text, str) else None


# The marker handler.py's Slack ingress stamps onto every relayed comment
# (format_slack_answer_comment) — the ONLY thing that exempts a bot-authored
# commentPosted delivery from the self-resume guard in route() below. Not
# duplicated anywhere else (unlike PARK_MARKER_PATTERN): the relay that writes
# it and the guard that reads it both live in this same Lambda package.
SLACK_ANSWER_MARKER_PATTERN = re.compile(r"\[autopilot:slack-answer from ([^\]]+)\]")


def format_slack_answer_comment(slack_user_id: str, text: str) -> str:
    return f"[autopilot:slack-answer from {slack_user_id}] {text}"


def is_slack_relay_comment(text: str | None) -> bool:
    return bool(text) and bool(SLACK_ANSWER_MARKER_PATTERN.search(text))


# The marker main.post_run_summary_comment stamps as the FIRST LINE of the
# run-summary comment every stage run posts on end (ENG-11151). Deliberately
# duplicated from autopilot/agent/metrics.py for the same dependency-light
# reason PARK_MARKER_PATTERN is duplicated above — a contract test asserts
# the two patterns stay character-identical.
#
# Consulted in exactly two places:
#   - sweep.py's status card reads outcome/cost back off it (latest_run_summary)
#     for the "last-run outcome per in-flight card" line.
#   - sweep.auto_resume_actionable_parks excludes it from the "any comment
#     after the park" reply check: EVERY run — including a run that itself
#     just parked — posts this comment at the end, so it always lands with a
#     later date than the park it describes. Treating it like a genuine human
#     reply would permanently wedge that park: the comment-resume route
#     already (and correctly) ignores it too (bot-authored, carries neither
#     PARK_MARKER nor SLACK_ANSWER_MARKER), so no other path would ever wake
#     the story. Scoped to the marker, not the comment's author, on purpose —
#     a blanket "ignore every bot-authored comment" would ALSO swallow a
#     relayed Slack answer (also bot-authored, via the same ClickUp API key),
#     which genuinely must count as an answer (see
#     is_slack_relay_comment's own callers and the sweep test pinning that).
RUN_SUMMARY_MARKER_PATTERN = re.compile(
    r"\[autopilot:run-summary stage=([a-z0-9][a-z0-9-]*) outcome=([a-z_]+)(?: cost_usd=([0-9]*\.?[0-9]+))?\]"
)


def is_run_summary_comment(text: str | None) -> bool:
    return bool(text) and bool(RUN_SUMMARY_MARKER_PATTERN.search(text))


def latest_run_summary(comments: list[dict]) -> dict | None:
    """The most recently posted run-summary marker's fields (stage, outcome,
    cost_usd — cost_usd is None when the run reported none), or None if the
    thread carries no run-summary comment. Latest wins by the comment's own
    date, same discipline as latest_park, for a story that has run and
    reported more than once."""
    best: dict | None = None
    best_date = -1
    for comment in comments:
        text = comment.get("comment_text")
        if not isinstance(text, str):
            continue
        match = RUN_SUMMARY_MARKER_PATTERN.search(text)
        if not match:
            continue
        date_ms = _comment_date_ms(comment)
        if date_ms >= best_date:
            best_date = date_ms
            cost_raw = match.group(3)
            best = {
                "stage": match.group(1).lower(),
                "outcome": match.group(2).lower(),
                "cost_usd": float(cost_raw) if cost_raw is not None else None,
            }
    return best


FAILURE_RUN_OUTCOMES = frozenset({"deadline_exceeded", "budget_exhausted", "error"})


def run_summaries(comments: list[dict]) -> list[dict]:
    """Every run-summary marker's fields (stage, outcome, cost_usd — same shape
    as latest_run_summary), newest first by the comment's own date. Comments
    without a marker are ignored."""
    found: list[tuple[int, dict]] = []
    for comment in comments:
        text = comment.get("comment_text")
        if not isinstance(text, str):
            continue
        match = RUN_SUMMARY_MARKER_PATTERN.search(text)
        if not match:
            continue
        cost_raw = match.group(3)
        found.append(
            (
                _comment_date_ms(comment),
                {
                    "stage": match.group(1).lower(),
                    "outcome": match.group(2).lower(),
                    "cost_usd": float(cost_raw) if cost_raw is not None else None,
                },
            )
        )
    found.sort(key=lambda item: item[0], reverse=True)
    return [{**fields, "date_ms": date_ms} for date_ms, fields in found]


def repeated_failure(comments: list[dict], since_ms: int = 0) -> dict | None:
    """The newest run summary's fields when the newest two both ended in the
    same failure outcome (FAILURE_RUN_OUTCOMES), else None. Stage is not
    compared: a story run followed by its auto-resume run (stage "resume")
    failing alike is the same environmental failure. A park, a success, or two
    different failures in between break the streak: only a repeat of the SAME
    failure says the cause is environmental, not flaky. `since_ms` (the current
    park's date) requires the newest failing run to have reported at or after
    it: every run posts its summary after any park it writes, so a park with no
    later summary was not made by a failing run."""
    latest = run_summaries(comments)[:2]
    if len(latest) < 2:
        return None
    newest, previous = latest
    if newest["outcome"] not in FAILURE_RUN_OUTCOMES or newest["outcome"] != previous["outcome"]:
        return None
    if newest["date_ms"] < since_ms:
        # The failing runs predate the current park (e.g. a human removed the
        # dead-letter tag and parked the card themselves): nothing new has run
        # since, so the old streak must not re-escalate it.
        return None
    return newest


# The ClickUp card link a park/notify ping's Slack message embeds (see
# agent/feedback.py's _slack_message/_notify_message) — the signal that a
# Slack thread root is really one of OUR pings, not some unrelated message a
# human happened to reply to in the same channel.
CARD_URL_PATTERN = re.compile(r"https://app\.clickup\.com/t/([A-Za-z0-9-]+)")


def slack_ping_task_id(text: str | None) -> str | None:
    """The ClickUp task id embedded in a park/notify ping's Slack message, or
    None if `text` carries no card link — the case where a thread root is NOT
    one of our pings and a reply in it must not be relayed."""
    if not isinstance(text, str):
        return None
    match = CARD_URL_PATTERN.search(text)
    return match.group(1) if match else None


@dataclass(frozen=True)
class SlackReplyEvent:
    channel: str
    ts: str
    thread_ts: str | None
    user_id: str | None
    bot_id: str | None
    text: str
    # Slack's own event_id, when the delivery carries one — the dedup key
    # handler.py's async worker claims before relaying (falls back to
    # channel+ts if a payload ever lacks it; see handle_slack_async_processing).
    event_id: str | None = None


def is_relayable_slack_reply(event: SlackReplyEvent, *, expected_channel: str) -> bool:
    """True iff this Slack `message` event is a CANDIDATE to relay onto a
    ClickUp card: a genuine thread reply (not a bare channel message) from a
    human (no bot_id — Slack sets this on every message an app/bot posts,
    including this conductor's own relay and its park/notify pings), in the
    autopilot channel.

    Deliberately does NOT check whether the thread it replies to is actually
    one of our pings — that needs the thread root's text, fetched with a
    conversations.replies call the async worker makes (slack_ping_task_id),
    never this pure, I/O-free check."""
    if event.channel != expected_channel:
        return False
    if event.bot_id is not None:
        return False
    if not event.user_id:
        return False
    if not event.thread_ts or event.thread_ts == event.ts:
        return False
    return bool(event.text and event.text.strip())


# --- Status names --------------------------------------------------------
# The real board (ENG-11104): ONE ClickUp list holds both feature cards and
# stories (a story is a subtask of its feature card), with these statuses.
# Every call site reads these constants, never a literal, so a board relabel
# only has to edit this block.
#
# "approved tdd" is deliberately double-duty: it is the feature card's intake
# column AND the story queue column (a freshly created story lands in the
# list's first status). "executing" belongs to feature cards only — it is the
# post-breakdown-approval state the sweep drives every live epic from, and
# must stay distinct from "in progress" (= epic-create is still planning) or
# a sweep tick could dispatch stories before the human approved the breakdown.

STATUS_APPROVED_TDD = "approved tdd"
STATUS_IN_PROGRESS = "in progress"
STATUS_FEEDBACK_NEEDED = "feedback needed"
STATUS_AWAITING_MERGE = "awaiting merge"
STATUS_EXECUTING = "executing"
STATUS_QA = "qa"
STATUS_DONE = "done"

# Gate integrity: a transition INTO one of these statuses is a human decision
# point (it kicks off paid agent work) and must never be satisfied by the
# bot's own status writes. "in progress" covers the epic-create and story
# kickoffs plus a story resuming from feedback; "executing" is the
# breakdown-approval gate on the feature card.
GATE_TO_STATUSES = frozenset({STATUS_IN_PROGRESS, STATUS_EXECUTING})


@dataclass(frozen=True)
class StageCeiling:
    max_budget_usd: float
    deadline_seconds: int


# Per-stage ceilings. Both are ceilings, not targets — ported from
# engineer_agent's AgentConfig ceiling contract (AGENT_MAX_BUDGET_USD /
# AGENT_DEADLINE_SECONDS), one dict per stage instead of one global default.
STAGE_CEILINGS: dict[str, StageCeiling] = {
    STAGE_EPIC_CREATE: StageCeiling(max_budget_usd=10.0, deadline_seconds=30 * 60),
    STAGE_STORY: StageCeiling(max_budget_usd=15.0, deadline_seconds=90 * 60),
    # 45, not 30: the first live 30-minute qa run was killed mid-walk (the
    # walk shares its budget with waiting out the release train's deploy),
    # exiting with nothing parked.
    STAGE_QA: StageCeiling(max_budget_usd=8.0, deadline_seconds=45 * 60),
    # Resume continues story work rather than being its own kind of work —
    # the ticket carves out no separate budget for it, so it inherits story's.
    STAGE_RESUME: StageCeiling(max_budget_usd=15.0, deadline_seconds=90 * 60),
}

# (card type, from-status, to-status) -> stage. Data, not code: a new
# transition is a new row here, not a new branch in route(). NOTE:
# sweep._from_status_for_current reverse-looks-up rows by (card_type,
# to_status) and skips reconstruction when that pair is ambiguous — the two
# STORY rows landing in "in progress" (kickoff and resume) are a known,
# deliberate ambiguity: a mid-run story must never be re-dispatched off a
# board poll, and both of those transitions are alert-backed if their
# webhook is lost (the supervisor's stall TTLs). "qa" deliberately stays
# UNAMBIGUOUS (a single row): sweep.resolve_merge_pending_parks reaches `qa`
# straight from a merge-pending park without a second row here, launching the
# stage itself (dispatch.claim_transition + dispatch.launch_fargate_stage)
# rather than relying on the resulting bot-authored webhook to route it —
# adding a second to_status="qa" row would blind the lookback reconstruction
# below to a lost "in progress -> qa" webhook, today's only entry point here.
ROUTING_TABLE: dict[tuple[CardType, str | None, str], str] = {
    (FEATURE_CARD, STATUS_APPROVED_TDD, STATUS_IN_PROGRESS): STAGE_EPIC_CREATE,
    # A human has reviewed epic-create's story breakdown (posted to "feedback
    # needed") and kicked off the epic supervisor. Maps to STAGE_SUPERVISOR,
    # not a Fargate stage — see route()'s to_supervisor handling below, and
    # supervisor.py for what runs from here.
    (FEATURE_CARD, STATUS_FEEDBACK_NEEDED, STATUS_EXECUTING): STAGE_SUPERVISOR,
    # Manual story kickoff. The supervisor's own dispatches never pass
    # through here: it launches Fargate directly and the stage runner's first
    # "in progress" write is a bot actor the gate refuses.
    (STORY_CARD, STATUS_APPROVED_TDD, STATUS_IN_PROGRESS): STAGE_STORY,
    (STORY_CARD, STATUS_IN_PROGRESS, STATUS_QA): STAGE_QA,
    (STORY_CARD, STATUS_FEEDBACK_NEEDED, STATUS_IN_PROGRESS): STAGE_RESUME,
    (STORY_CARD, STATUS_AWAITING_MERGE, STATUS_IN_PROGRESS): STAGE_RESUME,
}


@dataclass(frozen=True)
class Transition:
    actor_user_id: str | None
    from_status: str | None
    to_status: str | None
    transitioned_at: str | None


@dataclass(frozen=True)
class RoutableEvent:
    kind: str
    task_id: str
    list_id: str | None
    current_status: str | None
    transitions: list[Transition]
    # The delivery's timestamp; the only dedup key source for kinds whose
    # history items parse to no status transition (commentPosted).
    event_ts: str | None = None
    # Who caused the delivery (first history item's user). The comment-resume
    # route keys off it: a park's own parking comment must never resume the
    # stage that just parked.
    event_actor_id: str | None = None
    # The task's ClickUp parent: set = this is a story and names its epic,
    # unset = this is a feature card (see derive_card_type). For the
    # breakdown-approval gate the epic IS the card itself, so route() derives
    # RoutingDecision.epic_task_id from task_id instead.
    epic_task_id: str | None = None
    # The text of the comment that triggered a commentPosted delivery (the
    # most recently posted comment in the thread at details-fetch time — see
    # handler._fetch_details_from_clickup and router.latest_comment_text). The ONLY
    # thing that can exempt a bot-authored comment from the self-resume guard
    # below (is_slack_relay_comment); None for every other kind, and left
    # unconsulted for a commentPosted delivery whose actor is not the bot.
    latest_comment_text: str | None = None


@dataclass(frozen=True)
class RoutingDecision:
    stage: str
    card_type: CardType
    task_id: str
    transitioned_at: str | None
    to_supervisor: bool = False
    # Populated only when to_supervisor is True: the feature card's own id
    # for the breakdown-approval gate, or the story's parent epic for a
    # story-done event. dispatch_to_supervisor's caller (route_event) never
    # sees the original event, only this decision, so the epic id has to
    # travel on it rather than be re-derived downstream.
    epic_task_id: str | None = None


# Comment-triggered resume dedup window: comments delivered within the same
# 10-minute bucket share one claim (coalescing a burst or a webhook
# redelivery into one resume run), while a later feedback round — a comment
# after the bucket rolls over — gets a fresh key instead of being silently
# swallowed by a claim from a run that already exited. Two spaced comments in
# one long feedback phase can still each trigger a run; the resume stage
# re-reads the whole thread, so the second run is redundant but harmless.
COMMENT_TRIGGER_BUCKET_MS = 10 * 60 * 1000


def comment_trigger_key(event_ts: str | None) -> str | None:
    if event_ts is None:
        return None
    try:
        bucket = int(event_ts) // COMMENT_TRIGGER_BUCKET_MS
    except ValueError:
        return None
    return f"comment-{bucket}"


def derive_card_type(epic_task_id: str | None) -> CardType:
    """Feature card vs story, derived from ClickUp parenthood (ENG-11104's
    board schema): both card kinds share one list, and a story is a subtask
    of its feature card, so "has a parent" IS the discriminator. The handler
    loads epic_task_id from the task's `parent` field before routing (and
    refuses to route when that read fails, so a story can never be
    misclassified as a feature card by a missing fetch)."""
    if epic_task_id is not None:
        return STORY_CARD
    return FEATURE_CARD


def _bot_user_id_or_none() -> str | None:
    bot_user_id = os.environ.get("AUTOPILOT_BOT_USER_ID")
    if not bot_user_id:
        # Fail CLOSED: an unset/misconfigured bot id must not silently
        # disable the gate (which would let the bot's own writes pass as a
        # human decision) — refuse every gate dispatch instead, loudly.
        print("ERROR: AUTOPILOT_BOT_USER_ID not configured; refusing gate dispatch")
        return None
    return bot_user_id


def _load_sibling_module(stem: str) -> Any:
    """Loads supervisor.py by path, same as handler.py's own copy (see its
    module docstring for why this can't be a plain import). Duplicated here
    rather than imported from handler.py: router.py is deliberately decoupled
    from handler.py (see this module's docstring), and dispatch_to_supervisor
    is the one place router.py itself needs a sibling module."""
    module_name = f"autopilot_conductor_{stem}"
    if module_name in sys.modules:
        return sys.modules[module_name]
    module_path = Path(__file__).resolve().parent / f"{stem}.py"
    spec = importlib.util.spec_from_file_location(module_name, module_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


# Lazy, not a module-top-level load: dispatch_to_supervisor only runs inside
# route(), well after every module in lambda/ has finished importing (see
# handler.py, which loads supervisor.py itself and is always the Lambda's
# actual entry point), so there is no real import-order hazard here — but
# loading eagerly at router.py's own top level would add one anyway, since
# supervisor.py loads router.py right back.
_supervisor_module: Any = None


def _load_supervisor_module() -> Any:
    global _supervisor_module
    if _supervisor_module is None:
        _supervisor_module = _load_sibling_module("supervisor")
    return _supervisor_module


def dispatch_to_supervisor(decision: RoutingDecision) -> None:
    """Hands an epic-supervisor-scoped decision (the breakdown-approval gate,
    or a story reaching done) to supervisor.py's per-epic conductor tick. See
    supervisor.py's module docstring for the bounded-concurrency dispatch
    cap, unblocked-story selection, and stall detection this triggers."""
    _load_supervisor_module().handle_routed_event(decision)


def route(event: RoutableEvent) -> list[RoutingDecision]:
    """Routes one parsed webhook event to zero or more stage dispatches.

    Zero, not one: a delivery can carry more than one history item (unusual,
    but the shape allows it), and each matching transition is its own
    dispatch decision with its own dedup key.
    """
    card_type = derive_card_type(event.epic_task_id)

    if event.kind == "commentPosted":
        # commentPosted carries no status transition — the trigger is the
        # CURRENT status at delivery time, not a before/after pair.
        if card_type == STORY_CARD and event.current_status in (STATUS_FEEDBACK_NEEDED, STATUS_AWAITING_MERGE):
            # The park primitive's LAST card write is its own comment, which
            # arrives right back here as a commentPosted delivery. Without
            # this check every park resumes itself immediately — and a resume
            # that re-parks comments again, so the loop self-sustains, one
            # paid Fargate run per lap. Fail closed on a missing bot id for
            # the same reason the gate check does: an unidentifiable actor
            # cannot be proven human.
            bot_user_id = os.environ.get("AUTOPILOT_BOT_USER_ID")
            if not bot_user_id:
                print("ERROR: AUTOPILOT_BOT_USER_ID not configured; refusing comment-resume dispatch")
                return []
            is_bot_actor = event.event_actor_id == bot_user_id
            # EXACTLY one exemption from the bot-author filter: a comment
            # this conductor itself relayed from a Slack thread reply (see
            # is_slack_relay_comment / handler.py's Slack ingress). Nothing
            # else bypasses it — the bot never posts that marker except from
            # the relay path, and a park/notify ping never carries it, so a
            # relayed answer can trigger at most one resume: the run it wakes
            # may itself re-park, but a re-park comment carries PARK_MARKER,
            # never SLACK_ANSWER_MARKER, so it hits this same filter unexempted.
            if is_bot_actor and not is_slack_relay_comment(event.latest_comment_text):
                print(
                    f"Ignoring the bot's own comment on story {event.task_id}: "
                    "a parking comment must not resume the stage that parked"
                )
                return []
            # Bucketed, not the raw delivery timestamp: distinct comments in a
            # burst would each mint a fresh key and launch concurrent resume
            # runs (see COMMENT_TRIGGER_BUCKET_MS).
            return [
                RoutingDecision(
                    stage=STAGE_RESUME,
                    card_type=card_type,
                    task_id=event.task_id,
                    transitioned_at=comment_trigger_key(event.event_ts),
                )
            ]
        if card_type == STORY_CARD:
            # The status here is loaded from a live task read AFTER the
            # fast-ack, so a card moved out of feedback-needed in that window
            # lands in this branch — and the sweep cannot reconstruct a
            # commentPosted trigger from board state, so the drop is final.
            # Loud on purpose: this log line is the only trace it happened.
            print(
                f"WARNING: commentPosted on story {event.task_id} dropped: "
                f"current_status={event.current_status!r} is not feedback-needed or awaiting-merge "
                "(possible details-fetch delay race — card may have moved before the async worker read it)"
            )
        return []

    if event.kind != "statusUpdated":
        return []

    decisions: list[RoutingDecision] = []
    for transition in event.transitions:
        if transition.to_status is None:
            continue

        if card_type == STORY_CARD and transition.to_status == STATUS_DONE:
            decisions.append(
                RoutingDecision(
                    stage=STAGE_SUPERVISOR,
                    card_type=card_type,
                    task_id=event.task_id,
                    transitioned_at=transition.transitioned_at,
                    to_supervisor=True,
                    # The story's own id is never the epic id — the epic is
                    # whichever feature card this story's parent points to,
                    # carried on the event because RoutingDecision has no way
                    # to re-derive it downstream (see the field's docstring).
                    epic_task_id=event.epic_task_id,
                )
            )
            continue

        stage = ROUTING_TABLE.get((card_type, transition.from_status, transition.to_status))
        if stage is None:
            continue

        if transition.to_status in GATE_TO_STATUSES:
            bot_user_id = _bot_user_id_or_none()
            if bot_user_id is None or transition.actor_user_id == bot_user_id:
                # Either the gate is unconfigured (already logged above) or
                # this write came from the bot itself — neither dispatches.
                continue

        to_supervisor = stage == STAGE_SUPERVISOR
        decisions.append(
            RoutingDecision(
                stage=stage,
                card_type=card_type,
                task_id=event.task_id,
                transitioned_at=transition.transitioned_at,
                to_supervisor=to_supervisor,
                # The breakdown-approval gate IS the epic: a feature card's own
                # task_id is the epic id every story under it points back to.
                epic_task_id=event.task_id if to_supervisor else None,
            )
        )
    return decisions
