import importlib.util
import io
import json
import subprocess
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "await_checks", Path(__file__).with_name("await-checks.py")
)
gate = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = gate
spec.loader.exec_module(gate)

REPO = "thegoodparty/omni"
SHA = "a" * 40
TIP = "b" * 40
RELEASE_ID = 30
ABSENT = gate.REQUIRED[:4]


def workflow_runs(workflow, sha=SHA):
    return f"actions/workflows/{workflow}/runs?branch=main&head_sha={sha}&event=push&per_page=100"


def commit_checks(sha=SHA):
    return f"commits/{sha}/check-runs?filter=all&per_page=100"


def run(run_id, workflow, **overrides):
    return {
        "id": run_id,
        "path": f".github/workflows/{workflow}",
        "head_sha": SHA,
        "event": "push",
        "head_branch": "main",
        "status": "completed",
        "conclusion": "success",
    } | overrides


def check(run_id, job_id=1, **overrides):
    return {
        "head_sha": SHA,
        "app": {"slug": "github-actions"},
        "details_url": f"https://github.com/{REPO}/actions/runs/{run_id}/job/{job_id}",
        "name": "Check",
        "status": "completed",
        "conclusion": "success",
    } | overrides


class AwaitChecksTest(unittest.TestCase):
    def setUp(self):
        self.fixtures = {
            workflow_runs(workflow): [{"workflow_runs": [run(100 + i, workflow)]}]
            for i, workflow in enumerate(gate.REQUIRED)
        }
        self.github = gate.GitHub(REPO)
        self.requests = []
        mock = patch.object(gate.subprocess, "run", side_effect=self.request)
        mock.start()
        self.addCleanup(mock.stop)
        self.logs = io.StringIO()
        self.enterContext(redirect_stdout(self.logs))

    def request(self, argv, **kwargs):
        if argv[:2] == ["gh", "run"]:
            self.assertEqual(argv[2:], ["cancel", str(RELEASE_ID), "-R", REPO])
            self.requests.append("cancel")
            return subprocess.CompletedProcess(argv, 0)
        self.assertEqual(argv[:2], ["gh", "api"])
        endpoint = argv[2].removeprefix(f"repos/{REPO}/")
        self.requests.append(endpoint)
        fixture = self.fixtures[endpoint]
        if isinstance(fixture, str):
            raise subprocess.CalledProcessError(1, argv, stderr=fixture)
        self.assertEqual(
            argv[3:], ["--paginate", "--slurp"] if isinstance(fixture, list) else []
        )
        return subprocess.CompletedProcess(argv, 0, stdout=json.dumps(fixture))

    def setup_missing(self, *workflows):
        for workflow in workflows:
            self.fixtures[workflow_runs(workflow)] = [{"workflow_runs": []}]
        self.fixtures[commit_checks()] = [{"check_runs": []}]

    def link_run(self, run_id, workflow, **overrides):
        self.fixtures[commit_checks()][-1]["check_runs"].append(check(run_id))
        self.fixtures[f"actions/runs/{run_id}"] = run(run_id, workflow, **overrides)

    def result(self, event="workflow_dispatch"):
        return gate.wait_for_checks(self.github, SHA, event, RELEASE_ID, timeout=0)

    def test_indexed_success_does_not_use_fallback(self):
        self.assertEqual(self.result(), 0)
        self.assertNotIn(commit_checks(), self.requests)

    def test_recovers_four_missing_push_runs_using_all_check_pages(self):
        self.setup_missing(*ABSENT)
        self.fixtures[commit_checks()].append({"check_runs": []})
        for i, workflow in enumerate(ABSENT, start=1):
            self.link_run(i, workflow)
        self.fixtures[commit_checks()][-1]["check_runs"].extend(
            [
                check(1, job_id=2),
                check(104),
                check(RELEASE_ID),
            ]
        )
        self.assertEqual(self.result(), 0)
        self.assertEqual(self.requests.count(commit_checks()), 1)
        self.assertEqual(self.requests.count("actions/runs/1"), 1)
        self.assertNotIn("actions/runs/104", self.requests)
        self.assertNotIn(f"actions/runs/{RELEASE_ID}", self.requests)
        self.assertIn(
            "listing returned no runs; verified main push run(s) 1: green",
            self.logs.getvalue(),
        )

    def test_recovers_from_index_read_error(self):
        workflow = ABSENT[0]
        self.setup_missing(workflow)
        self.fixtures[workflow_runs(workflow)] = "gh: Bad Gateway (HTTP 502)"
        self.link_run(1, workflow)
        self.assertEqual(self.result(), 0)
        self.assertIn("HTTP 502", self.logs.getvalue())

    def test_check_names_do_not_replace_push_workflow_identity(self):
        workflow = ABSENT[0]
        self.setup_missing(workflow)
        self.link_run(1, workflow, event="pull_request")
        self.link_run(2, workflow, event="workflow_dispatch")
        self.link_run(3, workflow, head_branch="other")
        self.link_run(4, workflow, head_sha=TIP)
        self.link_run(5, "unrelated.yml")
        self.fixtures[commit_checks()][0]["check_runs"].extend(
            [
                check(6, details_url="https://another.example/actions/runs/6/job/1"),
                check(7, app={"slug": "another-app"}),
            ]
        )
        for item in self.fixtures[commit_checks()][0]["check_runs"]:
            item["name"] = "Validate (gp-api)"
        self.assertEqual(self.result(), 1)
        self.assertIn("no matching main push run", self.logs.getvalue())
        self.assertNotIn("actions/runs/6", self.requests)
        self.assertNotIn("actions/runs/7", self.requests)

    def test_does_not_take_success_from_a_job_if_its_workflow_failed(self):
        workflow = ABSENT[0]
        self.setup_missing(workflow)
        self.link_run(1, workflow, conclusion="failure")
        self.assertEqual(self.result(), 1)
        self.assertIn(f"Dev checks failed for {SHA}: {workflow}", self.logs.getvalue())

    def test_completed_green_twin_allows_cancelled_twin(self):
        workflow = ABSENT[0]
        self.setup_missing(workflow)
        self.link_run(1, workflow, conclusion="cancelled")
        self.link_run(2, workflow)
        self.assertEqual(self.result(), 0)

    def test_running_twin_is_still_pending(self):
        workflow = ABSENT[0]
        self.setup_missing(workflow)
        self.link_run(1, workflow, status="queued", conclusion=None)
        self.link_run(2, workflow)
        self.assertEqual(self.result(), 1)
        self.assertIn("Workflows still running", self.logs.getvalue())

    def test_waits_for_a_linked_run_to_complete(self):
        workflow = ABSENT[0]
        self.setup_missing(workflow)
        self.link_run(1, workflow, status="in_progress", conclusion=None)

        def complete_run(seconds):
            self.assertEqual(seconds, 60)
            self.fixtures["actions/runs/1"] = run(1, workflow)

        with patch.object(gate.time, "sleep", side_effect=complete_run) as sleep:
            self.assertEqual(
                gate.wait_for_checks(self.github, SHA, "push", RELEASE_ID), 0
            )
        sleep.assert_called_once()
        self.assertEqual(self.requests.count("actions/runs/1"), 2)

    def test_missing_and_running_have_distinct_diagnostics(self):
        self.setup_missing(ABSENT[0])
        self.fixtures[workflow_runs(ABSENT[1])][0]["workflow_runs"][0]["status"] = (
            "in_progress"
        )
        self.assertEqual(self.result(), 1)
        self.assertIn(
            f"Workflows still running for {SHA}: {ABSENT[1]}", self.logs.getvalue()
        )
        self.assertIn("Could not confirm all required dev checks", self.logs.getvalue())

    def test_unreadable_check_runs_fail_closed(self):
        self.setup_missing(ABSENT[0])
        self.fixtures[commit_checks()] = "gh: Resource not accessible (HTTP 403)"
        self.assertEqual(self.result(), 1)
        self.assertIn(
            "check runs unreadable: gh: Resource not accessible (HTTP 403)",
            self.logs.getvalue(),
        )

    def test_unreadable_linked_run_fails_closed(self):
        workflow = ABSENT[0]
        self.setup_missing(workflow)
        self.link_run(1, workflow)
        self.fixtures["actions/runs/1"] = "gh: Service Unavailable (HTTP 503)"
        self.assertEqual(self.result(), 1)
        self.assertIn("could not read linked runs: 1:", self.logs.getvalue())

    def test_partial_fallback_does_not_label_a_cancelled_twin_red(self):
        workflow = ABSENT[0]
        self.setup_missing(workflow)
        self.link_run(1, workflow, conclusion="cancelled")
        self.link_run(2, workflow)
        self.fixtures["actions/runs/2"] = "gh: Service Unavailable (HTTP 503)"
        self.assertEqual(self.result(), 1)
        self.assertIn("Could not confirm all required dev checks", self.logs.getvalue())
        self.assertNotIn("Dev checks failed", self.logs.getvalue())

    def test_unknown_push_result_does_not_attempt_to_cancel(self):
        self.setup_missing(ABSENT[0])
        self.assertEqual(self.result(event="push"), 1)
        self.assertNotIn("commits/main", self.requests)

    def test_red_run_only_superseded_if_newer_train_exists_and_checks_pass(self):
        workflow = ABSENT[0]
        self.fixtures["commits/main"] = {"sha": TIP}
        self.fixtures[f"compare/{SHA}...{TIP}"] = {"status": "ahead"}
        newer_train = workflow_runs("release.yml", TIP)
        self.fixtures[newer_train] = [{"workflow_runs": []}]
        self.assertEqual(gate.superseded(self.github, SHA, [workflow]), ("no", TIP))
        self.fixtures[newer_train] = [
            {
                "workflow_runs": [
                    run(
                        40,
                        "release.yml",
                        head_sha=TIP,
                        status="queued",
                        conclusion=None,
                    ),
                ]
            }
        ]
        self.fixtures[workflow_runs(workflow, TIP)] = [
            {"workflow_runs": [run(41, workflow, head_sha=TIP)]}
        ]
        self.assertEqual(gate.superseded(self.github, SHA, [workflow]), ("yes", TIP))

    def test_retries_unreadable_newer_check_before_cancelling(self):
        workflow = ABSENT[0]
        self.fixtures[workflow_runs(workflow)] = [
            {"workflow_runs": [run(1, workflow, conclusion="failure")]},
        ]
        self.fixtures["commits/main"] = {"sha": TIP}
        self.fixtures[f"compare/{SHA}...{TIP}"] = {"status": "ahead"}
        newer_train = workflow_runs("release.yml", TIP)
        newer_check = workflow_runs(workflow, TIP)
        self.fixtures[newer_train] = "gh: Bad Gateway (HTTP 502)"
        self.fixtures[newer_check] = "gh: Service Unavailable (HTTP 503)"

        def recover(seconds):
            if self.fixtures[newer_train] == "gh: Bad Gateway (HTTP 502)":
                self.assertEqual(seconds, 30)
                self.fixtures[newer_train] = [
                    {
                        "workflow_runs": [
                            run(
                                40,
                                "release.yml",
                                head_sha=TIP,
                                status="queued",
                                conclusion=None,
                            ),
                        ]
                    }
                ]
            elif self.fixtures[newer_check] == "gh: Service Unavailable (HTTP 503)":
                self.assertEqual(seconds, 30)
                self.fixtures[newer_check] = [
                    {"workflow_runs": [run(41, workflow, head_sha=TIP)]}
                ]
            else:
                self.assertEqual(seconds, 120)

        with patch.object(gate.time, "sleep", side_effect=recover) as sleep:
            self.assertEqual(
                gate.wait_for_checks(self.github, SHA, "push", RELEASE_ID), 1
            )
        self.assertEqual(sleep.call_count, 3)
        self.assertEqual(self.requests.count("cancel"), 1)
        self.assertNotIn("Dev checks failed", self.logs.getvalue())
        self.assertIn("HTTP 502", self.logs.getvalue())
        self.assertIn("HTTP 503", self.logs.getvalue())


if __name__ == "__main__":
    unittest.main()
