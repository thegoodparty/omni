"""Behavioral tests for the autopilot conductor Lambda's webhook handler.

Named distinctly from clickup_bot/tests/test_handler.py (which the whole
gp-ai suite already ships) to sidestep the basename-clash note in the root
pyproject.toml's pytest config — see autopilot/tests/conftest.py for how the
module itself is loaded without colliding with clickup_bot's.
"""

import hashlib
import hmac
import json
import time

import autopilot_conductor_handler as handler
import pytest

TEST_SECRET = "test-webhook-secret"
IN_SCOPE_LIST_ID = "901300000001"
OUT_OF_SCOPE_LIST_ID = "901300000999"


# ---------------------------------------------------------------------------
# Fakes
# ---------------------------------------------------------------------------


class FakeLambdaClient:
    def __init__(self):
        self.invoke_calls = []
        self.exception = None

    def invoke(self, **kwargs):
        self.invoke_calls.append(kwargs)
        if self.exception is not None:
            raise self.exception
        return {"StatusCode": 202}

    @property
    def invoke_payloads(self) -> list[dict]:
        return [json.loads(call["Payload"]) for call in self.invoke_calls]


class FakeBoto3ClientFactory:
    def __init__(self, lambda_client: FakeLambdaClient):
        self.lambda_client = lambda_client
        self.client_calls = []

    def __call__(self, service_name, *args, **kwargs):
        self.client_calls.append((service_name, kwargs))
        assert service_name == "lambda", (
            f"autopilot's conductor handler should only need a lambda client, got {service_name!r}"
        )
        return self.lambda_client


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def webhook_secret_env(monkeypatch):
    monkeypatch.setenv("AUTOPILOT_CLICKUP_WEBHOOK_SECRET", TEST_SECRET)


@pytest.fixture(autouse=True)
def list_ids_env(monkeypatch):
    monkeypatch.setenv("AUTOPILOT_LIST_IDS", f"{IN_SCOPE_LIST_ID}, other-list-id")


@pytest.fixture(autouse=True)
def self_invoke_env(monkeypatch):
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "autopilot-conductor-prod")


@pytest.fixture
def fake_lambda():
    return FakeLambdaClient()


@pytest.fixture(autouse=True)
def boto3_factory(monkeypatch, fake_lambda):
    factory = FakeBoto3ClientFactory(fake_lambda)
    monkeypatch.setattr(handler.boto3, "client", factory)
    return factory


@pytest.fixture(autouse=True)
def reset_lambda_client_cache():
    # The handler caches the boto3 lambda client at module level (fast-ack
    # in-path budget); each test monkeypatches boto3.client with its own fake,
    # so a client cached by one test must never leak into the next.
    handler._lambda_client = None
    yield
    handler._lambda_client = None


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def sign(body: str, secret: str = TEST_SECRET) -> str:
    return hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()


def status_updated_body(
    task_id: str | None = "task-abc123",
    list_id: str | None = IN_SCOPE_LIST_ID,
    history_items: list | None = None,
) -> dict:
    if history_items is None:
        history_items = [
            {
                "user": {"id": 42},
                "before": {"status": "open"},
                "after": {"status": "in progress"},
                "date": "1700000000000",
            }
        ]
    body: dict = {"event": "taskStatusUpdated", "history_items": history_items}
    if task_id is not None:
        body["task_id"] = task_id
    if list_id is not None:
        body["list_id"] = list_id
    return body


def make_event(body_dict: dict, signature: str | None = None, header_name: str = "x-signature") -> dict:
    body = json.dumps(body_dict)
    if signature is None:
        signature = sign(body)
    return {"headers": {header_name: signature}, "body": body}


def response_body(resp: dict) -> dict:
    return json.loads(resp["body"])


# ---------------------------------------------------------------------------
# Signature verification
# ---------------------------------------------------------------------------


def test_valid_signature_acks_fast_and_self_invokes_once(fake_lambda):
    event = make_event(status_updated_body())

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["status"] == "accepted"
    assert len(fake_lambda.invoke_calls) == 1


def test_valid_signature_self_invoke_carries_the_parsed_event(fake_lambda):
    event = make_event(status_updated_body(task_id="task-xyz", list_id=IN_SCOPE_LIST_ID))

    handler.handler(event, None)

    payload = fake_lambda.invoke_payloads[0]
    assert payload["autopilot_async"] is True
    assert payload["task_id"] == "task-xyz"
    assert payload["list_id"] == IN_SCOPE_LIST_ID
    assert payload["kind"] == "statusUpdated"
    assert payload["transitions"] == [
        {
            "actor_user_id": "42",
            "from_status": "open",
            "to_status": "in progress",
            "transitioned_at": "1700000000000",
        }
    ]


def test_comment_posted_body_without_history_items_carries_event_ts(fake_lambda):
    # A payload that does carry a top-level date (tests, console invokes, the
    # async round trip) is trusted as-is.
    body = {
        "event": "taskCommentPosted",
        "task_id": "task-abc123",
        "list_id": IN_SCOPE_LIST_ID,
        "date": 1700000099000,
        "current_status": "feedback needed",
    }
    handler.handler(make_event(body), None)

    payload = fake_lambda.invoke_payloads[0]
    assert payload["kind"] == "commentPosted"
    assert payload["transitions"] == []
    assert payload["event_ts"] == "1700000099000"
    assert payload["current_status"] == "feedback needed"
    assert handler.AutopilotEvent.from_payload(payload).event_ts == "1700000099000"


def test_real_comment_posted_delivery_reads_ts_and_actor_from_history_items(fake_lambda):
    # The shape a REAL taskCommentPosted delivery has (per ClickUp's payload
    # docs and the first live park): NO top-level date, the timestamp and the
    # acting user only on the history items, whose field is a comment — so
    # they parse to zero status transitions. The first live park's answer
    # path was refused at dispatch because event_ts stayed None here.
    body = {
        "event": "taskCommentPosted",
        "task_id": "task-abc123",
        "list_id": IN_SCOPE_LIST_ID,
        "history_items": [
            {
                "id": "hi-1",
                "type": 1,
                "field": "comment",
                "date": "1700000099000",
                "user": {"id": 150125283, "username": "Amanda White"},
                "comment": {"id": "c-1", "date": "1700000099000"},
            }
        ],
    }
    handler.handler(make_event(body), None)

    payload = fake_lambda.invoke_payloads[0]
    assert payload["kind"] == "commentPosted"
    # The comment history item parses to an inert None->None transition —
    # the commentPosted route never reads transitions, and a None to-status
    # matches neither the routing table nor a gate.
    assert [t["to_status"] for t in payload["transitions"]] == [None]
    assert payload["event_ts"] == "1700000099000"
    assert payload["event_actor_id"] == "150125283"
    restored = handler.AutopilotEvent.from_payload(payload)
    assert restored.event_ts == "1700000099000"
    assert restored.event_actor_id == "150125283"


def test_numeric_history_item_date_normalizes(fake_lambda):
    # history_items[].date arrives as a number on some deliveries; dropping
    # it to None would make the dispatch guard refuse every such transition.
    body = status_updated_body(
        history_items=[
            {
                "user": {"id": 42},
                "before": {"status": "open"},
                "after": {"status": "in progress"},
                "date": 1700000000000,
            }
        ]
    )
    handler.handler(make_event(body), None)

    payload = fake_lambda.invoke_payloads[0]
    assert payload["transitions"][0]["transitioned_at"] == "1700000000000"


def test_float_string_date_normalizes_and_junk_string_drops(fake_lambda):
    # A float-formatted STRING date must normalize like a real float, and a
    # non-numeric string must drop to None rather than raise downstream.
    for raw, expected in [("1700000099000.0", "1700000099000"), ("not-a-timestamp", None)]:
        fake_lambda.invoke_calls.clear()
        body = {
            "event": "taskCommentPosted",
            "task_id": "task-abc123",
            "list_id": IN_SCOPE_LIST_ID,
            "date": raw,
        }
        handler.handler(make_event(body), None)
        assert fake_lambda.invoke_payloads[0]["event_ts"] == expected


def test_float_date_and_object_current_status_still_parse(fake_lambda):
    # json.loads can hand back the epoch as a float, and ClickUp status
    # fields arrive as {"status": ...} objects on some surfaces — neither
    # shape may silently drop the routing signals.
    body = {
        "event": "taskCommentPosted",
        "task_id": "task-abc123",
        "list_id": IN_SCOPE_LIST_ID,
        "date": 1700000099000.0,
        "current_status": {"status": "feedback needed"},
    }
    handler.handler(make_event(body), None)

    payload = fake_lambda.invoke_payloads[0]
    assert payload["event_ts"] == "1700000099000"
    assert payload["current_status"] == "feedback needed"


def test_self_invoke_uses_event_invocation_type(fake_lambda):
    handler.handler(make_event(status_updated_body()), None)

    assert fake_lambda.invoke_calls[0]["InvocationType"] == "Event"
    assert fake_lambda.invoke_calls[0]["FunctionName"] == "autopilot-conductor-prod"


def test_missing_signature_header_returns_401_and_no_self_invoke(fake_lambda):
    body = json.dumps(status_updated_body())
    event = {"headers": {}, "body": body}

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 401
    assert fake_lambda.invoke_calls == []


def test_wrong_signature_returns_401_and_no_self_invoke(fake_lambda):
    event = make_event(status_updated_body(), signature="0" * 64)

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 401
    assert fake_lambda.invoke_calls == []


def test_non_ascii_signature_returns_401_not_500(fake_lambda):
    # hmac.compare_digest raises TypeError on non-ASCII str input. The header
    # is attacker-controlled, so a malformed signature must be a clean 401,
    # never an unhandled crash.
    event = make_event(status_updated_body(), signature="ñ" * 10)

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 401
    assert fake_lambda.invoke_calls == []


def test_missing_webhook_secret_returns_401_and_no_self_invoke(monkeypatch, fake_lambda):
    monkeypatch.delenv("AUTOPILOT_CLICKUP_WEBHOOK_SECRET", raising=False)
    event = make_event(status_updated_body())

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 401
    assert fake_lambda.invoke_calls == []


def test_webhook_secret_is_read_from_the_ai_secrets_bundle(monkeypatch, fake_lambda):
    class FakeSecretsClient:
        def get_secret_value(self, SecretId):
            assert SecretId == "AI_SECRETS_TEST"
            return {"SecretString": json.dumps({"AUTOPILOT_CLICKUP_WEBHOOK_SECRET": TEST_SECRET})}

    monkeypatch.delenv("AUTOPILOT_CLICKUP_WEBHOOK_SECRET", raising=False)
    monkeypatch.setenv("AI_SECRETS_NAME", "AI_SECRETS_TEST")
    monkeypatch.setattr(handler.ai_secrets, "_secrets_client", FakeSecretsClient)
    event = make_event(status_updated_body())

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert len(fake_lambda.invoke_calls) == 1


def test_invalid_json_body_returns_400_and_no_self_invoke(fake_lambda):
    event = {"headers": {"x-signature": sign("not json")}, "body": "not json"}

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 400
    assert fake_lambda.invoke_calls == []


# ---------------------------------------------------------------------------
# List-id scoping
# ---------------------------------------------------------------------------


def test_out_of_scope_list_id_is_acked_and_dropped(fake_lambda):
    event = make_event(status_updated_body(list_id=OUT_OF_SCOPE_LIST_ID))

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "list not in scope"
    assert fake_lambda.invoke_calls == []


def test_unset_list_ids_env_drops_all_events_and_logs(monkeypatch, fake_lambda, capsys):
    monkeypatch.delenv("AUTOPILOT_LIST_IDS", raising=False)
    event = make_event(status_updated_body())

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "list not in scope"
    assert fake_lambda.invoke_calls == []
    assert "ERROR: No AUTOPILOT_LIST_IDS configured" in capsys.readouterr().out


def test_missing_list_id_still_enqueues_for_details_fetch(fake_lambda):
    # Real ClickUp deliveries never carry a list_id — the edge must pass them
    # through to the async worker (whose details read decides scope), not
    # drop them. Dropping here would silently no-op the whole pipeline.
    event = make_event(status_updated_body(list_id=None))

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["status"] == "accepted"
    assert len(fake_lambda.invoke_calls) == 1
    assert fake_lambda.invoke_payloads[0]["list_id"] is None


def test_unrecognized_event_kind_is_acked_and_dropped(fake_lambda):
    body = status_updated_body()
    body["event"] = "taskDeleted"
    event = make_event(body)

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "not a triggering event"
    assert fake_lambda.invoke_calls == []


def test_task_created_is_acked_at_the_edge_without_enqueueing(fake_lambda):
    # The webhook subscribes to taskCreated for future use, but nothing
    # routes on it — it must be dropped at the edge, never enqueued, or every
    # created story pays a task read just to fetch details.
    body = status_updated_body()
    body["event"] = "taskCreated"
    event = make_event(body)

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "not a triggering event"
    assert fake_lambda.invoke_calls == []


def test_missing_task_id_is_acked_and_dropped(fake_lambda):
    event = make_event(status_updated_body(task_id=None))

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert fake_lambda.invoke_calls == []


# ---------------------------------------------------------------------------
# Internal async dispatch — unspoofable through the ALB
# ---------------------------------------------------------------------------


def test_internal_payload_with_headers_key_is_not_treated_as_internal(monkeypatch, fake_lambda):
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    # An ALB-wrapped attacker request always carries "headers" — even one that
    # smuggles the autopilot_async marker into its JSON body must fall through
    # to normal (and here, failing) signature verification, not the trusted
    # worker path.
    event = {"autopilot_async": True, "headers": {"x-signature": "forged"}, "body": "{}"}

    resp = handler.handler(event, None)

    assert routed == []
    assert resp["statusCode"] in (400, 401)
    assert fake_lambda.invoke_calls == []


def test_internal_payload_with_request_context_key_is_not_treated_as_internal(monkeypatch, fake_lambda):
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    event = {"autopilot_async": True, "requestContext": {}, "body": "{}", "headers": {}}

    handler.handler(event, None)

    assert routed == []
    assert fake_lambda.invoke_calls == []


def test_genuine_internal_payload_is_routed_without_reinvoking(monkeypatch, fake_lambda):
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    payload = handler.AutopilotEvent(
        kind="statusUpdated",
        task_id="task-abc123",
        list_id=IN_SCOPE_LIST_ID,
        transitions=[
            handler.StatusTransition(
                actor_user_id="42", from_status="open", to_status="in progress", transitioned_at="1700000000000"
            )
        ],
    ).to_payload()

    resp = handler.handler(payload, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["status"] == "processed"
    assert len(routed) == 1
    assert routed[0].task_id == "task-abc123"
    assert routed[0].kind == "statusUpdated"
    assert routed[0].transitions[0].to_status == "in progress"
    # The worker must never re-invoke itself.
    assert fake_lambda.invoke_calls == []


def test_invalid_internal_payload_returns_400(monkeypatch, fake_lambda):
    monkeypatch.setattr(handler, "route_event", lambda e: None)
    event = {"autopilot_async": True}  # missing task_id/kind

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 400


def test_route_event_exception_returns_500_not_a_crash(monkeypatch, fake_lambda):
    def boom(event):
        raise RuntimeError("boom")

    monkeypatch.setattr(handler, "route_event", boom)
    payload = handler.AutopilotEvent(
        kind="taskCreated", task_id="task-abc123", list_id=IN_SCOPE_LIST_ID, transitions=[]
    ).to_payload()

    resp = handler.handler(payload, None)

    assert resp["statusCode"] == 500


# ---------------------------------------------------------------------------
# Async-worker details fetch — real deliveries carry no list/status/parent
# ---------------------------------------------------------------------------


def _payload_without_details(task_id="task-abc123"):
    return handler.AutopilotEvent(
        kind="statusUpdated",
        task_id=task_id,
        list_id=None,
        transitions=[
            handler.StatusTransition(
                actor_user_id="42", from_status="open", to_status="in progress", transitioned_at="1700000000000"
            )
        ],
    ).to_payload()


def test_async_worker_fetches_details_list_status_and_parent_from_one_task_read(monkeypatch, fake_lambda):
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    reads = []

    def fake_get_task(task_id):
        reads.append(task_id)
        return {
            "id": task_id,
            "list": {"id": IN_SCOPE_LIST_ID},
            "status": {"status": "in progress"},
            "parent": "epic-9",
        }

    monkeypatch.setattr(handler.supervisor, "get_task", fake_get_task)

    resp = handler.handler(_payload_without_details(), None)

    assert resp["statusCode"] == 200
    assert reads == ["task-abc123"]
    assert len(routed) == 1
    assert routed[0].list_id == IN_SCOPE_LIST_ID
    assert routed[0].current_status == "in progress"
    assert routed[0].epic_task_id == "epic-9"


def test_async_worker_drops_event_with_loaded_details_outside_scope(monkeypatch, fake_lambda):
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    monkeypatch.setattr(
        handler.supervisor,
        "get_task",
        lambda task_id: {"id": task_id, "list": {"id": OUT_OF_SCOPE_LIST_ID}, "status": {"status": "in progress"}},
    )

    resp = handler.handler(_payload_without_details(), None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "list not in scope"
    assert routed == []


def test_async_worker_raises_when_details_read_fails(monkeypatch, fake_lambda, capsys):
    # Routing a payload whose details were never fetched would misclassify a
    # story (unknown parent)
    # as a feature card, and swallowing the failure would lose the event for
    # good (ClickUp already got its fast-ack 200; commentPosted has no sweep
    # reconstruction). Raising is what makes Lambda's async delivery retry —
    # a returned 500 would not (async invokes discard the return value).
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))

    def boom(task_id):
        raise RuntimeError("clickup down")

    monkeypatch.setattr(handler.supervisor, "get_task", boom)

    with pytest.raises(RuntimeError, match="clickup down"):
        handler.handler(_payload_without_details(), None)

    assert routed == []
    assert "ERROR: failed to fetch details for task" in capsys.readouterr().out


def test_async_worker_loads_comment_posted_current_status_from_live_read(monkeypatch, fake_lambda):
    # commentPosted is the only kind with no transitions — it routes entirely
    # on current_status, which real deliveries never carry: it must come from
    # the details read, and the parent must make the event a story.
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    monkeypatch.setattr(
        handler.supervisor,
        "get_task",
        lambda task_id: {
            "id": task_id,
            "list": {"id": IN_SCOPE_LIST_ID},
            "status": {"status": "feedback needed"},
            "parent": "epic-9",
        },
    )
    payload = handler.AutopilotEvent(
        kind="commentPosted",
        task_id="story-abc",
        list_id=None,
        transitions=[],
        event_ts="1700000099000",
        event_actor_id="150125283",
    ).to_payload()

    resp = handler.handler(payload, None)

    assert resp["statusCode"] == 200
    assert len(routed) == 1
    assert routed[0].kind == "commentPosted"
    assert routed[0].current_status == "feedback needed"
    assert routed[0].epic_task_id == "epic-9"
    # The delivery timestamp is the resume dedup key's only source — it must
    # survive the details fetch, not be replaced by anything from the task read.
    assert routed[0].event_ts == "1700000099000"
    # And the delivery's actor must survive it too: every real delivery
    # fetches details, so an actor dropped here reaches the comment-resume bot
    # filter as None and the park self-resume loop comes back.
    assert routed[0].event_actor_id == "150125283"


def test_comment_posted_without_parent_fetches_details_even_when_list_and_status_are_set(monkeypatch, fake_lambda):
    # epic_task_id None on a commentPosted payload is ambiguous — feature
    # card, or a story whose synthetic payload skipped the parent — so the
    # worker must fetch details rather than misclassify the story and drop its
    # resume trigger.
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    monkeypatch.setattr(
        handler.supervisor,
        "get_task",
        lambda task_id: {
            "id": task_id,
            "list": {"id": IN_SCOPE_LIST_ID},
            "status": {"status": "feedback needed"},
            "parent": "epic-9",
        },
    )
    payload = handler.AutopilotEvent(
        kind="commentPosted",
        task_id="story-abc",
        list_id=IN_SCOPE_LIST_ID,
        transitions=[],
        current_status="feedback needed",
        event_ts="1700000099000",
    ).to_payload()

    handler.handler(payload, None)

    assert len(routed) == 1
    assert routed[0].epic_task_id == "epic-9"


def test_details_fetch_reads_latest_comment_for_bot_authored_comment_posted(monkeypatch, fake_lambda):
    # The self-resume guard's Slack-relay exemption (router.is_slack_relay_comment)
    # is the ONLY consumer of latest_comment_text — it only matters when the
    # actor IS the bot, so this is the one case that pays the extra read.
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    monkeypatch.setattr(
        handler.supervisor,
        "get_task",
        lambda task_id: {"id": task_id, "list": {"id": IN_SCOPE_LIST_ID}, "status": {"status": "feedback needed"}},
    )
    comment_reads = []

    def fake_get_task_comments(task_id):
        comment_reads.append(task_id)
        return [{"comment_text": "[autopilot:slack-answer from U123] fix it", "date": "1700000099000"}]

    monkeypatch.setattr(handler.supervisor, "get_task_comments", fake_get_task_comments)
    monkeypatch.setenv("AUTOPILOT_BOT_USER_ID", "bot-42")
    payload = handler.AutopilotEvent(
        kind="commentPosted",
        task_id="story-abc",
        list_id=None,
        transitions=[],
        event_ts="1700000099000",
        event_actor_id="bot-42",
    ).to_payload()

    handler.handler(payload, None)

    assert comment_reads == ["story-abc"]
    assert len(routed) == 1
    assert routed[0].latest_comment_text == "[autopilot:slack-answer from U123] fix it"


def test_details_fetch_skips_the_comment_read_for_a_human_actor(monkeypatch, fake_lambda):
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    monkeypatch.setattr(
        handler.supervisor,
        "get_task",
        lambda task_id: {"id": task_id, "list": {"id": IN_SCOPE_LIST_ID}, "status": {"status": "feedback needed"}},
    )

    def boom(task_id):
        raise AssertionError("a human comment never needs the latest-comment-text read")

    monkeypatch.setattr(handler.supervisor, "get_task_comments", boom)
    monkeypatch.setenv("AUTOPILOT_BOT_USER_ID", "bot-42")
    payload = handler.AutopilotEvent(
        kind="commentPosted",
        task_id="story-abc",
        list_id=None,
        transitions=[],
        event_ts="1700000099000",
        event_actor_id="human-7",
    ).to_payload()

    resp = handler.handler(payload, None)

    assert resp["statusCode"] == 200
    assert len(routed) == 1
    assert routed[0].latest_comment_text is None


def test_details_fetch_raises_when_the_comment_read_fails_for_a_bot_actor(monkeypatch, fake_lambda, capsys):
    # Same retry contract as the task read: silently dropping this would
    # permanently drop a real relayed Slack answer with no retry path.
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    monkeypatch.setattr(
        handler.supervisor,
        "get_task",
        lambda task_id: {"id": task_id, "list": {"id": IN_SCOPE_LIST_ID}, "status": {"status": "feedback needed"}},
    )

    def boom(task_id):
        raise RuntimeError("clickup down")

    monkeypatch.setattr(handler.supervisor, "get_task_comments", boom)
    monkeypatch.setenv("AUTOPILOT_BOT_USER_ID", "bot-42")
    payload = handler.AutopilotEvent(
        kind="commentPosted",
        task_id="story-abc",
        list_id=None,
        transitions=[],
        event_ts="1700000099000",
        event_actor_id="bot-42",
    ).to_payload()

    with pytest.raises(RuntimeError, match="clickup down"):
        handler.handler(payload, None)

    assert routed == []


def test_async_worker_raises_when_task_with_fetched_details_has_no_readable_list(monkeypatch, fake_lambda, capsys):
    # A successful read whose list field is unreadable must not fall through
    # to the scope gate — None reads as "not in scope" and the event would be
    # silently lost with a misleading log. Same contract as a failed read.
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    monkeypatch.setattr(
        handler.supervisor,
        "get_task",
        lambda task_id: {"id": task_id, "status": {"status": "in progress"}},
    )

    with pytest.raises(RuntimeError, match="no list id"):
        handler.handler(_payload_without_details(), None)

    assert routed == []
    assert "has no readable list id" in capsys.readouterr().out


def test_async_worker_scope_gate_applies_to_payloads_that_already_carry_details(monkeypatch, fake_lambda):
    # A payload that already names its list (console invoke, test) must not
    # bypass the scope gate the edge applies to ALB-routed requests.
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))
    payload = handler.AutopilotEvent(
        kind="statusUpdated", task_id="task-abc123", list_id=OUT_OF_SCOPE_LIST_ID, transitions=[]
    ).to_payload()

    resp = handler.handler(payload, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "list not in scope"
    assert routed == []


def test_async_worker_skips_the_details_fetch_when_payload_carries_list_id(monkeypatch, fake_lambda):
    routed = []
    monkeypatch.setattr(handler, "route_event", lambda e: routed.append(e))

    def boom(task_id):
        raise AssertionError("details read must not happen for a payload that names its list")

    monkeypatch.setattr(handler.supervisor, "get_task", boom)
    payload = handler.AutopilotEvent(
        kind="statusUpdated", task_id="task-abc123", list_id=IN_SCOPE_LIST_ID, transitions=[]
    ).to_payload()

    resp = handler.handler(payload, None)

    assert resp["statusCode"] == 200
    assert len(routed) == 1


# ---------------------------------------------------------------------------
# Self-invoke failure handling
# ---------------------------------------------------------------------------


def test_self_invoke_failure_returns_500(fake_lambda):
    fake_lambda.exception = RuntimeError("Lambda control plane unavailable")

    resp = handler.handler(make_event(status_updated_body()), None)

    assert resp["statusCode"] == 500


def test_self_invoke_unavailable_without_function_name_returns_500(monkeypatch, fake_lambda):
    monkeypatch.delenv("AWS_LAMBDA_FUNCTION_NAME", raising=False)

    resp = handler.handler(make_event(status_updated_body()), None)

    assert resp["statusCode"] == 500
    assert fake_lambda.invoke_calls == []


# ---------------------------------------------------------------------------
# Self-invoke botocore config — the max_attempts trap
# ---------------------------------------------------------------------------


def test_lambda_client_uses_fast_ack_timeouts(boto3_factory):
    handler.handler(make_event(status_updated_body()), None)

    lambda_calls = [kwargs for service, kwargs in boto3_factory.client_calls if service == "lambda"]
    assert len(lambda_calls) == 1
    config = lambda_calls[0]["config"]
    assert config.connect_timeout == 2
    assert config.read_timeout == 5
    assert config.retries == {"total_max_attempts": 1}


def test_lambda_client_config_resolves_to_a_single_total_attempt():
    # BEHAVIORAL, not just a dict pin: build a REAL botocore client from the
    # handler's constant and assert the RESOLVED retry budget. botocore's
    # legacy mode normalizes retries into {"total_max_attempts": N, ...} where
    # N counts the initial call — {"max_attempts": 1} would silently resolve
    # to total_max_attempts=2 (one full SDK retry), which this test catches.
    import boto3.session

    real_client = boto3.session.Session(
        region_name="us-west-2",
        aws_access_key_id="testing",
        aws_secret_access_key="testing",
    ).client("lambda", config=handler.LAMBDA_CLIENT_CONFIG)

    assert real_client.meta.config.retries["total_max_attempts"] == 1


def test_lambda_client_is_cached_across_invocations(boto3_factory):
    handler.handler(make_event(status_updated_body()), None)
    handler.handler(make_event(status_updated_body()), None)

    lambda_calls = [kwargs for service, kwargs in boto3_factory.client_calls if service == "lambda"]
    assert len(lambda_calls) == 1


# ---------------------------------------------------------------------------
# ENG-11150 — Slack ingress edge: signature verification, challenge, fast-ack
# ---------------------------------------------------------------------------

SLACK_SECRET = "test-slack-signing-secret"
SLACK_CHANNEL_ID = "C-AUTOPILOT"


@pytest.fixture(autouse=True)
def slack_signing_secret_env(monkeypatch):
    monkeypatch.setenv("AUTOPILOT_SLACK_SIGNING_SECRET", SLACK_SECRET)


@pytest.fixture(autouse=True)
def slack_channel_env(monkeypatch):
    monkeypatch.setenv("AUTOPILOT_SLACK_CHANNEL", SLACK_CHANNEL_ID)


def sign_slack(raw_body: str, timestamp: str, secret: str = SLACK_SECRET) -> str:
    basestring = f"v0:{timestamp}:{raw_body}"
    return "v0=" + hmac.new(secret.encode(), basestring.encode(), hashlib.sha256).hexdigest()


def slack_message_body(
    channel=SLACK_CHANNEL_ID,
    ts="1700000100.000100",
    thread_ts="1700000000.000000",
    user="U-HUMAN",
    text="use option B",
    event_id="Ev123",
    bot_id=None,
):
    inner: dict = {"type": "message", "channel": channel, "ts": ts, "text": text, "user": user}
    if thread_ts is not None:
        inner["thread_ts"] = thread_ts
    if bot_id is not None:
        inner["bot_id"] = bot_id
    return {"type": "event_callback", "event_id": event_id, "event": inner}


def make_slack_event(body_dict: dict, timestamp: str | None = None, signature: str | None = None) -> dict:
    body = json.dumps(body_dict)
    if timestamp is None:
        timestamp = str(int(time.time()))
    if signature is None:
        signature = sign_slack(body, timestamp)
    return {
        "path": "/autopilot/slack",
        "headers": {"x-slack-request-timestamp": timestamp, "x-slack-signature": signature},
        "body": body,
    }


def test_slack_url_verification_is_answered_in_path(fake_lambda):
    body = {"type": "url_verification", "challenge": "abc123"}
    event = make_slack_event(body)

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["challenge"] == "abc123"
    assert fake_lambda.invoke_calls == []


def test_slack_valid_signature_relayable_reply_acks_fast_and_self_invokes_once(fake_lambda):
    event = make_slack_event(slack_message_body())

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["status"] == "accepted"
    assert len(fake_lambda.invoke_calls) == 1
    payload = fake_lambda.invoke_payloads[0]
    assert payload["autopilot_slack_async"] is True
    assert payload["channel"] == SLACK_CHANNEL_ID
    assert payload["text"] == "use option B"
    assert payload["event_id"] == "Ev123"


def test_slack_missing_signature_returns_401_and_no_self_invoke(fake_lambda):
    event = make_slack_event(slack_message_body())
    del event["headers"]["x-slack-signature"]

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 401
    assert fake_lambda.invoke_calls == []


def test_slack_wrong_signature_returns_401_and_no_self_invoke(fake_lambda):
    body = json.dumps(slack_message_body())
    timestamp = "1700000100"
    event = {
        "path": "/autopilot/slack",
        "headers": {"x-slack-request-timestamp": timestamp, "x-slack-signature": "v0=" + "0" * 64},
        "body": body,
    }

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 401
    assert fake_lambda.invoke_calls == []


def test_slack_stale_timestamp_returns_401(fake_lambda):
    body = json.dumps(slack_message_body())
    stale_timestamp = str(int(time.time()) - 10 * 60)
    event = {
        "path": "/autopilot/slack",
        "headers": {
            "x-slack-request-timestamp": stale_timestamp,
            "x-slack-signature": sign_slack(body, stale_timestamp),
        },
        "body": body,
    }

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 401
    assert fake_lambda.invoke_calls == []


def test_slack_missing_signing_secret_returns_401(monkeypatch, fake_lambda):
    monkeypatch.delenv("AUTOPILOT_SLACK_SIGNING_SECRET", raising=False)
    event = make_slack_event(slack_message_body())

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 401
    assert fake_lambda.invoke_calls == []


def test_slack_invalid_json_body_returns_400(fake_lambda):
    timestamp = str(int(time.time()))
    event = {
        "path": "/autopilot/slack",
        "headers": {"x-slack-request-timestamp": timestamp, "x-slack-signature": sign_slack("not json", timestamp)},
        "body": "not json",
    }

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 400
    assert fake_lambda.invoke_calls == []


def test_slack_bot_message_is_dropped_at_the_edge_without_a_self_invoke(fake_lambda):
    event = make_slack_event(slack_message_body(bot_id="B-SELF"))

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "not a relayable Slack reply"
    assert fake_lambda.invoke_calls == []


def test_slack_non_thread_message_is_dropped_at_the_edge(fake_lambda):
    event = make_slack_event(slack_message_body(thread_ts=None))

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "not a relayable Slack reply"
    assert fake_lambda.invoke_calls == []


def test_slack_message_in_another_channel_is_dropped_at_the_edge(fake_lambda):
    event = make_slack_event(slack_message_body(channel="C-SOME-OTHER"))

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "not a relayable Slack reply"
    assert fake_lambda.invoke_calls == []


def test_slack_message_edit_subtype_is_ignored(fake_lambda):
    body = slack_message_body()
    body["event"]["subtype"] = "message_changed"
    event = make_slack_event(body)

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "not a triggering Slack event"
    assert fake_lambda.invoke_calls == []


def test_slack_thread_broadcast_reply_is_still_relayable(fake_lambda):
    # "Also send to #channel" sets subtype=thread_broadcast on an otherwise
    # ordinary human thread reply — it must not be dropped like a real
    # edit/deletion/bot subtype is.
    body = slack_message_body()
    body["event"]["subtype"] = "thread_broadcast"
    event = make_slack_event(body)

    resp = handler.handler(event, None)

    assert resp["statusCode"] == 200
    assert response_body(resp)["status"] == "accepted"
    assert len(fake_lambda.invoke_calls) == 1


# ---------------------------------------------------------------------------
# ENG-11150 — Slack async worker: dedup, thread-root check, relay
# ---------------------------------------------------------------------------


def _slack_async_payload(**overrides):
    payload = {
        "autopilot_slack_async": True,
        "channel": SLACK_CHANNEL_ID,
        "ts": "1700000100.000100",
        "thread_ts": "1700000000.000000",
        "user_id": "U-HUMAN",
        "bot_id": None,
        "text": "use option B",
        "event_id": "Ev123",
    }
    payload.update(overrides)
    return payload


@pytest.fixture(autouse=True)
def dedup_table_env(monkeypatch):
    monkeypatch.setenv("AUTOPILOT_DEDUP_TABLE", "autopilot-dedup-test")


@pytest.fixture(autouse=True)
def no_relay_retry_backoff(monkeypatch):
    # _retry_relay_call sleeps between attempts in production; tests that
    # exercise the exhausted-retries path would otherwise burn several real
    # seconds for no reason.
    monkeypatch.setattr(handler.time, "sleep", lambda seconds: None)


class FakeDynamoDBForSlack:
    def __init__(self):
        self.items: dict[str, dict] = {}

    def put_item(self, **kwargs):
        from botocore.exceptions import ClientError

        pk = kwargs["Item"]["pk"]["S"]
        if pk in self.items:
            raise ClientError({"Error": {"Code": "ConditionalCheckFailedException"}}, "PutItem")
        self.items[pk] = kwargs["Item"]


@pytest.fixture
def fake_dynamodb(monkeypatch):
    fake = FakeDynamoDBForSlack()
    monkeypatch.setattr(handler.dispatch, "get_dynamodb_client", lambda: fake)
    return fake


def test_slack_async_worker_relays_a_reply_to_a_known_ping(monkeypatch, fake_dynamodb):
    monkeypatch.setattr(
        handler.supervisor,
        "slack_conversations_replies",
        lambda channel, thread_ts: [{"text": "Autopilot parked <https://app.clickup.com/t/task-abc|a card>: q?"}],
    )
    relayed = []
    monkeypatch.setattr(
        handler.supervisor, "create_task_comment", lambda task_id, text: relayed.append((task_id, text))
    )

    resp = handler.handle_slack_async_processing(_slack_async_payload())

    assert resp["statusCode"] == 200
    assert response_body(resp)["task_id"] == "task-abc"
    assert relayed == [("task-abc", "[autopilot:slack-answer from U-HUMAN] use option B")]


def test_slack_async_worker_ignores_a_reply_whose_thread_root_is_not_a_ping(monkeypatch, fake_dynamodb):
    monkeypatch.setattr(
        handler.supervisor, "slack_conversations_replies", lambda channel, thread_ts: [{"text": "just chatting"}]
    )
    relayed = []
    monkeypatch.setattr(handler.supervisor, "create_task_comment", lambda task_id, text: relayed.append(task_id))

    resp = handler.handle_slack_async_processing(_slack_async_payload())

    assert resp["statusCode"] == 200
    assert response_body(resp)["skipped"] == "thread root is not an autopilot ping"
    assert relayed == []


def test_slack_async_worker_redelivery_of_the_same_event_relays_once(monkeypatch, fake_dynamodb):
    monkeypatch.setattr(
        handler.supervisor,
        "slack_conversations_replies",
        lambda channel, thread_ts: [{"text": "Autopilot parked <https://app.clickup.com/t/task-abc|a card>: q?"}],
    )
    relayed = []
    monkeypatch.setattr(handler.supervisor, "create_task_comment", lambda task_id, text: relayed.append(task_id))

    handler.handle_slack_async_processing(_slack_async_payload())
    handler.handle_slack_async_processing(_slack_async_payload())

    assert relayed == ["task-abc"]


def test_slack_async_worker_thread_read_failure_returns_500_and_does_not_relay(monkeypatch, fake_dynamodb):
    calls = []

    def boom(channel, thread_ts):
        calls.append(1)
        raise RuntimeError("slack down")

    monkeypatch.setattr(handler.supervisor, "slack_conversations_replies", boom)
    relayed = []
    monkeypatch.setattr(handler.supervisor, "create_task_comment", lambda task_id, text: relayed.append(task_id))

    resp = handler.handle_slack_async_processing(_slack_async_payload())

    assert resp["statusCode"] == 500
    assert relayed == []
    # A SUSTAINED failure (every attempt raises) exhausts the bounded retry
    # and still gives up — this is the "not a blip" case, distinct from the
    # transient-blip-then-succeeds case below.
    assert len(calls) == handler.SLACK_RELAY_RETRY_ATTEMPTS


def test_slack_async_worker_survives_one_transient_thread_read_failure(monkeypatch, fake_dynamodb):
    # ENG-11150 fix: a single transient blip on conversations.replies must
    # not permanently drop the answer — this Lambda's async invocations get
    # ZERO platform retries (maximum_retry_attempts = 0) and Slack already
    # has its 200 from the fast-ack edge, so a bounded retry inside THIS
    # invocation is the only thing that can recover it.
    calls = []

    def flaky(channel, thread_ts):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("transient slack 5xx")
        return [{"text": "Autopilot parked <https://app.clickup.com/t/task-abc|a card>: q?"}]

    monkeypatch.setattr(handler.supervisor, "slack_conversations_replies", flaky)
    relayed = []
    monkeypatch.setattr(
        handler.supervisor, "create_task_comment", lambda task_id, text: relayed.append((task_id, text))
    )

    resp = handler.handle_slack_async_processing(_slack_async_payload())

    assert resp["statusCode"] == 200
    assert len(calls) == 2
    assert relayed == [("task-abc", "[autopilot:slack-answer from U-HUMAN] use option B")]


def test_slack_async_worker_survives_one_transient_comment_post_failure(monkeypatch, fake_dynamodb):
    monkeypatch.setattr(
        handler.supervisor,
        "slack_conversations_replies",
        lambda channel, thread_ts: [{"text": "Autopilot parked <https://app.clickup.com/t/task-abc|a card>: q?"}],
    )
    calls = []

    def flaky(task_id, text):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("transient clickup 5xx")

    monkeypatch.setattr(handler.supervisor, "create_task_comment", flaky)

    resp = handler.handle_slack_async_processing(_slack_async_payload())

    assert resp["statusCode"] == 200
    assert len(calls) == 2


def test_slack_async_worker_comment_post_failure_exhausted_returns_500(monkeypatch, fake_dynamodb):
    monkeypatch.setattr(
        handler.supervisor,
        "slack_conversations_replies",
        lambda channel, thread_ts: [{"text": "Autopilot parked <https://app.clickup.com/t/task-abc|a card>: q?"}],
    )

    def boom(task_id, text):
        raise RuntimeError("clickup down for good")

    monkeypatch.setattr(handler.supervisor, "create_task_comment", boom)

    resp = handler.handle_slack_async_processing(_slack_async_payload())

    assert resp["statusCode"] == 500


def test_slack_async_worker_never_logs_the_reply_text(monkeypatch, fake_dynamodb, capsys):
    monkeypatch.setattr(
        handler.supervisor,
        "slack_conversations_replies",
        lambda channel, thread_ts: [{"text": "Autopilot parked <https://app.clickup.com/t/task-abc|a card>: q?"}],
    )
    monkeypatch.setattr(handler.supervisor, "create_task_comment", lambda task_id, text: None)
    secret_text = "super-secret-reply-content-xyz"

    handler.handle_slack_async_processing(_slack_async_payload(text=secret_text))

    assert secret_text not in capsys.readouterr().out
