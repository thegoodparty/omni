import json
import os
import re
import subprocess
import time
from dataclasses import dataclass

REQUIRED = (
    "gp-api.yml",
    "gp-webapp.yml",
    "gp-admin.yml",
    "candidate-sites.yml",
    "gp-ai.yml",
)
WORKFLOWS = ".github/workflows/"


class ReadError(Exception):
    pass


@dataclass(frozen=True)
class Run:
    id: int
    path: str
    sha: str
    branch: str
    event: str
    status: str
    conclusion: str | None

    @classmethod
    def from_response(cls, data):
        try:
            run = cls(
                *(
                    data[key]
                    for key in (
                        "id",
                        "path",
                        "head_sha",
                        "head_branch",
                        "event",
                        "status",
                        "conclusion",
                    )
                )
            )
        except (KeyError, TypeError) as error:
            raise ReadError("GitHub returned an incomplete workflow run") from error
        if (
            type(run.id) is not int
            or not all(
                isinstance(value, str) and value
                for value in (
                    run.path,
                    run.sha,
                    run.branch,
                    run.event,
                    run.status,
                )
            )
            or (run.status == "completed" and not isinstance(run.conclusion, str))
        ):
            raise ReadError("GitHub returned an incomplete workflow run")
        return run

    def is_main_push(self, sha: str) -> bool:
        return self.sha == sha and self.branch == "main" and self.event == "push"


def verdict(runs: list[Run]) -> str:
    if not runs:
        return "absent"
    if any(run.status != "completed" for run in runs):
        return "running"
    if any(run.conclusion == "success" for run in runs):
        return "green"
    return "red"


class GitHub:
    def __init__(self, repo: str) -> None:
        self.repo = repo
        self.job_url = re.compile(
            rf"https://github\.com/{re.escape(repo)}/actions/runs/([0-9]+)/job/[0-9]+",
        )
        self.unrelated_run_ids: set[int] = set()

    def read(self, path, *flags):
        try:
            result = subprocess.run(
                ["gh", "api", f"repos/{self.repo}/{path}", *flags],
                capture_output=True,
                check=True,
                text=True,
                timeout=20,
            )
            return json.loads(result.stdout)
        except subprocess.CalledProcessError as error:
            message = " ".join(error.stderr.split())[:200]
            raise ReadError(message or f"gh api exited {error.returncode}") from error
        except subprocess.TimeoutExpired as error:
            raise ReadError("gh api did not respond within 20 seconds") from error
        except (json.JSONDecodeError, OSError) as error:
            raise ReadError("could not read a GitHub API response") from error

    def read_pages(self, path, array_key):
        pages = self.read(path, "--paginate", "--slurp")
        if (
            not isinstance(pages, list)
            or not pages
            or any(
                not isinstance(page, dict) or not isinstance(page.get(array_key), list)
                for page in pages
            )
        ):
            raise ReadError(f"GitHub returned an invalid {array_key} list")
        return [item for page in pages for item in page[array_key]]

    def workflow_runs(self, sha: str, workflow: str) -> list[Run]:
        data = self.read_pages(
            f"actions/workflows/{workflow}/runs?branch=main&head_sha={sha}&event=push&per_page=100",
            "workflow_runs",
        )
        runs = [Run.from_response(item) for item in data]
        if any(
            not run.is_main_push(sha) or run.path != WORKFLOWS + workflow
            for run in runs
        ):
            raise ReadError(
                "the workflow listing returned a run outside the requested push"
            )
        return runs

    def recover_runs(
        self,
        sha: str,
        missing: dict[str, str],
        known_run_ids: set[int],
    ) -> tuple[dict[str, list[Run]], list[str]]:
        recovered: dict[str, list[Run]] = {workflow: [] for workflow in missing}
        checks = self.read_pages(
            f"commits/{sha}/check-runs?filter=all&per_page=100",
            "check_runs",
        )
        run_ids = set()
        for check in checks:
            if (
                not isinstance(check, dict)
                or check.get("head_sha") != sha
                or not isinstance(check.get("app"), dict)
                or check["app"].get("slug") != "github-actions"
            ):
                continue
            url = check.get("details_url")
            match = self.job_url.fullmatch(url) if isinstance(url, str) else None
            if match:
                run_ids.add(int(match[1]))

        # Check names and conclusions can come from PRs or other workflows. Use
        # the links only to find run IDs, then read the full run for each one.
        unreadable = []
        for run_id in sorted(run_ids - self.unrelated_run_ids - known_run_ids):
            try:
                run = Run.from_response(self.read(f"actions/runs/{run_id}"))
                if run.id != run_id:
                    raise ReadError("GitHub returned a different run ID")
            except ReadError as error:
                unreadable.append(f"{run_id}: {error}")
                continue
            workflow = run.path.removeprefix(WORKFLOWS)
            if (
                not run.is_main_push(sha)
                or run.path != WORKFLOWS + workflow
                or workflow not in REQUIRED
            ):
                self.unrelated_run_ids.add(run_id)
            elif workflow in missing:
                recovered[workflow].append(run)
        return recovered, unreadable


def superseded(
    github: GitHub, sha: str, workflows: list[str]
) -> tuple[str, str | None]:
    try:
        tip = github.read("commits/main")["sha"]
        if not isinstance(tip, str) or not re.fullmatch(r"[0-9a-f]{40}", tip):
            return "no", None
        if tip == sha or github.read(f"compare/{sha}...{tip}")["status"] != "ahead":
            return "no", tip
    except (ReadError, KeyError, TypeError):
        return "no", None

    try:
        # A docs-only push or a missed push event might never start a train.
        if verdict(github.workflow_runs(tip, "release.yml")) not in (
            "running",
            "green",
        ):
            return "no", tip
        states = [
            verdict(github.workflow_runs(tip, workflow)) for workflow in workflows
        ]
    except ReadError as error:
        print(f"Could not read the newer train or its checks on {tip}: {error}.")
        return "wait", tip
    if "red" in states:
        return "no", tip
    return ("yes" if all(state == "green" for state in states) else "wait"), tip


def poll(
    github: GitHub, sha: str, release_run_id: int
) -> tuple[dict[str, str], dict[str, str], bool]:
    states, missing = {}, {}
    known_run_ids = {release_run_id}
    for workflow in REQUIRED:
        try:
            runs = github.workflow_runs(sha, workflow)
            known_run_ids.update(run.id for run in runs)
            state = verdict(runs)
            if state == "absent":
                missing[workflow] = "listing returned no runs"
            else:
                states[workflow] = state
        except ReadError as error:
            missing[workflow] = f"listing unreadable: {error}"
    if not missing:
        return states, missing, False

    try:
        recovered, unreadable = github.recover_runs(sha, missing, known_run_ids)
    except ReadError as error:
        return (
            states,
            {
                wf: f"{reason}; check runs unreadable: {error}"
                for wf, reason in missing.items()
            },
            True,
        )

    for workflow, runs in recovered.items():
        state = verdict(runs)
        # A linked run we could not read may be a green twin of a failed run.
        if state == "absent" or (state == "red" and unreadable):
            context = (
                f"could not read linked runs: {'; '.join(unreadable)}"
                if unreadable
                else "no matching main push run found through commit checks"
            )
            missing[workflow] += f"; {context}"
            continue
        states[workflow] = state
        if state in ("green", "red"):
            ids = ", ".join(str(run.id) for run in runs)
            print(
                f"::warning::{workflow}: {missing[workflow]}; verified main push run(s) {ids}: {state}."
            )
        del missing[workflow]
    return states, missing, True


def wait_for_checks(
    github: GitHub, sha: str, event: str, release_run_id: int, timeout: int = 3600
) -> int:
    deadline = time.monotonic() + timeout
    while True:
        states, missing, used_fallback = poll(github, sha, release_run_id)
        red = [workflow for workflow, state in states.items() if state == "red"]
        running = [workflow for workflow, state in states.items() if state == "running"]
        remaining = deadline - time.monotonic()
        if red:
            state, tip = (
                superseded(github, sha, red) if event == "push" else ("no", None)
            )
            if state == "yes":
                print(
                    f"::notice::Superseded: failed workflows {', '.join(red)} passed on {tip}. Cancelling this run."
                )
                result = subprocess.run(
                    ["gh", "run", "cancel", str(release_run_id), "-R", github.repo],
                    check=False,
                )
                if result.returncode == 0:
                    time.sleep(120)
                print(f"::error::Could not cancel superseded run {release_run_id}.")
                return 1
            if state != "wait" or remaining <= 0:
                print(
                    f"::error::Dev checks failed for {sha}: {', '.join(red)}. Skipping deploy."
                )
                return 1
            print(f"Waiting for the newer train at {tip} to pass: {', '.join(red)}.")
        elif not missing and not running:
            print(f"All required dev checks are green for {sha}.")
            return 0
        else:
            if running:
                print(f"Workflows still running for {sha}: {', '.join(running)}.")
            for workflow, reason in missing.items():
                print(f"Workflow result unconfirmed for {sha}: {workflow} ({reason}).")
            if remaining <= 0:
                message = (
                    "Could not confirm all required dev checks"
                    if missing
                    else "Timed out waiting for dev checks"
                )
                print(f"::error::{message} on {sha}. Skipping deploy.")
                return 1
        # Discovering and verifying fallback runs costs more requests per poll.
        time.sleep(min(60 if used_fallback else 30, remaining))


def main() -> int:
    sha = os.environ["SHA"]
    if not re.fullmatch(r"[0-9a-fA-F]{40}", sha):
        print("::error::Provide a full commit SHA for the release candidate.")
        return 1
    return wait_for_checks(
        GitHub(os.environ["REPO"]),
        sha.lower(),
        os.environ["EVENT"],
        int(os.environ["RUN_ID"]),
    )


if __name__ == "__main__":
    raise SystemExit(main())
