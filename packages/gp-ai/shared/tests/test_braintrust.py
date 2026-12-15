import os
import threading
import pytest
from unittest.mock import MagicMock, patch, call

from shared.braintrust import (
    BraintrustClient,
    NoOpSpan,
    flatten_prompt_messages,
    init_braintrust,
    traced_llm_call,
    load_prompt_from_braintrust,
    flush_logs,
    is_enabled,
    get_client,
    get_prompt_fallback_reason,
    get_prompt_source,
    trace_pipeline,
)


class FakeSpan:
    def __init__(self, name: str):
        self.name = name
        self.inputs: list[dict] = []
        self.outputs: list[dict] = []
        self.metadatas: list[list] = []
        self.tags: list[list] = []
        self.enter_count = 0
        self.exit_count = 0
        self.exit_exc_infos: list[tuple] = []

    def log(self, input=None, output=None, metadata=None, tags=None, **kwargs):
        if input is not None:
            self.inputs.append(input)
        if output is not None:
            self.outputs.append(output)
        if metadata is not None:
            self.metadatas.append(metadata)
        if tags is not None:
            self.tags.append(tags)

    def __enter__(self):
        self.enter_count += 1
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        self.exit_count += 1
        self.exit_exc_infos.append((exc_type, exc_val, exc_tb))
        return False


class FakeBraintrustLogger:
    def __init__(self):
        self.spans: list[FakeSpan] = []
        self.flush_count = 0

    def start_span(self, name, type=None):
        span = FakeSpan(name)
        span.type = type
        self.spans.append(span)
        return span

    def flush(self):
        self.flush_count += 1

    def span_named(self, name: str) -> FakeSpan:
        matches = [s for s in self.spans if s.name == name]
        assert matches, f"no span named {name!r}, have {[s.name for s in self.spans]}"
        return matches[-1]


class FakeBraintrustModule:
    def __init__(self):
        self.logger = FakeBraintrustLogger()
        self.init_calls: list[dict] = []
        self.load_prompt_calls: list[dict] = []
        self.prompt_to_return = None

    def init_logger(self, project=None, api_key=None):
        self.init_calls.append({"project": project, "api_key": api_key})
        return self.logger

    def load_prompt(self, project=None, slug=None):
        self.load_prompt_calls.append({"project": project, "slug": slug})
        return self.prompt_to_return


@pytest.fixture(autouse=True)
def reset_braintrust():
    BraintrustClient.reset_instance()
    yield
    BraintrustClient.reset_instance()


@pytest.fixture
def no_api_key(monkeypatch):
    monkeypatch.delenv("BRAINTRUST_API_KEY", raising=False)


class TestInitBraintrust:
    def test_project_is_required(self):
        with pytest.raises(TypeError):
            init_braintrust()

    def test_disabled_without_api_key(self, no_api_key):
        result = init_braintrust(project="test-project")
        assert result is False
        assert is_enabled() is False

    def test_enabled_with_api_key(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_logger = MagicMock()
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            result = init_braintrust(project="test-project")

            assert result is True
            assert is_enabled() is True
            mock_braintrust.init_logger.assert_called_once_with(
                project="test-project",
                api_key="test-key"
            )

    def test_singleton_ignores_different_project(self, no_api_key):
        init_braintrust(project="project-1")
        init_braintrust(project="project-2")

        assert get_client().get_project() == "project-1"

    def test_get_project_returns_configured_project(self, no_api_key):
        init_braintrust(project="my-project")
        assert get_client().get_project() == "my-project"


class TestTracedLlmCall:
    def test_passthrough_when_disabled(self, no_api_key):
        init_braintrust(project="test")

        result = traced_llm_call(
            name="test-call",
            input_data={"input": "test"},
            llm_call_fn=lambda: "llm-response"
        )

        assert result == "llm-response"

    def test_returns_llm_result_when_enabled(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")
        fake_braintrust = FakeBraintrustModule()

        with patch.dict("sys.modules", {"braintrust": fake_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            result = traced_llm_call(
                name="test-call",
                input_data={"input": "test"},
                llm_call_fn=lambda: {"response": "hello"}
            )

        assert result == {"response": "hello"}
        span = fake_braintrust.logger.span_named("test-call")
        assert span.inputs == [{"input": "test"}]
        assert span.outputs == [{"response": "hello"}]
        assert span.tags == [[]]
        assert span.metadatas == [{}]


class TestLoadPromptFromBraintrust:
    def test_uses_fallback_when_disabled(self, no_api_key):
        init_braintrust(project="test")

        result = load_prompt_from_braintrust(
            prompt_name="test-prompt",
            fallback_prompt="Hello {name}!",
            variables={"name": "World"}
        )

        assert result == "Hello World!"

    def test_uses_fallback_without_variables(self, no_api_key):
        init_braintrust(project="test")

        result = load_prompt_from_braintrust(
            prompt_name="test-prompt",
            fallback_prompt="Static prompt"
        )

        assert result == "Static prompt"

    def test_handles_missing_variable_gracefully(self, no_api_key):
        init_braintrust(project="test")

        result = load_prompt_from_braintrust(
            prompt_name="test-prompt",
            fallback_prompt="Hello {name} and {missing}!",
            variables={"name": "World"}
        )

        assert result == "Hello World and {missing}!"

    def test_loads_prompt_from_braintrust_when_enabled(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_prompt = MagicMock()
        mock_prompt.build.return_value = "Prompt from Braintrust with value: test-value"

        mock_logger = MagicMock()
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger
        mock_braintrust.load_prompt.return_value = mock_prompt

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test-project")

            result = load_prompt_from_braintrust(
                prompt_name="my-prompt",
                fallback_prompt="Fallback {var}",
                variables={"var": "test-value"}
            )

            assert result == "Prompt from Braintrust with value: test-value"
            mock_braintrust.load_prompt.assert_called_once_with(
                project="test-project",
                slug="my-prompt"
            )
            mock_prompt.build.assert_called_once_with(var="test-value", strict=True)

    def test_loads_prompt_returns_fallback_when_prompt_not_found(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_logger = MagicMock()
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger
        mock_braintrust.load_prompt.return_value = None

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            result = load_prompt_from_braintrust(
                prompt_name="missing-prompt",
                fallback_prompt="Fallback: {name}",
                variables={"name": "World"}
            )

            assert result == "Fallback: World"

    def test_falls_back_when_hosted_prompt_misses_a_variable(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_prompt = MagicMock()
        mock_prompt.build.side_effect = ValueError("Template rendering failed: Could not find key 'messages'")

        mock_logger = MagicMock()
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger
        mock_braintrust.load_prompt.return_value = mock_prompt

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            result = load_prompt_from_braintrust(
                prompt_name="cluster-analysis",
                fallback_prompt="Messages:\n{examples_text}",
                variables={"examples_text": "- pothole on Elm"}
            )

            assert result == "Messages:\n- pothole on Elm"
            mock_prompt.build.assert_called_once_with(examples_text="- pothole on Elm", strict=True)

    def test_loads_prompt_handles_messages_response(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_message1 = MagicMock()
        mock_message1.content = "System message"
        mock_message2 = {"content": "User message"}

        mock_rendered = MagicMock()
        mock_rendered.messages = [mock_message1, mock_message2]

        mock_prompt = MagicMock()
        mock_prompt.build.return_value = mock_rendered

        mock_logger = MagicMock()
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger
        mock_braintrust.load_prompt.return_value = mock_prompt

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            result = load_prompt_from_braintrust(
                prompt_name="chat-prompt",
                fallback_prompt="fallback"
            )

            assert result == "System message\nUser message"


class TestPromptSource:
    def test_unset_before_load_prompt_is_called(self, no_api_key):
        init_braintrust(project="test")

        assert get_prompt_source("never-loaded") is None

    def test_fallback_when_disabled(self, no_api_key):
        init_braintrust(project="test")

        load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

        assert get_prompt_source("cluster-analysis") == "fallback"

    def test_fallback_when_prompt_not_found(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.return_value = None

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

            assert get_prompt_source("cluster-analysis") == "fallback"

    def test_fallback_when_strict_build_raises(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_prompt = MagicMock()
        mock_prompt.build.side_effect = ValueError("Template rendering failed: Could not find key 'messages'")
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.return_value = mock_prompt

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

            assert get_prompt_source("cluster-analysis") == "fallback"

    def test_hosted_when_build_succeeds(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_prompt = MagicMock()
        mock_prompt.build.return_value = "Prompt from Braintrust"
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.return_value = mock_prompt

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

            assert get_prompt_source("cluster-analysis") == "hosted"

    def test_tracks_sources_per_prompt_name_independently(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_prompt = MagicMock()
        mock_prompt.build.return_value = "Prompt from Braintrust"
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.side_effect = lambda project, slug: (
            mock_prompt if slug == "found-prompt" else None
        )

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="found-prompt", fallback_prompt="fallback")
            load_prompt_from_braintrust(prompt_name="missing-prompt", fallback_prompt="fallback")

            assert get_prompt_source("found-prompt") == "hosted"
            assert get_prompt_source("missing-prompt") == "fallback"

    def test_stays_fallback_once_recorded_even_if_a_later_call_renders_hosted(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_prompt = MagicMock()
        # First cluster's build raises (strict mode, a missing placeholder);
        # a later cluster's build for the same prompt name succeeds.
        mock_prompt.build.side_effect = [
            ValueError("Template rendering failed: Could not find key 'messages'"),
            "Prompt from Braintrust",
        ]
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.return_value = mock_prompt

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")
            assert get_prompt_source("cluster-analysis") == "fallback"

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

            assert get_prompt_source("cluster-analysis") == "fallback"


def _fetch_failed_error() -> ValueError:
    """The error a prompt fetch that never lands leaves behind, in the shape
    `braintrust` 0.17 produces (reproduced against the SDK with a rejected
    key): a not-found `ValueError` chaining the HTTP error."""
    server_error = ValueError(
        "Invalid API key sk******************ro: [401] Invalid API Key "
        "[request_id=pdx1::abc-1796411496871]"
    )
    try:
        raise ValueError(
            "Prompt feedback-cluster-analysis (version latest) not found in "
            "hierarchical-discovery (not found on server or in local cache): "
            "'Cache key not found: hierarchical-discovery:feedback-cluster-analysis:latest'"
        ) from server_error
    except ValueError as error:
        return error


def _strict_refusal_error() -> ValueError:
    """The error strict mode raises for a placeholder the variables do not
    cover, in the shape `braintrust` 0.17 produces: raised bare, no cause."""
    return ValueError("Template rendering failed: Could not find key 'messages'")


class LazyPrompt:
    """A prompt object whose fetch runs on first metadata access, like the
    SDK's `braintrust.logger.Prompt` (a `LazyValue` around the HTTP call).
    `load_prompt` returns it without touching the network."""

    def __init__(self, fetch_error=None, build_error=None, rendered="Prompt from Braintrust"):
        self._fetch_error = fetch_error
        self._build_error = build_error
        self._rendered = rendered
        self.build_calls: list[dict] = []

    @property
    def slug(self):
        if self._fetch_error is not None:
            raise self._fetch_error
        return "feedback-cluster-analysis"

    def build(self, **kwargs):
        self.build_calls.append(kwargs)
        if self._build_error is not None:
            raise self._build_error
        return self._rendered


def _load_with_prompt(monkeypatch, prompt):
    """Run `load_prompt_from_braintrust` against an enabled client whose
    `load_prompt` hands back `prompt` without fetching."""
    monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

    mock_braintrust = MagicMock()
    mock_braintrust.init_logger.return_value = MagicMock()
    mock_braintrust.load_prompt.return_value = prompt

    with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
        BraintrustClient.reset_instance()
        init_braintrust(project="hierarchical-discovery")

    return load_prompt_from_braintrust(
        prompt_name="feedback-cluster-analysis",
        fallback_prompt="fallback: {name}",
        variables={"name": "World"},
    )


class TestPromptFallbackReason:
    def test_unset_before_load_prompt_is_called(self, no_api_key):
        init_braintrust(project="test")

        assert get_prompt_fallback_reason("never-loaded") is None

    def test_unavailable_when_no_api_key_is_configured(self, no_api_key):
        init_braintrust(project="test")

        load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

        assert get_prompt_fallback_reason("cluster-analysis") == "unavailable"

    def test_unavailable_when_the_prompt_cannot_be_fetched(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.return_value = None

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

            assert get_prompt_fallback_reason("cluster-analysis") == "unavailable"

    def test_unavailable_when_the_load_raises(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.side_effect = ValueError("Invalid API Key [401]")

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

            assert get_prompt_fallback_reason("cluster-analysis") == "unavailable"

    def test_mismatch_when_strict_build_refuses_the_variables(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_prompt = MagicMock()
        mock_prompt.build.side_effect = ValueError("Template rendering failed: Could not find key 'messages'")
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.return_value = mock_prompt

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

            assert get_prompt_fallback_reason("cluster-analysis") == "mismatch"

    # The SDK defers its fetch to `build()`, so a rejected key, a network
    # failure and a missing slug all raise there -- in the same place a
    # strict-mode refusal raises. These pin the shape each one really takes.

    def test_unavailable_when_a_rejected_key_surfaces_at_build_time(self, monkeypatch):
        prompt = LazyPrompt(fetch_error=_fetch_failed_error())

        result = _load_with_prompt(monkeypatch, prompt)

        assert result == "fallback: World"
        assert get_prompt_fallback_reason("feedback-cluster-analysis") == "unavailable"

    def test_a_failed_fetch_never_reaches_build(self, monkeypatch):
        prompt = LazyPrompt(fetch_error=_fetch_failed_error())

        _load_with_prompt(monkeypatch, prompt)

        assert prompt.build_calls == []

    def test_unavailable_when_the_slug_does_not_exist(self, monkeypatch):
        prompt = LazyPrompt(
            fetch_error=ValueError(
                "Prompt feedback-cluster-analysis not found in project hierarchical-discovery."
            )
        )

        result = _load_with_prompt(monkeypatch, prompt)

        assert result == "fallback: World"
        assert get_prompt_fallback_reason("feedback-cluster-analysis") == "unavailable"

    def test_unavailable_when_a_deferred_fetch_still_fails_inside_build(self, monkeypatch):
        # A prompt shape with no metadata to read: the safety net recognizes
        # the fetch failure by its chained cause, not by its text.
        class NoMetadataPrompt:
            def build(self, **kwargs):
                raise _fetch_failed_error()

        _load_with_prompt(monkeypatch, NoMetadataPrompt())

        assert get_prompt_fallback_reason("feedback-cluster-analysis") == "unavailable"

    def test_mismatch_when_strict_mode_refuses_the_variables(self, monkeypatch):
        prompt = LazyPrompt(build_error=_strict_refusal_error())

        result = _load_with_prompt(monkeypatch, prompt)

        assert result == "fallback: World"
        assert get_prompt_fallback_reason("feedback-cluster-analysis") == "mismatch"

    def test_none_when_a_lazy_prompt_fetches_and_renders_hosted(self, monkeypatch):
        prompt = LazyPrompt(rendered={"messages": [{"role": "system", "content": "hosted"}]})

        result = _load_with_prompt(monkeypatch, prompt)

        assert result == "hosted"
        assert get_prompt_fallback_reason("feedback-cluster-analysis") is None

    def test_none_when_the_prompt_renders_hosted(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_prompt = MagicMock()
        mock_prompt.build.return_value = "Prompt from Braintrust"
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.return_value = mock_prompt

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

            assert get_prompt_fallback_reason("cluster-analysis") is None

    def test_first_reason_wins_across_repeated_calls(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_prompt = MagicMock()
        # First cluster cannot fetch the prompt at all; a later cluster's
        # build raises on the variables. The run reports the first failure.
        mock_prompt.build.side_effect = ValueError("Could not find key 'messages'")
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = MagicMock()
        mock_braintrust.load_prompt.side_effect = [None, mock_prompt]

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")
            load_prompt_from_braintrust(prompt_name="cluster-analysis", fallback_prompt="fallback")

            assert get_prompt_fallback_reason("cluster-analysis") == "unavailable"


class TestSerializeOutput:
    def test_serialize_none(self, no_api_key):
        init_braintrust(project="test")
        client = get_client()

        assert client._serialize_output(None) == {"result": None}

    def test_serialize_dict(self, no_api_key):
        init_braintrust(project="test")
        client = get_client()

        assert client._serialize_output({"key": "value"}) == {"key": "value"}

    def test_serialize_primitives(self, no_api_key):
        init_braintrust(project="test")
        client = get_client()

        assert client._serialize_output("string") == {"result": "string"}
        assert client._serialize_output(123) == {"result": 123}
        assert client._serialize_output(True) == {"result": True}

    def test_serialize_list(self, no_api_key):
        init_braintrust(project="test")
        client = get_client()

        assert client._serialize_output([1, 2, 3]) == {"result": [1, 2, 3]}

    def test_serialize_pydantic_model(self, no_api_key):
        from pydantic import BaseModel

        class TestModel(BaseModel):
            name: str
            value: int

        init_braintrust(project="test")
        client = get_client()

        model = TestModel(name="test", value=123)
        assert client._serialize_output(model) == {"name": "test", "value": 123}


class TestEdgeCases:
    def test_traced_call_propagates_exception(self, no_api_key):
        init_braintrust(project="test")

        with pytest.raises(ValueError, match="LLM error"):
            traced_llm_call(
                name="test-call",
                input_data={},
                llm_call_fn=lambda: (_ for _ in ()).throw(ValueError("LLM error"))
            )

    def test_traced_call_returns_result_even_if_logging_fails(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_span = MagicMock()
        mock_span.__enter__ = MagicMock(return_value=mock_span)
        mock_span.__exit__ = MagicMock(return_value=False)
        mock_span.log.side_effect = Exception("Logging failed")

        mock_logger = MagicMock()
        mock_logger.start_span.return_value = mock_span

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            result = traced_llm_call(
                name="test-call",
                input_data={},
                llm_call_fn=lambda: "success"
            )

            assert result == "success"

    def test_graceful_when_braintrust_not_installed(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        with patch.dict("sys.modules", {"braintrust": None}):
            BraintrustClient.reset_instance()
            client = BraintrustClient()
            result = client.init(project="test")

            assert result is False
            assert client.is_enabled() is False

    def test_prompt_with_literal_braces(self, no_api_key):
        init_braintrust(project="test")

        result = load_prompt_from_braintrust(
            prompt_name="test",
            fallback_prompt="Use {{double braces}} for literal and {name} for var",
            variables={"name": "test"}
        )

        assert result == "Use {{double braces}} for literal and test for var"

    def test_reset_allows_reinitialization(self, no_api_key):
        init_braintrust(project="project-1")
        assert get_client().get_project() == "project-1"

        BraintrustClient.reset_instance()

        init_braintrust(project="project-2")
        assert get_client().get_project() == "project-2"

    def test_empty_input_data(self, no_api_key):
        init_braintrust(project="test")

        result = traced_llm_call(
            name="test",
            input_data={},
            llm_call_fn=lambda: "result"
        )

        assert result == "result"

    def test_none_metadata_and_tags(self, no_api_key):
        init_braintrust(project="test")

        result = traced_llm_call(
            name="test",
            input_data={"x": 1},
            llm_call_fn=lambda: "result",
            metadata=None,
            tags=None
        )

        assert result == "result"


class TestFlushLogs:
    def test_flush_noop_when_disabled(self, no_api_key):
        init_braintrust(project="test")
        flush_logs()

    def test_flush_calls_logger_flush(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_logger = MagicMock()
        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            flush_logs()

            mock_logger.flush.assert_called_once()


class TestThreadSafety:
    def test_concurrent_init_returns_same_instance(self, no_api_key):
        instances = []
        errors = []

        def get_instance():
            try:
                init_braintrust(project="test")
                instances.append(get_client())
            except Exception as e:
                errors.append(e)

        threads = [threading.Thread(target=get_instance) for _ in range(10)]

        for t in threads:
            t.start()
        for t in threads:
            t.join()

        assert len(errors) == 0
        assert len(instances) == 10
        assert all(inst is instances[0] for inst in instances)

    def test_concurrent_traced_calls(self, no_api_key):
        init_braintrust(project="test")

        results = []
        errors = []

        def make_traced_call(i):
            try:
                result = traced_llm_call(
                    name=f"call-{i}",
                    input_data={"i": i},
                    llm_call_fn=lambda: f"result-{i}"
                )
                results.append(result)
            except Exception as e:
                errors.append(e)

        threads = [threading.Thread(target=make_traced_call, args=(i,)) for i in range(20)]

        for t in threads:
            t.start()
        for t in threads:
            t.join()

        assert len(errors) == 0
        assert len(results) == 20


class TestNoOpSpan:
    def test_log_is_noop(self):
        span = NoOpSpan()
        span.log(input={"x": 1}, output={"y": 2}, metadata={"k": "v"}, tags=["t"])

    def test_start_span_returns_noop_span(self):
        span = NoOpSpan()
        child = span.start_span(name="child")
        assert isinstance(child, NoOpSpan)

    def test_noop_span_works_as_context_manager(self):
        span = NoOpSpan()
        with span as s:
            assert isinstance(s, NoOpSpan)
            s.log(input={"data": "test"})

    def test_nested_noop_spans(self):
        span = NoOpSpan()
        with span.start_span(name="parent") as parent:
            with parent.start_span(name="child") as child:
                child.log(output={"result": "ok"})


class TestTracedSpan:
    def test_returns_noop_span_when_disabled(self, no_api_key):
        init_braintrust(project="test")
        client = get_client()

        with client.traced_span(name="test-span") as span:
            assert isinstance(span, NoOpSpan)

    def test_returns_real_span_when_enabled(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")
        fake_braintrust = FakeBraintrustModule()

        with patch.dict("sys.modules", {"braintrust": fake_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            with get_client().traced_span(name="my-span") as span:
                assert isinstance(span, FakeSpan)
                assert span.name == "my-span"

        assert len(fake_braintrust.logger.spans) == 1
        assert fake_braintrust.logger.spans[0].exit_count == 1

    def test_logs_initial_input_data(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")
        fake_braintrust = FakeBraintrustModule()

        with patch.dict("sys.modules", {"braintrust": fake_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            with get_client().traced_span(
                name="my-span",
                input_data={"params": {"state": "NC"}},
                metadata={"experiment": "voter_targeting"},
                tags=["pmf"],
            ):
                pass

        span = fake_braintrust.logger.span_named("my-span")
        assert span.inputs == [{"params": {"state": "NC"}}]
        assert span.metadatas == [{"experiment": "voter_targeting"}]
        assert span.tags == [["pmf"]]

    def test_caller_can_log_output(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")
        fake_braintrust = FakeBraintrustModule()

        with patch.dict("sys.modules", {"braintrust": fake_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            with get_client().traced_span(name="my-span") as span:
                span.log(output={"artifact": "s3://bucket/key"})

        recorded = fake_braintrust.logger.span_named("my-span")
        assert recorded.outputs == [{"artifact": "s3://bucket/key"}]

    def test_handles_span_creation_failure(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_logger = MagicMock()
        mock_logger.start_span.side_effect = Exception("Braintrust down")

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            with get_client().traced_span(name="my-span") as span:
                assert isinstance(span, NoOpSpan)


    def test_no_initial_log_when_no_optional_args(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")
        fake_braintrust = FakeBraintrustModule()

        with patch.dict("sys.modules", {"braintrust": fake_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            with get_client().traced_span(name="my-span"):
                pass

        span = fake_braintrust.logger.span_named("my-span")
        assert span.inputs == []
        assert span.outputs == []
        assert span.metadatas == []
        assert span.tags == []

    def test_caller_exception_propagates(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_span = MagicMock()
        mock_span.__enter__ = MagicMock(return_value=mock_span)
        mock_span.__exit__ = MagicMock(return_value=False)

        mock_logger = MagicMock()
        mock_logger.start_span.return_value = mock_span

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            with pytest.raises(ValueError, match="caller error"):
                with get_client().traced_span(name="my-span") as span:
                    raise ValueError("caller error")

    def test_span_creation_failure_still_runs_body(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_logger = MagicMock()
        mock_logger.start_span.side_effect = Exception("Braintrust down")

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            body_ran = False
            with get_client().traced_span(name="my-span") as span:
                assert isinstance(span, NoOpSpan)
                span.log(output={"test": "data"})
                body_ran = True

            assert body_ran


class TestTracedCallExecutesInsideSpan:
    def test_callable_runs_inside_span_context(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        call_order = []

        mock_span = MagicMock()
        mock_span.__enter__ = MagicMock(side_effect=lambda: (call_order.append("span_enter"), mock_span)[1])
        mock_span.__exit__ = MagicMock(side_effect=lambda *a: call_order.append("span_exit"))
        mock_span.log = MagicMock()

        mock_logger = MagicMock()
        mock_logger.start_span.return_value = mock_span

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        def tracked_fn():
            call_order.append("llm_call")
            return "result"

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            result = traced_llm_call(
                name="test",
                input_data={"q": "hello"},
                llm_call_fn=tracked_fn,
            )

            assert result == "result"
            assert call_order == ["span_enter", "llm_call", "span_exit"]

    def test_llm_call_not_doubled_when_logging_fails(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        call_count = 0

        mock_span = MagicMock()
        mock_span.__enter__ = MagicMock(return_value=mock_span)
        mock_span.__exit__ = MagicMock(return_value=False)
        mock_span.log = MagicMock(side_effect=Exception("logging broken"))

        mock_logger = MagicMock()
        mock_logger.start_span.return_value = mock_span

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        def expensive_llm_call():
            nonlocal call_count
            call_count += 1
            return "result"

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            result = traced_llm_call(
                name="test",
                input_data={"q": "hello"},
                llm_call_fn=expensive_llm_call,
            )

            assert result == "result"
            assert call_count == 1

    def test_span_closed_when_llm_call_raises(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        mock_span = MagicMock()
        mock_span.__enter__ = MagicMock(return_value=mock_span)
        mock_span.__exit__ = MagicMock(return_value=False)

        mock_logger = MagicMock()
        mock_logger.start_span.return_value = mock_span

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            with pytest.raises(RuntimeError, match="LLM exploded"):
                traced_llm_call(
                    name="test",
                    input_data={"q": "hello"},
                    llm_call_fn=lambda: (_ for _ in ()).throw(RuntimeError("LLM exploded")),
                )

            mock_span.__exit__.assert_called_once()

    def test_span_exit_receives_exception_info_on_error(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        exit_calls = []

        mock_span = MagicMock()
        mock_span.__enter__ = MagicMock(return_value=mock_span)
        mock_span.__exit__ = MagicMock(
            side_effect=lambda exc_type, exc_val, exc_tb: exit_calls.append(
                (exc_type, exc_val, exc_tb)
            )
        )

        mock_logger = MagicMock()
        mock_logger.start_span.return_value = mock_span

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        def boom():
            raise ValueError("boom")

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            with pytest.raises(ValueError, match="boom"):
                traced_llm_call(
                    name="test",
                    input_data={"q": "hello"},
                    llm_call_fn=boom,
                )

            assert len(exit_calls) == 1
            exc_type, exc_val, exc_tb = exit_calls[0]
            assert exc_type is ValueError
            assert isinstance(exc_val, ValueError)
            assert exc_val.args == ("boom",)
            assert exc_tb is not None

    def test_span_exit_receives_none_triple_on_success(self, monkeypatch):
        monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")

        exit_calls = []

        mock_span = MagicMock()
        mock_span.__enter__ = MagicMock(return_value=mock_span)
        mock_span.__exit__ = MagicMock(
            side_effect=lambda exc_type, exc_val, exc_tb: exit_calls.append(
                (exc_type, exc_val, exc_tb)
            )
        )

        mock_logger = MagicMock()
        mock_logger.start_span.return_value = mock_span

        mock_braintrust = MagicMock()
        mock_braintrust.init_logger.return_value = mock_logger

        with patch.dict("sys.modules", {"braintrust": mock_braintrust}):
            BraintrustClient.reset_instance()
            init_braintrust(project="test")

            result = traced_llm_call(
                name="test",
                input_data={"q": "hello"},
                llm_call_fn=lambda: "ok",
            )

            assert result == "ok"
            assert exit_calls == [(None, None, None)]


def _enabled_client(monkeypatch):
    """Return (BraintrustClient, FakeBraintrustModule) wired together so
    `is_enabled()` returns True and span calls go to the fake logger."""
    monkeypatch.setenv("BRAINTRUST_API_KEY", "test-key")
    fake_module = FakeBraintrustModule()
    with patch.dict("sys.modules", {"braintrust": fake_module}):
        BraintrustClient.reset_instance()
        init_braintrust(project="test")
    return get_client(), fake_module


class TestTracedCallSpanType:
    """`traced_call` opens its span with `type="llm"` so Braintrust's Logs
    UI groups LLM calls under the parent task span instead of treating each
    one as a top-level row."""

    def test_traced_call_uses_llm_span_type(self, monkeypatch):
        client, fake_module = _enabled_client(monkeypatch)

        client.traced_call(
            name="test-call",
            input_data={"q": "hello"},
            llm_call_fn=lambda: "answer",
        )

        span = fake_module.logger.span_named("test-call")
        assert span.type == "llm"


class TestTracePipeline:
    """`trace_pipeline` opens a parent span tagged `type="task"` so the
    Logs UI groups inner LLM spans underneath it."""

    def test_yields_noop_span_when_disabled(self, no_api_key):
        with trace_pipeline("generate_event_tasks") as span:
            assert isinstance(span, NoOpSpan)
            # Body still runs, log calls are accepted as no-ops.
            span.log(input={"city": "Boston"})

    def test_opens_real_span_with_task_type(self, monkeypatch):
        client, fake_module = _enabled_client(monkeypatch)

        with trace_pipeline("generate_event_tasks") as span:
            span.log(input={"city": "Boston"})
            span.log(output={"tasks": []})

        real = fake_module.logger.span_named("generate_event_tasks")
        assert real.type == "task"
        assert real.inputs == [{"city": "Boston"}]
        assert real.outputs == [{"tasks": []}]
        assert real.exit_count == 1

    def test_caller_metadata_passed_through(self, monkeypatch):
        # `trace_pipeline` is intentionally a thin wrapper — it forwards
        # whatever metadata the caller supplies (no env-reading or other
        # magic from inside shared library code).
        client, fake_module = _enabled_client(monkeypatch)

        with trace_pipeline(
            "generate_event_tasks",
            metadata={"environment": "DEV", "model": "gemini-3-flash-preview"},
        ):
            pass

        real = fake_module.logger.span_named("generate_event_tasks")
        assert real.metadatas == [
            {"environment": "DEV", "model": "gemini-3-flash-preview"}
        ]

    def test_no_metadata_is_fine(self, monkeypatch):
        client, fake_module = _enabled_client(monkeypatch)

        with trace_pipeline("generate_event_tasks"):
            pass

        real = fake_module.logger.span_named("generate_event_tasks")
        # No metadata supplied → no metadata logged.
        assert real.metadatas == []


class TestFlattenPromptMessages:
    def test_string_input_returned_unchanged(self):
        assert flatten_prompt_messages("hello world") == "hello world"

    def test_dict_with_messages(self):
        built = {"messages": [{"role": "system", "content": "hi"}]}
        assert flatten_prompt_messages(built) == "hi"

    def test_object_with_messages_attribute(self):
        msg = MagicMock(content="from attr")
        rendered = MagicMock(messages=[msg])
        assert flatten_prompt_messages(rendered) == "from attr"

    def test_multiple_messages_joined_with_newline(self):
        built = {
            "messages": [
                {"role": "system", "content": "first"},
                {"role": "user", "content": "second"},
            ]
        }
        assert flatten_prompt_messages(built) == "first\nsecond"

    def test_empty_messages_returns_empty_string(self):
        # PM clearing the prompt textarea results in an empty messages
        # list. We'd rather send "" to the LLM (and fail loudly) than ship
        # the dict repr as the prompt.
        assert flatten_prompt_messages({"messages": []}) == ""

    def test_messages_key_present_but_none_returns_empty_string(self):
        assert flatten_prompt_messages({"messages": None}) == ""

    def test_no_messages_attribute_falls_back_to_str(self):
        # Genuinely-unrecognized shape — last-resort str() is preserved
        # so debugging traces stay informative instead of going silent.
        rendered = object()
        assert flatten_prompt_messages(rendered) == str(rendered)
