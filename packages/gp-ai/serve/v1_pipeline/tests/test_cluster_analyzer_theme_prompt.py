from types import SimpleNamespace
from typing import Any

import pytest

from serve.hierarchical_discovery.models import ANSWER_CLUSTERING, NO_CLEAR_ANSWER_CLUSTERING, PipelineConfig
from serve.hierarchical_discovery.stages import cluster_analyzer
from serve.hierarchical_discovery.stages.cluster_analyzer import (
    CLUSTER_ANALYSIS_PROMPT_NAME,
    FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME,
    FEEDBACK_SYSTEM_INSTRUCTION,
    POLL_SYSTEM_INSTRUCTION,
    ClusterAnalyzer,
    _theme_rules,
)
from shared.braintrust import BraintrustClient

QUESTION = "Should the library keep its current hours or extend them? Reply KEEP or EXTEND."

# Feedback runs record what a canvasser heard, not what a constituent/voter sent in;
# the wording in docs/product-vocabulary.md's sense ("Win and Serve do not share
# nouns") plus the brief's own banned-word list for this prompt.
BANNED_FEEDBACK_WORDS = [
    "constituents",
    "voters",
    "citizens",
    "respondents",
    "survey",
    "messages",
    "reached out",
]


def _fake_message(text: str, question: str | None = None, answer: str | None = None) -> SimpleNamespace:
    return SimpleNamespace(
        text=text,
        metadata={"Question": question} if question else {},
        cluster_assignment=SimpleNamespace(
            clustering_algorithm=ANSWER_CLUSTERING if answer else "hierarchical",
            clustering_parameters={"answer": answer} if answer else {},
        ),
    )


def _make_analyzer(monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str | None = None) -> ClusterAnalyzer:
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    config = PipelineConfig()
    if theme_prompt_name:
        config.analysis = {**config.analysis, "theme_prompt_name": theme_prompt_name}
    return ClusterAnalyzer(config)


class TestThemePromptSelection:
    def test_defaults_to_the_poll_slug_and_instruction(self, monkeypatch: pytest.MonkeyPatch) -> None:
        analyzer = _make_analyzer(monkeypatch)

        assert analyzer.theme_prompt_name == CLUSTER_ANALYSIS_PROMPT_NAME
        assert analyzer._theme_system_instruction() == POLL_SYSTEM_INSTRUCTION

    def test_feedback_runs_pick_the_feedback_slug_and_instruction(self, monkeypatch: pytest.MonkeyPatch) -> None:
        analyzer = _make_analyzer(monkeypatch, theme_prompt_name=FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME)

        assert analyzer.theme_prompt_name == FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME
        assert analyzer._theme_system_instruction() == FEEDBACK_SYSTEM_INSTRUCTION


class TestFeedbackPrompt:
    def test_renders_with_the_analyzers_variables(self, monkeypatch: pytest.MonkeyPatch) -> None:
        analyzer = _make_analyzer(monkeypatch, theme_prompt_name=FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME)

        prompt = analyzer._create_analysis_prompt(
            cluster_id=1,
            example_texts=["The road is cracked", "Potholes everywhere"],
            cluster_size=2,
            total_clusters=5,
            person_metrics={
                "unique_respondents": 2,
                "avg_mentions_per_respondent": 1.0,
                "respondent_coverage_pct": 40.0,
            },
        )

        assert "2 notes from 2 people" in prompt
        assert "40.0% of everyone who answered" in prompt
        assert "The road is cracked" in prompt
        assert "Potholes everywhere" in prompt

    def test_includes_every_sampled_note(self, monkeypatch: pytest.MonkeyPatch) -> None:
        analyzer = _make_analyzer(monkeypatch, theme_prompt_name=FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME)
        notes = [f"note number {i}" for i in range(25)]

        prompt = analyzer._create_analysis_prompt(
            cluster_id=1,
            example_texts=notes,
            cluster_size=25,
            total_clusters=5,
            person_metrics={
                "unique_respondents": 25,
                "avg_mentions_per_respondent": 1.0,
                "respondent_coverage_pct": 40.0,
            },
        )

        lines = set(prompt.splitlines())
        for note in notes:
            assert f"- {note}" in lines

    def test_instruction_text_has_none_of_the_banned_words(self) -> None:
        # The prompt template itself legitimately mentions these words --
        # it's telling the LLM not to use them in its output. What must stay clean
        # is the system instruction, which is what actually frames the call.
        lowered = FEEDBACK_SYSTEM_INSTRUCTION.lower()

        for banned in BANNED_FEEDBACK_WORDS:
            assert banned not in lowered, f"feedback system instruction must not contain '{banned}'"


class TestThemeSample:
    async def _shown_notes(self, monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str | None) -> list[str]:
        analyzer = _make_analyzer(monkeypatch, theme_prompt_name=theme_prompt_name)
        analyzer.max_example_messages = 50
        shown: list[str] = []

        def capture(cluster_id: int, example_texts: list[str], *args: object, **kwargs: object) -> str:
            shown.extend(example_texts)
            return "prompt"

        monkeypatch.setattr(analyzer, "_calculate_person_level_metrics", lambda *args: {})
        monkeypatch.setattr(analyzer, "_create_analysis_prompt", capture)
        monkeypatch.setattr(analyzer.llm_client, "generate_structured_content", lambda **kwargs: None)
        messages = [_fake_message(f"note number {i}") for i in range(80)]

        await analyzer._analyze_single_cluster(1, messages, total_clusters=5, total_respondents=80)  # type: ignore[arg-type]
        return shown

    async def test_feedback_themes_read_every_note(self, monkeypatch: pytest.MonkeyPatch) -> None:
        shown = await self._shown_notes(monkeypatch, FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME)

        assert sorted(shown) == sorted(f"note number {i}" for i in range(80))

    async def test_poll_themes_still_sample(self, monkeypatch: pytest.MonkeyPatch) -> None:
        shown = await self._shown_notes(monkeypatch, None)

        assert len(shown) == 50


def _render(
    monkeypatch: pytest.MonkeyPatch,
    theme_prompt_name: str | None = None,
    examples: list[str] | None = None,
    question: str | None = None,
    answer: str | None = None,
    no_clear_answer: bool = False,
) -> str:
    analyzer = _make_analyzer(monkeypatch, theme_prompt_name=theme_prompt_name)
    return analyzer._create_analysis_prompt(
        cluster_id=1,
        example_texts=examples or ["Wants the library to keep its current hours"],
        cluster_size=3,
        total_clusters=4,
        person_metrics={"unique_respondents": 3, "avg_mentions_per_respondent": 1.0, "respondent_coverage_pct": 25.0},
        question=question,
        answer=answer,
        no_clear_answer=no_clear_answer,
    )


BOTH_SOURCES = [CLUSTER_ANALYSIS_PROMPT_NAME, FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME]


class TestPromptsLiveInTheRepo:
    @pytest.mark.parametrize("theme_prompt_name", BOTH_SOURCES)
    def test_no_hosted_prompt_is_fetched(self, monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str) -> None:
        def refuse(*args: object, **kwargs: object) -> str:
            raise AssertionError("theme prompts must not be fetched from Braintrust")

        monkeypatch.setattr(BraintrustClient, "load_prompt", refuse)

        prompt = _render(monkeypatch, theme_prompt_name)

        assert "Wants the library to keep its current hours" in prompt
        assert not hasattr(cluster_analyzer, "load_prompt_from_braintrust")

    @pytest.mark.parametrize("theme_prompt_name", BOTH_SOURCES)
    def test_every_placeholder_is_filled(self, monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str) -> None:
        prompt = _render(monkeypatch, theme_prompt_name, examples=["Asked about {cluster_size} in braces"])

        assert "Asked about {cluster_size} in braces" in prompt
        assert "3 replies from 3 people" in prompt or "3 notes from 3 people" in prompt
        assert "{examples_text}" not in prompt
        assert "{rules}" not in prompt


NOUNS = {CLUSTER_ANALYSIS_PROMPT_NAME: "replies", FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME: "notes"}


class TestSharedRules:
    @pytest.mark.parametrize("theme_prompt_name", BOTH_SOURCES)
    def test_both_prompts_carry_the_shared_rules(self, monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str) -> None:
        prompt = _render(monkeypatch, theme_prompt_name, question=QUESTION)

        assert _theme_rules(NOUNS[theme_prompt_name], answer_group=False) in prompt

    @pytest.mark.parametrize("theme_prompt_name", BOTH_SOURCES)
    def test_an_answer_group_gets_the_single_answer_rules(
        self, monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str
    ) -> None:
        prompt = _render(monkeypatch, theme_prompt_name, question=QUESTION, answer="Extend")

        assert _theme_rules(NOUNS[theme_prompt_name], answer_group=True) in prompt
        assert _theme_rules(NOUNS[theme_prompt_name], answer_group=False) not in prompt

    def test_an_answer_group_is_never_asked_to_report_dissent(self) -> None:
        for noun in NOUNS.values():
            mixed = set(_theme_rules(noun, answer_group=False).splitlines())
            single = set(_theme_rules(noun, answer_group=True).splitlines())

            assert single < mixed


class TestQuestionAndAnswerBlocks:
    @pytest.mark.parametrize("theme_prompt_name", BOTH_SOURCES)
    def test_the_question_and_answer_reach_the_prompt(
        self, monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str
    ) -> None:
        prompt = _render(monkeypatch, theme_prompt_name, question=QUESTION, answer="Extend")

        assert QUESTION in prompt
        assert '"Extend"' in prompt
        assert prompt.index(QUESTION) < prompt.index("Wants the library to keep its current hours")

    @pytest.mark.parametrize("theme_prompt_name", BOTH_SOURCES)
    def test_a_cluster_with_no_question_shows_neither(
        self, monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str
    ) -> None:
        bare = _render(monkeypatch, theme_prompt_name)
        with_question = _render(monkeypatch, theme_prompt_name, question=QUESTION)

        assert QUESTION not in bare
        assert with_question.replace(QUESTION, "") != bare

    async def test_the_clusters_question_and_answer_reach_the_prompt(self, monkeypatch: pytest.MonkeyPatch) -> None:
        analyzer = _make_analyzer(monkeypatch, theme_prompt_name=FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME)
        seen: dict[str, Any] = {}

        def capture(*args: object, **kwargs: Any) -> str:
            seen.update(kwargs)
            return "prompt"

        monkeypatch.setattr(analyzer, "_calculate_person_level_metrics", lambda *args: {})
        monkeypatch.setattr(analyzer, "_create_analysis_prompt", capture)
        monkeypatch.setattr(analyzer.llm_client, "generate_structured_content", lambda **kwargs: None)
        messages = [_fake_message("Wants longer hours", QUESTION, "Extend") for _ in range(3)]

        await analyzer._analyze_single_cluster(1, messages, total_clusters=2, total_respondents=3)  # type: ignore[arg-type]

        assert seen == {"question": QUESTION, "answer": "Extend", "no_clear_answer": False}

    async def test_a_no_clear_answer_group_is_marked_as_one(self, monkeypatch: pytest.MonkeyPatch) -> None:
        analyzer = _make_analyzer(monkeypatch, theme_prompt_name=FEEDBACK_CLUSTER_ANALYSIS_PROMPT_NAME)
        seen: dict[str, Any] = {}

        def capture(*args: object, **kwargs: Any) -> str:
            seen.update(kwargs)
            return "prompt"

        monkeypatch.setattr(analyzer, "_calculate_person_level_metrics", lambda *args: {})
        monkeypatch.setattr(analyzer, "_create_analysis_prompt", capture)
        monkeypatch.setattr(analyzer.llm_client, "generate_structured_content", lambda **kwargs: None)
        unclear = SimpleNamespace(
            text="Asks what the new hours would cost",
            metadata={"Question": QUESTION},
            cluster_assignment=SimpleNamespace(
                clustering_algorithm=NO_CLEAR_ANSWER_CLUSTERING, clustering_parameters={}
            ),
        )

        await analyzer._analyze_single_cluster(1, [unclear], total_clusters=2, total_respondents=3)  # type: ignore[list-item]

        assert seen == {"question": QUESTION, "answer": None, "no_clear_answer": True}


class TestNoClearAnswerGroup:
    @pytest.mark.parametrize("theme_prompt_name", BOTH_SOURCES)
    def test_it_is_told_no_one_picked_an_answer(self, monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str) -> None:
        unclear = _render(monkeypatch, theme_prompt_name, question=QUESTION, no_clear_answer=True)
        cluster = _render(monkeypatch, theme_prompt_name, question=QUESTION)

        assert unclear != cluster
        assert unclear.index(QUESTION) < unclear.index("Wants the library to keep its current hours")

    @pytest.mark.parametrize("theme_prompt_name", BOTH_SOURCES)
    def test_it_is_never_asked_to_name_the_answer_most_give(
        self, monkeypatch: pytest.MonkeyPatch, theme_prompt_name: str
    ) -> None:
        prompt = _render(monkeypatch, theme_prompt_name, question=QUESTION, no_clear_answer=True)

        assert _theme_rules(NOUNS[theme_prompt_name], answer_group=True) in prompt
        assert _theme_rules(NOUNS[theme_prompt_name], answer_group=False) not in prompt
