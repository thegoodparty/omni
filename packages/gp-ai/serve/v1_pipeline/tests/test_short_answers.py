from datetime import UTC, datetime
from pathlib import Path

import pytest

from serve.hierarchical_discovery.models import PipelineConfig, RawMessage
from serve.hierarchical_discovery.stages.ai_message_processor import AIMessageProcessor
from serve.hierarchical_discovery.stages.content_filter import EnhancedContentFilter
from serve.v1_pipeline.adapters.clustering_adapter import ClusteringAdapter
from serve.v1_pipeline.models.unified_record import ConsolidatedMessage
from serve.v1_pipeline.tests.test_feedback_source import RUN_ID, _feedback_env, _run_pipeline

QUESTION = "Should the city STAY with its waste vendor or SWITCH? Reply STAY or SWITCH."


def _csv(rows: list[tuple[str, str, str, str]]) -> str:
    def field_(value: str) -> str:
        return '"' + value.replace('"', '""') + '"'

    lines = ["respondent_id,message_text,sent_at,question"]
    lines.extend(",".join(field_(value) for value in row) for row in rows)
    return "\n".join([*lines, ""])


def _message(question: str | None) -> ConsolidatedMessage:
    return ConsolidatedMessage(
        phone_number="r1",
        message_text="SWITCH",
        sent_at=datetime(2026, 12, 1, tzinfo=UTC),
        round="R1",
        question=question,
    )


def _prompt(question: str | None) -> str:
    processor = object.__new__(AIMessageProcessor)
    return processor._create_processing_prompt("SWITCH", "fulshear", question)


class TestQuestionReachesClustering:
    @pytest.mark.asyncio
    async def test_each_reply_carries_the_question_it_answered(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        rows = [
            ("r1", "STAY", "2026-12-01T14:05:00Z", QUESTION),
            ("r2", "switch", "2026-12-01T14:06:00Z", QUESTION),
            ("r3", "The road is cracked", "2026-12-01T14:07:00Z", ""),
        ]
        run = await _run_pipeline(tmp_path, monkeypatch, RUN_ID, _csv(rows), _feedback_env())

        assert [message.question for message in run.clusterer.received] == [QUESTION, QUESTION, None]

    @pytest.mark.asyncio
    async def test_a_file_with_no_question_column_reads_as_before(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        csv = 'respondent_id,message_text,sent_at\n"r1","STAY","2026-12-01T14:05:00Z"\n'
        run = await _run_pipeline(tmp_path, monkeypatch, RUN_ID, csv, _feedback_env())

        assert [message.question for message in run.clusterer.received] == [None]


class TestQuestionReachesTheProcessor:
    def test_the_question_rides_in_the_message_metadata(self) -> None:
        adapter = ClusteringAdapter()

        [with_question, without] = adapter._convert_to_raw_messages([_message(QUESTION), _message(None)], "run")

        assert with_question.metadata["Question"] == QUESTION
        assert "Question" not in without.metadata

    def test_a_short_answer_is_read_against_its_question(self) -> None:
        prompt = _prompt(QUESTION)

        assert QUESTION in prompt
        assert "Never filter it out" in prompt
        assert prompt.index(QUESTION) < prompt.index('INPUT MESSAGE: "SWITCH"')

    def test_with_no_question_the_prompt_is_unchanged(self) -> None:
        assert "QUESTION THEY WERE ASKED" not in _prompt(None)
        assert _prompt(None) == _prompt("")


def _passes_filter(text: str, question: str | None) -> bool:
    content_filter = EnhancedContentFilter(PipelineConfig())
    metadata = {"Question": question} if question else {}
    return content_filter.filter_message(RawMessage(original_text=text, metadata=metadata)).passed


class TestTinyAnswersPassTheFilter:
    @pytest.mark.parametrize("reply", ["no", "A", "1"])
    def test_a_one_or_two_character_answer_to_a_question_is_kept(self, reply: str) -> None:
        assert _passes_filter(reply, "Should Oak Street get a stop sign? Reply yes or no.")

    def test_with_no_question_a_tiny_reply_is_still_dropped(self) -> None:
        assert not _passes_filter("no", None)

    def test_stop_is_dropped_whatever_the_question(self) -> None:
        assert not _passes_filter("STOP", QUESTION)
