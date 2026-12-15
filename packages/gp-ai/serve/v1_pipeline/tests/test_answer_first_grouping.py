from typing import Any

import numpy as np
import pytest

from serve.hierarchical_discovery.models import (
    ANSWER_CLUSTERING,
    ANSWER_METADATA_KEY,
    ClusterAssignment,
    ClusteredMessage,
    ClusterTheme,
    EmbeddedMessage,
    EmbeddingData,
    FilteredMessage,
    FilterResult,
    PipelineConfig,
)
from serve.hierarchical_discovery.stages.ai_message_processor import (
    AIMessageProcessor,
    ProcessingResult,
    QuestionChoices,
    _choices_block,
)
from serve.hierarchical_discovery.stages.cluster_merger import ClusterMerger
from serve.hierarchical_discovery.stages.hierarchical_cluster_engine import HierarchicalClusterEngine

KEEP_OR_EXTEND = "Should the library keep its current hours or extend them? Reply KEEP or EXTEND."
CROSSWALK = "Should the city add a crosswalk on Main St? Reply YES or NO."
OPEN_ENDED = "What would make the park better?"


def _processor(monkeypatch: pytest.MonkeyPatch, responses: dict[str, Any]) -> AIMessageProcessor:
    """A processor whose model answers from `responses`, keyed by a phrase the prompt holds."""
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    config = PipelineConfig()
    # Set from config.yaml at runtime; the dataclass does not declare it.
    config.ai_processing = {}  # type: ignore[attr-defined]
    processor = AIMessageProcessor(config)
    calls: list[str] = []

    def fake_generate(prompt: str, response_schema: object, **kwargs: object) -> Any:
        calls.append(prompt)
        for phrase, response in responses.items():
            if phrase in prompt:
                return response
        return None

    monkeypatch.setattr(processor.llm_client, "generate_structured_content", fake_generate)
    processor.calls = calls  # type: ignore[attr-defined]
    return processor


def _reply(text: str, question: str | None) -> FilteredMessage:
    return FilteredMessage(
        id=f"id-{text}",
        original_message_id=f"id-{text}",
        csv_file="test.csv",
        csv_row_index=0,
        original_text=text,
        filtered_text=text,
        campaign_source="test",
        filter_result=FilterResult(passed=True),
        metadata={"Question": question} if question else {},
    )


class TestChoiceDetection:
    async def test_one_call_per_distinct_question(self, monkeypatch: pytest.MonkeyPatch) -> None:
        processor = _processor(
            monkeypatch,
            {
                "list the answers it asks them to pick from": QuestionChoices(choices=["Keep", "Extend"]),
            },
        )
        replies = [_reply(text, KEEP_OR_EXTEND) for text in ("keep", "extend", "KEEP")]

        await processor._detect_choices(replies)

        assert processor._choices_by_question == {KEEP_OR_EXTEND: ["Keep", "Extend"]}
        assert len(processor.calls) == 1  # type: ignore[attr-defined]

    @pytest.mark.parametrize(
        "choices",
        [[], ["Only one"], ["A", "B", "C", "D", "E", "F", "G"]],
    )
    async def test_open_ended_or_long_lists_get_no_choices(
        self, monkeypatch: pytest.MonkeyPatch, choices: list[str]
    ) -> None:
        processor = _processor(monkeypatch, {"list the answers": QuestionChoices(choices=choices)})

        await processor._detect_choices([_reply("more shade", OPEN_ENDED)])

        assert processor._choices_by_question == {}

    async def test_replies_without_a_question_cost_no_call(self, monkeypatch: pytest.MonkeyPatch) -> None:
        processor = _processor(monkeypatch, {})

        await processor._detect_choices([_reply("Fix the potholes on Elm St", None)])

        assert processor.calls == []  # type: ignore[attr-defined]


class TestAnswerAssignment:
    async def _atomics(
        self,
        monkeypatch: pytest.MonkeyPatch,
        reply: str,
        result: ProcessingResult,
        extra_metadata: dict[str, str] | None = None,
    ) -> list[tuple[str, str | None]]:
        processor = _processor(monkeypatch, {"INPUT MESSAGE": result})
        processor._choices_by_question = {KEEP_OR_EXTEND: ["Keep", "Extend"]}
        message = _reply(reply, KEEP_OR_EXTEND)
        message.metadata.update(extra_metadata or {})

        atomics = await processor.process_message_async(message, 0)

        assert message.metadata.get(ANSWER_METADATA_KEY) == (extra_metadata or {}).get(ANSWER_METADATA_KEY)
        return [(a.atomic_text, a.metadata.get(ANSWER_METADATA_KEY)) for a in atomics]

    async def test_each_statement_carries_the_choice_it_gives(self, monkeypatch: pytest.MonkeyPatch) -> None:
        result = ProcessingResult(
            status="multiple",
            messages=["Wants the library to extend its hours", "Wants the parking lot repaved"],
            answers=["extend", ""],
        )

        atomics = await self._atomics(monkeypatch, "extend, and fix the lot", result)

        assert atomics == [
            ("Wants the library to extend its hours", "Extend"),
            ("Wants the parking lot repaved", None),
        ]

    async def test_an_answer_outside_the_list_is_dropped(self, monkeypatch: pytest.MonkeyPatch) -> None:
        result = ProcessingResult(status="single", messages=["Unsure about the hours"], answers=["Maybe"])

        assert await self._atomics(monkeypatch, "not sure", result) == [("Unsure about the hours", None)]

    async def test_missing_answers_read_as_none(self, monkeypatch: pytest.MonkeyPatch) -> None:
        result = ProcessingResult(status="single", messages=["Wants the library to keep its hours"])

        assert await self._atomics(monkeypatch, "keep", result) == [("Wants the library to keep its hours", None)]

    async def test_an_answer_already_in_the_input_is_not_trusted(self, monkeypatch: pytest.MonkeyPatch) -> None:
        result = ProcessingResult(status="single", messages=["Wants the parking lot repaved"], answers=[""])

        atomics = await self._atomics(monkeypatch, "fix the lot", result, {ANSWER_METADATA_KEY: "Keep"})

        assert atomics == [("Wants the parking lot repaved", None)]

    def test_the_choices_reach_the_reply_prompt(self) -> None:
        processor = object.__new__(AIMessageProcessor)

        prompt = processor._create_processing_prompt("keep", "test", KEEP_OR_EXTEND, ["Keep", "Extend"])

        block = _choices_block(["Keep", "Extend"])
        assert block in prompt
        assert prompt.index(block) < prompt.index('INPUT MESSAGE: "keep"')

    def test_an_open_ended_question_asks_for_no_answers(self) -> None:
        processor = object.__new__(AIMessageProcessor)

        prompt = processor._create_processing_prompt("shade", "test", OPEN_ENDED, None)

        assert prompt == processor._create_processing_prompt("shade", "test", OPEN_ENDED, [])


def _embedded(
    text: str, vector: list[float], question: str | None = None, answer: str | None = None
) -> EmbeddedMessage:
    metadata: dict[str, Any] = {}
    if question:
        metadata["Question"] = question
    if answer:
        metadata[ANSWER_METADATA_KEY] = answer
    return EmbeddedMessage(
        id=text,
        atomic_message_id=text,
        csv_file="test.csv",
        csv_row_index=0,
        text=text,
        original_text=text,
        campaign_source="test",
        embeddings=EmbeddingData(embedding_3072d=np.array(vector)),
        metadata=metadata,
    )


def _engine(n_clusters: int) -> HierarchicalClusterEngine:
    config = PipelineConfig()
    config.hierarchical = {**config.hierarchical, "n_clusters": n_clusters, "linkage": "average", "affinity": "cosine"}
    return HierarchicalClusterEngine(config)


def _groups(clustered: list[ClusteredMessage]) -> dict[int, set[str]]:
    groups: dict[int, set[str]] = {}
    for message in clustered:
        groups.setdefault(message.cluster_assignment.cluster_id, set()).add(message.text)
    return groups


class TestAnswerFirstClustering:
    def test_opposite_answers_never_share_a_group(self) -> None:
        # Close embeddings, as a bare "keep" and a bare "extend" rewritten against the
        # same question would have: embedding clustering alone could put them together.
        messages = [
            _embedded("keep 1", [1.0, 0.0, 0.0], KEEP_OR_EXTEND, "Keep"),
            _embedded("extend 1", [1.0, 0.01, 0.0], KEEP_OR_EXTEND, "Extend"),
            _embedded("keep 2", [1.0, 0.0, 0.01], KEEP_OR_EXTEND, "Keep"),
            _embedded("extend 2", [1.0, 0.02, 0.0], KEEP_OR_EXTEND, "Extend"),
        ]

        clustered = _engine(1).cluster_messages(messages)

        assert sorted(_groups(clustered).values(), key=sorted) == [{"extend 1", "extend 2"}, {"keep 1", "keep 2"}]
        assert {m.cluster_assignment.clustering_algorithm for m in clustered} == {ANSWER_CLUSTERING}

    def test_statements_without_an_answer_still_cluster_by_embedding(self) -> None:
        messages = [
            _embedded("keep", [1.0, 0.0, 0.0], KEEP_OR_EXTEND, "Keep"),
            _embedded("potholes a", [0.0, 1.0, 0.0], KEEP_OR_EXTEND),
            _embedded("potholes b", [0.0, 1.0, 0.05], KEEP_OR_EXTEND),
            _embedded("dogs a", [0.0, 0.0, 1.0], KEEP_OR_EXTEND),
            _embedded("dogs b", [0.05, 0.0, 1.0], KEEP_OR_EXTEND),
        ]

        clustered = _engine(2).cluster_messages(messages)

        groups = sorted(_groups(clustered).values(), key=sorted)
        assert groups == [{"dogs a", "dogs b"}, {"keep"}, {"potholes a", "potholes b"}]
        assert len(_groups(clustered)) == 3

    def test_the_same_answer_to_two_questions_stays_apart(self) -> None:
        messages = [
            _embedded("yes crosswalk", [1.0, 0.0], CROSSWALK, "Yes"),
            _embedded("yes hours", [1.0, 0.0], "Should the pool open earlier? Reply YES or NO.", "Yes"),
        ]

        assert len(_groups(_engine(1).cluster_messages(messages))) == 2

    def test_a_run_without_choices_clusters_as_before(self) -> None:
        messages = [
            _embedded("potholes a", [0.0, 1.0]),
            _embedded("potholes b", [0.0, 1.0]),
            _embedded("dogs", [1.0, 0.0]),
        ]

        clustered = _engine(2).cluster_messages(messages)

        assert {m.cluster_assignment.clustering_algorithm for m in clustered} == {"hierarchical"}
        assert sorted(_groups(clustered).values(), key=sorted) == [{"dogs"}, {"potholes a", "potholes b"}]


def _clustered(text: str, cluster_id: int, algorithm: str) -> ClusteredMessage:
    return ClusteredMessage(
        id=text,
        embedded_message_id=text,
        csv_file="test.csv",
        csv_row_index=0,
        text=text,
        original_text=text,
        campaign_source="test",
        cluster_assignment=ClusterAssignment(cluster_id=cluster_id, clustering_algorithm=algorithm),
        embeddings=EmbeddingData(embedding_3072d=np.array([1.0, 0.0])),
    )


class TestMergerLeavesAnswerGroupsAlone:
    async def test_answer_groups_are_never_merge_candidates(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("GEMINI_API_KEY", "test-key")
        merger = ClusterMerger(PipelineConfig())
        merger.enabled = True
        offered: list[set[int]] = []

        async def capture(themes: dict[int, ClusterTheme], centroids: object) -> tuple[dict[int, int], list[object]]:
            offered.append(set(themes))
            return {}, []

        monkeypatch.setattr(merger, "_identify_mergeable_clusters", capture)
        messages = [
            _clustered("potholes", 0, "hierarchical"),
            _clustered("roads", 1, "hierarchical"),
            _clustered("keep", 2, ANSWER_CLUSTERING),
            _clustered("extend", 3, ANSWER_CLUSTERING),
        ]
        themes = {cid: ClusterTheme(theme=f"theme {cid}", summary="", cluster_id=cid) for cid in range(4)}

        _, merged = await merger.merge_similar_clusters(messages, themes)

        assert offered == [{0, 1}]
        assert merged == themes

    async def test_only_answer_groups_means_nothing_to_merge(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("GEMINI_API_KEY", "test-key")
        merger = ClusterMerger(PipelineConfig())
        merger.enabled = True

        async def refuse(*args: object) -> None:
            raise AssertionError("answer groups must not reach the merge model")

        monkeypatch.setattr(merger, "_identify_mergeable_clusters", refuse)
        messages = [_clustered("keep", 0, ANSWER_CLUSTERING), _clustered("extend", 1, ANSWER_CLUSTERING)]
        themes = {cid: ClusterTheme(theme=f"theme {cid}", summary="", cluster_id=cid) for cid in range(2)}

        _, merged = await merger.merge_similar_clusters(messages, themes)

        assert merged == themes


class TestAnswerReachesThePublisher:
    def test_each_cluster_carries_the_answer_its_group_holds(self) -> None:
        from serve.hierarchical_discovery.utils import create_multi_cluster_output
        from serve.v1_pipeline.adapters.clustering_adapter import ClusteringAdapter

        messages = [
            _embedded("keep", [1.0, 0.0, 0.0], KEEP_OR_EXTEND, "Keep"),
            _embedded("extend", [1.0, 0.01, 0.0], KEEP_OR_EXTEND, "Extend"),
            _embedded("potholes", [0.0, 1.0, 0.0], KEEP_OR_EXTEND),
        ]
        for i, message in enumerate(messages):
            message.metadata["Contact Phone Number"] = f"memo-{i}"
        clustered = _engine(1).cluster_messages(messages)

        output = create_multi_cluster_output(
            {"3": {"clustered_messages": clustered, "analyzed_clusters": []}}, messages, None, "test"
        )
        parsed = ClusteringAdapter()._parse_clustering_results_from_objects(output)

        answers = {record["phone_number"]: record["cluster_data"]["3"]["answer"] for record in parsed.values()}
        assert answers == {"memo-0": "Keep", "memo-1": "Extend", "memo-2": None}
