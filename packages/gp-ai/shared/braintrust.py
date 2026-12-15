#!/usr/bin/env python3

import os
import re
import threading
from contextlib import contextmanager
from typing import Optional, Dict, Any, Callable, Iterator, Literal, TypeVar

from dotenv import load_dotenv
from shared.logger import get_logger

load_dotenv()

logger = get_logger(__name__)

T = TypeVar('T')

# Whether a prompt returned by `load_prompt` came from the hosted Braintrust
# build or the in-repo fallback (strict mode raises on an unsupplied
# placeholder, which is the case this exists to surface — see
# docs/braintrust.md). Carried onto the pipeline's completion events so a
# fallback is visible somewhere logs actually reach Grafana.
PromptSource = Literal['hosted', 'fallback']

# Why a load fell back, carried next to the source so the line gp-api logs
# says which one happened. 'mismatch' means the hosted prompt rendered but
# strict mode refused the variables this code sends: fix belongs in the
# prompt text or in cluster_analyzer.py. 'unavailable' means the prompt never
# arrived at all -- a rejected BRAINTRUST_API_KEY, a network failure, or a
# slug that does not exist: fix belongs with the credential or the service,
# and no amount of comparing prompt placeholders will explain it.
PromptFallbackReason = Literal['mismatch', 'unavailable']


def _fetch_prompt_metadata(prompt: Any) -> None:
    """Force a lazily-loading prompt to fetch now.

    `braintrust.load_prompt` only returns a wrapper: the HTTP request to the
    Braintrust API is made on the first metadata access (the SDK wraps it in
    a `LazyValue`, and `Prompt.build()` is the first to touch it). Left
    alone, a rejected API key, a network failure and a slug that does not
    exist all raise from inside `build()` -- the same place a strict-mode
    placeholder refusal raises, which is why the two reasons reported the
    wrong one. Reading a public metadata property here runs the fetch in the
    load branch, where a raise can only mean "the prompt never arrived".

    Deliberately not message matching: the SDK raises `ValueError` for both
    cases, and a failed fetch's own text reads "not found ... not found on
    server or in local cache" even when the real cause is a rejected key, so
    the text cannot separate them. The `LazyValue` keeps a success and
    re-raises a failure, so a prompt that fetches here is not fetched again
    by `build()`.

    A no-op for shapes that do not defer (a prompt built from in-memory data,
    or a test double with no `slug`)."""
    getattr(prompt, 'slug', None)


def _classify_build_failure(error: BaseException) -> PromptFallbackReason:
    """Which fallback reason a `Prompt.build()` raise means.

    Only a safety net: `_fetch_prompt_metadata` has already resolved the lazy
    fetch for a real SDK `Prompt`, so a raise out of `build()` is a
    strict-mode refusal. It exists for the shapes that still fetch inside
    `build()`, and separates them by structure rather than text: the SDK
    raises a failed fetch as `ValueError(...) from server_error` (a chained
    exception), while the strict-mode refusal is raised bare, with no cause.
    """
    return 'unavailable' if error.__cause__ is not None else 'mismatch'


def flatten_prompt_messages(rendered: Any) -> str:
    """Collapse a Braintrust `prompt.build()` result into a single string.
    Handles three shapes: a plain string, a dict with `messages`, or any
    object exposing a `.messages` attribute. Returns "" for a recognized
    but empty messages container (e.g. PM cleared the prompt textarea —
    we'd rather send nothing to the LLM and fail loudly than ship a dict
    repr as the prompt). Falls back to `str(rendered)` only when the input
    has no recognizable shape at all."""
    if isinstance(rendered, str):
        return rendered

    has_messages_shape = (
        isinstance(rendered, dict) and "messages" in rendered
    ) or (
        not isinstance(rendered, dict) and hasattr(rendered, "messages")
    )
    if not has_messages_shape:
        return str(rendered)

    if isinstance(rendered, dict):
        msgs = rendered.get("messages") or []
    else:
        msgs = rendered.messages or []

    contents = []
    for msg in msgs:
        if isinstance(msg, dict):
            contents.append(msg.get("content", "") or "")
        elif hasattr(msg, "content"):
            contents.append(str(msg.content) if msg.content else "")
        else:
            contents.append(str(msg))
    return "\n".join(c for c in contents if c)



class NoOpSpan:
    def log(self, **kwargs):
        pass

    def start_span(self, **kwargs):
        return NoOpSpan()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class BraintrustClient:
    _instance: Optional['BraintrustClient'] = None
    _lock = threading.Lock()

    def __init__(self):
        self._braintrust_logger = None
        self._braintrust_module = None
        self._enabled = False
        self._project: Optional[str] = None
        self._initialized = False
        self._cached_prompts: Dict[str, Any] = {}
        self._prompt_cache_lock = threading.Lock()
        self._prompt_sources: Dict[str, PromptSource] = {}
        self._prompt_fallback_reasons: Dict[str, PromptFallbackReason] = {}

    @classmethod
    def get_instance(cls) -> 'BraintrustClient':
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = cls()
        return cls._instance

    @classmethod
    def reset_instance(cls) -> None:
        with cls._lock:
            if cls._instance is not None:
                cls._instance._cleanup()
            cls._instance = None

    def _cleanup(self) -> None:
        if self._braintrust_logger is not None:
            try:
                self._braintrust_logger.flush()
            except Exception as e:
                logger.debug(f"Braintrust flush during cleanup failed: {e}")
        self._braintrust_logger = None
        self._braintrust_module = None
        self._enabled = False
        self._initialized = False
        self._cached_prompts = {}
        self._prompt_sources = {}
        self._prompt_fallback_reasons = {}

    def init(self, project: str, api_key: Optional[str] = None) -> bool:
        if self._initialized:
            if project != self._project:
                logger.warning(
                    f"Braintrust already initialized with project '{self._project}'. "
                    f"Ignoring request for project '{project}'. Use reset_instance() first."
                )
            return self._enabled

        api_key = api_key or os.getenv("BRAINTRUST_API_KEY")
        self._project = project

        if not api_key:
            logger.debug("BRAINTRUST_API_KEY not set. Braintrust logging disabled.")
            self._enabled = False
            self._initialized = True
            return False

        try:
            import braintrust
            self._braintrust_module = braintrust

            self._braintrust_logger = braintrust.init_logger(
                project=self._project,
                api_key=api_key
            )

            self._enabled = True
            self._initialized = True
            logger.info(f"Braintrust initialized for project: {self._project}")
            return True

        except ImportError:
            logger.warning("braintrust package not installed. Run: uv add braintrust")
            self._enabled = False
            self._initialized = True
            return False
        except Exception as e:
            logger.error(f"Failed to initialize Braintrust: {e}")
            self._enabled = False
            self._initialized = True
            return False

    def traced_call(
        self,
        name: str,
        input_data: Dict[str, Any],
        llm_call_fn: Callable[[], T],
        prompt: Optional[str] = None,
        metadata: Optional[Dict[str, Any]] = None,
        tags: Optional[list] = None
    ) -> T:
        if not self._enabled or self._braintrust_logger is None:
            return llm_call_fn()

        # `type="llm"` lets Braintrust's Logs UI group these under a parent
        # task span instead of treating each call as a top-level row.
        try:
            span = self._braintrust_logger.start_span(name=name, type="llm")
            span.__enter__()
        except Exception as e:
            logger.warning(f"Braintrust span creation failed: {e}")
            return llm_call_fn()

        try:
            try:
                span.log(input=input_data)
            except Exception as e:
                logger.debug(f"Braintrust input log failed: {e}")

            result = llm_call_fn()

            try:
                log_metadata = metadata.copy() if metadata else {}
                if prompt:
                    log_metadata["prompt"] = prompt

                span.log(
                    output=self._serialize_output(result),
                    tags=tags or [],
                    metadata=log_metadata
                )
            except Exception as e:
                logger.warning(f"Braintrust logging failed: {e}")

            try:
                span.__exit__(None, None, None)
            except Exception as exit_err:
                logger.debug(f"Braintrust span exit (success path) failed: {exit_err}")

            return result
        except Exception as e:
            try:
                span.__exit__(type(e), e, e.__traceback__)
            except Exception as exit_err:
                logger.debug(f"Braintrust span exit (error path) failed: {exit_err}")
            raise

    @contextmanager
    def traced_span(
        self,
        name: str,
        input_data: Optional[Dict[str, Any]] = None,
        metadata: Optional[Dict[str, Any]] = None,
        tags: Optional[list] = None,
        span_type: Optional[str] = None,
    ):
        """Open a Braintrust span as a context manager.

        `span_type` categorizes the span for Braintrust's UI: `task`
        parents surface as list-level rows, `llm` children nest under
        them and feed into per-call rollups (token counts, cost,
        latency). Omit to let the SDK pick its default. (Named
        `span_type` rather than `type` to avoid shadowing the builtin.)
        """
        if not self._enabled or self._braintrust_logger is None:
            yield NoOpSpan()
            return

        span_kwargs: Dict[str, Any] = {"name": name}
        if span_type is not None:
            span_kwargs["type"] = span_type
        try:
            span = self._braintrust_logger.start_span(**span_kwargs)
            span.__enter__()
        except Exception as e:
            logger.warning(f"Braintrust traced_span failed: {e}")
            yield NoOpSpan()
            return

        try:
            if input_data is not None or metadata is not None or tags is not None:
                log_kwargs = {}
                if input_data is not None:
                    log_kwargs["input"] = input_data
                if metadata is not None:
                    log_kwargs["metadata"] = metadata
                if tags is not None:
                    log_kwargs["tags"] = tags
                span.log(**log_kwargs)
        except Exception as e:
            logger.warning(f"Braintrust initial log failed: {e}")

        try:
            yield span
        except Exception as e:
            try:
                span.__exit__(type(e), e, e.__traceback__)
            except Exception as exit_err:
                logger.debug(f"Braintrust traced_span exit (error path) failed: {exit_err}")
            raise
        else:
            try:
                span.__exit__(None, None, None)
            except Exception as exit_err:
                logger.debug(f"Braintrust traced_span exit (success path) failed: {exit_err}")

    def _serialize_output(self, result: Any) -> Dict[str, Any]:
        if result is None:
            return {"result": None}

        if hasattr(result, 'model_dump'):
            try:
                return result.model_dump()
            except Exception:
                pass

        if isinstance(result, dict):
            return result

        if isinstance(result, (str, int, float, bool)):
            return {"result": result}

        if isinstance(result, (list, tuple)):
            return {"result": list(result)}

        return {"result": str(result)}

    def load_prompt(
        self,
        prompt_name: str,
        fallback_prompt: str,
        variables: Optional[Dict[str, Any]] = None,
    ) -> str:
        if not self._enabled or self._braintrust_module is None:
            return self._fall_back(prompt_name, fallback_prompt, variables, 'unavailable')

        try:
            prompt = self._braintrust_module.load_prompt(
                project=self._project, slug=prompt_name
            )
        except Exception as e:
            logger.warning(f"Failed to load prompt '{prompt_name}' from Braintrust: {e}")
            return self._fall_back(prompt_name, fallback_prompt, variables, 'unavailable')

        if prompt is None:
            logger.debug(f"Prompt '{prompt_name}' not found in Braintrust, using fallback")
            return self._fall_back(prompt_name, fallback_prompt, variables, 'unavailable')

        try:
            _fetch_prompt_metadata(prompt)
        except Exception as e:
            logger.warning(f"Failed to fetch prompt '{prompt_name}' from Braintrust: {e}")
            return self._fall_back(prompt_name, fallback_prompt, variables, 'unavailable')

        try:
            rendered = prompt.build(**(variables or {}), strict=True)
        except Exception as e:
            reason = _classify_build_failure(e)
            if reason == 'unavailable':
                logger.warning(f"Failed to fetch prompt '{prompt_name}' from Braintrust: {e}")
            else:
                logger.warning(
                    f"Prompt '{prompt_name}' does not render with the variables this code sends: {e}"
                )
            return self._fall_back(prompt_name, fallback_prompt, variables, reason)

        # Sticky to 'fallback': one run calls this many times for the
        # same prompt name (once per cluster), and a single fallback
        # among otherwise-hosted calls is exactly the case this exists
        # to surface. Don't let a later hosted call paper over it.
        if self._prompt_sources.get(prompt_name) != 'fallback':
            self._prompt_sources[prompt_name] = 'hosted'
        return flatten_prompt_messages(rendered)

    def _fall_back(
        self,
        prompt_name: str,
        fallback_prompt: str,
        variables: Optional[Dict[str, Any]],
        reason: PromptFallbackReason,
    ) -> str:
        self._prompt_sources[prompt_name] = 'fallback'
        # First reason wins, for the same reason the source does.
        self._prompt_fallback_reasons.setdefault(prompt_name, reason)
        return self._render_prompt(fallback_prompt, variables)

    def get_prompt_fallback_reason(self, prompt_name: str) -> Optional[PromptFallbackReason]:
        """Why `load_prompt` fell back for this name, or None when it did not.
        The first reason recorded wins, so a credential failure followed by a
        hosted render still reports the failure."""
        return self._prompt_fallback_reasons.get(prompt_name)

    def get_prompt_source(self, prompt_name: str) -> Optional[PromptSource]:
        """Where `load_prompt` got this name's prompt from, across every
        call made for it since the client was (re)initialized. Sticky to
        'fallback': a run calls `load_prompt` once per cluster for the same
        prompt name, and once any of those calls falls back this stays
        'fallback' even if a later call for the same name renders hosted.
        None if `load_prompt` has never been called for it."""
        return self._prompt_sources.get(prompt_name)

    def _render_prompt(self, prompt: str, variables: Optional[Dict[str, Any]]) -> str:
        if not variables:
            return prompt

        # Use a safer formatting approach that only replaces variables that exist
        # This handles cases where the template has example placeholders like {best_match}
        # that aren't meant to be replaced
        def safe_format(match):
            var_name = match.group(1)
            if var_name in variables:
                return str(variables[var_name])
            # Keep the original placeholder if variable doesn't exist
            return match.group(0)

        try:
            # Match {variable_name} but skip {{ and }} (escaped braces)
            # This regex matches single braces with variable names, but not double braces
            result = re.sub(r'(?<!\{)\{([a-zA-Z_][a-zA-Z0-9_]*)\}(?!\})', safe_format, prompt)
            return result
        except Exception as e:
            logger.warning(f"Prompt template format error: {e}")
            return prompt

    def get_cached_prompt_object(
        self,
        prompt_name: str,
        warmup_variables: Optional[Dict[str, Any]] = None
    ) -> Optional[Any]:
        if not self._enabled or self._braintrust_module is None:
            return None

        cache_key = f"{self._project}:{prompt_name}"

        if cache_key in self._cached_prompts:
            return self._cached_prompts[cache_key]

        with self._prompt_cache_lock:
            if cache_key in self._cached_prompts:
                return self._cached_prompts[cache_key]

            try:
                prompt_obj = self._braintrust_module.load_prompt(
                    project=self._project,
                    slug=prompt_name
                )

                if prompt_obj is None:
                    logger.warning(f"Prompt '{prompt_name}' not found in Braintrust project '{self._project}'")
                    self._cached_prompts[cache_key] = None
                    return None

                if warmup_variables:
                    _ = prompt_obj.build(**warmup_variables)
                    logger.debug(f"Prompt '{prompt_name}' cached and warmed up")
                else:
                    logger.debug(f"Prompt '{prompt_name}' cached (no warmup)")

                self._cached_prompts[cache_key] = prompt_obj
                return prompt_obj

            except Exception as e:
                logger.warning(f"Failed to cache prompt '{prompt_name}': {e}")
                self._cached_prompts[cache_key] = None
                return None

    def build_cached_prompt(
        self,
        prompt_name: str,
        variables: Dict[str, Any],
        fallback_prompt: Optional[str] = None
    ) -> str:
        prompt_obj = self._cached_prompts.get(f"{self._project}:{prompt_name}")

        if prompt_obj is not None:
            try:
                rendered = prompt_obj.build(**variables)

                if isinstance(rendered, dict) and 'messages' in rendered:
                    messages = rendered['messages']
                    if messages and isinstance(messages[0], dict):
                        return messages[0].get('content', '')
                    elif messages and hasattr(messages[0], 'content'):
                        return str(messages[0].content) if messages[0].content is not None else ''

                if hasattr(rendered, 'messages') and rendered.messages:
                    msg = rendered.messages[0]
                    if isinstance(msg, dict):
                        return msg.get('content', '')
                    elif hasattr(msg, 'content'):
                        return str(msg.content) if msg.content is not None else ''

                return str(rendered)

            except Exception as e:
                logger.debug(f"Braintrust build failed for '{prompt_name}': {e}")

        if fallback_prompt:
            return self._render_prompt(fallback_prompt, variables)

        return ""

    def flush(self) -> None:
        if self._braintrust_logger is not None:
            try:
                self._braintrust_logger.flush()
            except Exception as e:
                logger.error(f"Failed to flush Braintrust logs: {e}")

    def is_enabled(self) -> bool:
        return self._enabled

    def get_project(self) -> Optional[str]:
        return self._project


def init_braintrust(project: str, api_key: Optional[str] = None) -> bool:
    return BraintrustClient.get_instance().init(project, api_key)


def traced_llm_call(
    name: str,
    input_data: Dict[str, Any],
    llm_call_fn: Callable[[], T],
    prompt: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
    tags: Optional[list] = None
) -> T:
    return BraintrustClient.get_instance().traced_call(
        name, input_data, llm_call_fn, prompt, metadata, tags
    )


def load_prompt_from_braintrust(
    prompt_name: str,
    fallback_prompt: str,
    variables: Optional[Dict[str, Any]] = None,
) -> str:
    return BraintrustClient.get_instance().load_prompt(
        prompt_name, fallback_prompt, variables
    )


def get_prompt_source(prompt_name: str) -> Optional[PromptSource]:
    return BraintrustClient.get_instance().get_prompt_source(prompt_name)


def get_prompt_fallback_reason(
    prompt_name: str,
) -> Optional[PromptFallbackReason]:
    return BraintrustClient.get_instance().get_prompt_fallback_reason(prompt_name)


def flush_logs() -> None:
    BraintrustClient.get_instance().flush()


def is_enabled() -> bool:
    return BraintrustClient.get_instance().is_enabled()


def get_client() -> BraintrustClient:
    return BraintrustClient.get_instance()


@contextmanager
def trace_pipeline(
    name: str,
    metadata: Optional[Dict[str, Any]] = None,
) -> Iterator[Any]:
    """Open a parent Braintrust span tagged `type="task"` so Braintrust's
    Logs UI groups the LLM children under it instead of showing each one
    as its own top-level row. Inner traced LLM calls automatically nest
    via Braintrust's contextvar-based propagation. Yields a no-op span
    when Braintrust is disabled (e.g. no API key in tests)."""
    with BraintrustClient.get_instance().traced_span(
        name, span_type="task", metadata=metadata
    ) as span:
        yield span


def cache_prompt(
    prompt_name: str,
    warmup_variables: Optional[Dict[str, Any]] = None
) -> Optional[Any]:
    return BraintrustClient.get_instance().get_cached_prompt_object(prompt_name, warmup_variables)


def build_cached_prompt(
    prompt_name: str,
    variables: Dict[str, Any],
    fallback_prompt: Optional[str] = None
) -> str:
    return BraintrustClient.get_instance().build_cached_prompt(prompt_name, variables, fallback_prompt)
