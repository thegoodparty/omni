import argparse
import io
import json
import math
import re
import subprocess
import sys
import time
import zipfile
import zlib
from concurrent.futures import ThreadPoolExecutor


WORKFLOW = '.github/workflows/gp-api.yml'
MARKER = '<!-- gp-api-event-loop-advisory -->'
THRESHOLD_MS = 250
SHARDS = range(1, 5)
REPLAYS = (
    ('statewide Civic read', 'statewide Civic results'),
    ('Peerly loopback',),
    ('Peerly scheduled sweep',),
)
MAX_ARTIFACT_BYTES = 8 * 1024 * 1024
MAX_ATTEMPTS = 10
MAX_DETAILS = 12
SHA = re.compile(r'[a-f0-9]{40}')
SOURCE = re.compile(r'(?:[\w-][\w.-]*/)*[\w.-]+\.test\.ts', re.ASCII)
TASK = re.compile(r'-?\d{1,10}(?:_\d+)+', re.ASCII)
ROUTE = re.compile(
    r'(?:<unmatched>|[A-Z-]+ (?=/)(?:/(?:[\w.*-]+|[\w.*-]*:[\w-]+\??))*/?)',
    re.ASCII,
)
JOB = re.compile(r'[A-Za-z][\w-]*', re.ASCII)


class Unavailable(Exception):
    pass


def safe_string(value, pattern, limit=180):
    return isinstance(value, str) and len(value) <= limit and pattern.fullmatch(value)


def milliseconds(value):
    return type(value) in (int, float) and 0 <= value < 1e12 and math.isfinite(value)


def format_ms(value):
    return f'{value:,.1f} ms' if milliseconds(value) else 'unmeasured'


def active_run_id(repo, snapshot):
    pattern = re.compile(rf'https://github\.com/{re.escape(repo)}/actions/runs/(\d+)/job/\d+')
    ids = (
        int(match[1])
        for check in snapshot['statusCheckRollup']
        if check.get('name') == 'Validate (gp-api)'
        if (match := pattern.fullmatch(check.get('detailsUrl') or ''))
    )
    return max(ids, default=None)


class GitHub:
    def __init__(self, repo):
        if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repo):
            raise Unavailable('invalid repository')
        self.repo = repo
        self.deadline = time.monotonic() + 45

    def gh(self, *args):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise Unavailable('GitHub read deadline reached')
        try:
            return subprocess.run(
                ['gh', *args], check=True, capture_output=True,
                timeout=min(12, remaining),
            ).stdout
        except (OSError, subprocess.SubprocessError):
            raise Unavailable('GitHub request failed') from None

    def api(self, path, *args):
        return self.gh('api', f'repos/{self.repo}/{path}', *args)

    def read(self, path, *args):
        return json.loads(self.api(path, *args))

    def run(self, run_id):
        run = self.read(f'actions/runs/{run_id}')
        if (run['id'] != run_id or run['event'] != 'pull_request'
                or run['path'] != WORKFLOW or not safe_string(run['head_sha'], SHA)):
            raise Unavailable('not a gp-api pull request run')
        return run

    def pr_snapshot(self, pr):
        return json.loads(self.gh(
            'pr', 'view', str(pr), '--repo', self.repo,
            '--json', 'headRefOid,baseRefName,state,statusCheckRollup',
        ))

    def current_pr_run(self, pr, run):
        snapshot = self.pr_snapshot(pr)
        return (snapshot['state'] == 'OPEN'
                and snapshot['baseRefName'] == 'main'
                and snapshot['headRefOid'] == run['head_sha']
                and active_run_id(self.repo, snapshot) == run['id'])

    def reports(self, artifact):
        if artifact['expired'] or artifact['size_in_bytes'] > MAX_ARTIFACT_BYTES:
            raise Unavailable('expired or oversized artifact')
        archive = self.api(f'actions/artifacts/{artifact["id"]}/zip')
        if len(archive) > MAX_ARTIFACT_BYTES:
            raise Unavailable('oversized archive')
        with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
            reports = {}
            for name in ('gp-api-route-heartbeat.json', 'gp-api-event-loop-replay.json'):
                entries = [entry for entry in bundle.infolist() if entry.filename == name]
                if len(entries) != 1 or entries[0].file_size > MAX_ARTIFACT_BYTES:
                    continue
                try:
                    reports[name] = json.loads(bundle.read(entries[0]))
                except (EOFError, RuntimeError, ValueError, zipfile.BadZipFile, zlib.error):
                    continue
            return reports


def heartbeat(report, run_id, attempt, shard, notices, flags, tested_shas):
    source = f'attempt {attempt}, shard {shard}'
    run = report['run']
    if (report['schemaVersion'] != 1 or report['thresholdMs'] != THRESHOLD_MS
            or run['runId'] != str(run_id) or run['runAttempt'] != str(attempt)
            or run['shard'] != f'{shard}/4' or not safe_string(run['sha'], SHA)):
        raise Unavailable('invalid heartbeat identity')
    tested_shas.add(run['sha'])
    count, measured = 0, 0
    verdict = {'success': 'passed', 'failure': 'failed'}.get(run['testOutcome'], 'unknown')
    for sample in report['tests']:
        gap = sample['worstGap']
        if gap is None:
            continue
        duration = gap['durationMs']
        if not milliseconds(duration):
            raise Unavailable('invalid gap')
        measured += 1
        if duration <= THRESHOLD_MS:
            continue
        count += 1
        file = sample['file'] if safe_string(sample['file'], SOURCE) else 'source unavailable'
        task = sample['testId'] if safe_string(sample['testId'], TASK, 64) else 'unavailable'
        routes = [row['name'] for row in gap['routes'] if safe_string(row['name'], ROUTE)]
        jobs = [row['name'] for row in gap['jobs'] if safe_string(row['name'], JOB)]
        flags.append((duration, f'{source}\n'
                      f'  - **Test:** `{file}` · **Test ID:** `{task}`\n'
                      f'  - **Gap began:** {format_ms(gap["startMs"])} after test timing started '
                      f'· **Measured test time:** {format_ms(sample["elapsedMs"])} '
                      f'· **Shard test step:** {verdict}\n'
                      f'  - **Overlapped the gap:** HTTP routes: `{", ".join(routes[:3]) or "none"}` '
                      f'· jobs: `{", ".join(jobs[:3]) or "none"}`'))
    if (report['measurementStatus'] != 'available' or not measured
            or report['summary']['measured'] != measured or report['summary']['flagged'] != count):
        notices.append(f'{source}: heartbeat measurements missing or incomplete.')
    if verdict != 'passed':
        notices.append(f'{source}: test step outcome {verdict}.')
    return run['sha']


def replay(report, run_id, attempt, heartbeat_sha, notices, flags, results, tested_shas):
    for labels in REPLAYS:
        name = ' / '.join(labels)
        prefix = f'attempt {attempt}, {name}'
        cases = [case for case in report if case['labels'] == list(labels)]
        if len(cases) != 1:
            notices.append(f'{prefix}: expected exactly one replay report.')
            continue
        case = cases[0]
        metadata = case['metadata']
        sha = metadata['commitSha']
        if (metadata['mode'] != 'default' or metadata['workflowRunId'] != str(run_id)
                or metadata['workflowRunAttempt'] != str(attempt)
                or metadata['gapBudgetMs'] != THRESHOLD_MS or not safe_string(sha, SHA)
                or (heartbeat_sha is not None and sha != heartbeat_sha)):
            notices.append(f'{prefix}: replay identity does not match the run.')
            continue
        tested_shas.add(sha)
        measured = set()
        correctness = case['correctness']
        verdict = correctness if correctness in ('passed', 'failed') else 'unknown'
        timeout = case['timeoutPhase']
        phase = timeout if timeout in ('setup', 'workload', 'teardown') else None
        details = [f'- **Attempt {attempt} · {name}**']
        for row in case['measurements']:
            label, gap = row['label'], row['maxGapMs']
            if label not in labels or not milliseconds(gap) or label in measured:
                notices.append(f'{prefix}: invalid or duplicate replay measurements.')
                continue
            measured.add(label)
            workload_time = format_ms(row['elapsedMs'])
            details.append(f'  - **{label}:** longest event-loop gap: {format_ms(gap)} '
                           f'· measured workload time: {workload_time}')
            if gap > THRESHOLD_MS:
                flags.append((gap, f'attempt {attempt}, {label} replay\n'
                              f'  - **Measured workload time:** {workload_time} '
                              f'· **Correctness:** {verdict}'))
        details.append(f'  - **Correctness:** {verdict} · **Total replay time (including setup and teardown):** '
                       f'{format_ms(case["durationMs"])}')
        if phase:
            details.append(f'  - Timed out during {phase}.')
        results.append('\n'.join(details))
        if absent := set(labels) - measured:
            notices.append(f'{prefix}: missing measurements for {", ".join(sorted(absent))}.')
        if verdict != 'passed':
            notices.append(f'{prefix}: correctness {verdict}.')
        if phase:
            notices.append(f'{prefix}: replay timed out during {phase}.')
        elif timeout is not None:
            notices.append(f'{prefix}: replay timeout phase is unavailable.')
        if case['interrupted'] is True:
            notices.append(f'{prefix}: replay interrupted.')
        if case['malformedProgressLines'] != 0:
            notices.append(f'{prefix}: replay progress incomplete.')
        probes = case.get('probes')
        if not isinstance(probes, list) or any(
            not isinstance(probe, dict) or probe.get('label') not in labels
            or not isinstance(probe.get('status'), str) for probe in probes
        ):
            notices.append(f'{prefix}: HTTP probe measurements unavailable.')
            continue
        probed = {probe['label'] for probe in probes if probe['status'] == 'measured'}
        if absent := set(labels) - probed:
            notices.append(f'{prefix}: no overlapping HTTP probe for {", ".join(sorted(absent))}.')


def summarize(github, run):
    run_id, latest = run['id'], run['run_attempt']
    attempts = [1, *range(max(2, latest - MAX_ATTEMPTS + 2), latest + 1)]
    notices, flags, tested_shas, replay_results = [], [], set(), []
    if len(attempts) < latest:
        notices.append('Earlier attempts omitted here; see the run artifacts for all attempts.')
    try:
        archive_list = github.read(f'actions/runs/{run_id}/artifacts?per_page=100')
    except Unavailable:
        archive_list = {'total_count': 0, 'artifacts': []}
        notices.append('Artifact list unavailable.')
    if archive_list['total_count'] > len(archive_list['artifacts']):
        notices.append('Artifact list incomplete; see the run for earlier attempts.')
    artifacts = {artifact['name']: artifact for artifact in archive_list['artifacts']}
    expected = []
    skipped = False
    for attempt in attempts:
        try:
            jobs = github.read(f'actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100')['jobs']
        except Unavailable:
            jobs = []
            notices.append(f'attempt {attempt}: job status unavailable.')
        shards = {job['name']: job for job in jobs}
        attempt_shards = [shards.get(f'Test (shard {shard})') for shard in SHARDS]
        # GitHub keeps the unevaluated name when the matrix is skipped entirely.
        matrix_skipped = (shards.get('Test (shard ${{ matrix.shard }})', {}).get('conclusion') == 'skipped'
                          or all(job and job['conclusion'] == 'skipped' for job in attempt_shards))
        if attempt == 1 and matrix_skipped:
            skipped = (shards.get('Detect changes', {}).get('conclusion') == 'success'
                       and shards.get('Validate (gp-api)', {}).get('conclusion') == 'success')
            if skipped:
                continue
        for shard, job in zip(SHARDS, attempt_shards):
            name = f'gp-api-event-loop-shard-{shard}-attempt-{attempt}'
            if job or attempt == 1 or name in artifacts:
                expected.append((attempt, shard, artifacts.get(name)))

    def download(item):
        attempt, shard, artifact = item
        if artifact is None:
            return attempt, shard, {}
        try:
            return attempt, shard, github.reports(artifact)
        except (Unavailable, OSError, ValueError, zipfile.BadZipFile, RuntimeError):
            return attempt, shard, {}

    with ThreadPoolExecutor(max_workers=4) as pool:
        for attempt, shard, reports in pool.map(download, expected):
            heartbeat_sha = None
            try:
                heartbeat_sha = heartbeat(reports['gp-api-route-heartbeat.json'], run_id, attempt,
                                          shard, notices, flags, tested_shas)
            except (KeyError, TypeError, Unavailable):
                notices.append(f'attempt {attempt}, shard {shard}: heartbeat report unavailable.')
            if shard == 1:
                try:
                    replay(reports['gp-api-event-loop-replay.json'], run_id, attempt, heartbeat_sha,
                           notices, flags, replay_results, tested_shas)
                except (KeyError, TypeError, Unavailable):
                    notices.append(f'attempt {attempt}, shard 1: focused replay report unavailable.')

    if not expected and skipped and not notices:
        body = (f'{MARKER}\n### gp-api event-loop checks did not run\n\n'
                f'gp-api tests were intentionally skipped.\n\n'
                f'HEAD `{run["head_sha"]}` · [CI run](https://github.com/{github.repo}/actions/runs/{run_id}) '
                f'· attempt {latest}')
        return 'not applicable', body

    if flags:
        state = 'flagged'
        title = 'Possible gp-api event-loop stall in CI'
        delay = 'delay' if len(flags) == 1 else 'delays'
        longest = max(gap for gap, _ in flags)
        summary = (f'CI measured {len(flags)} event-loop {delay} over {THRESHOLD_MS} ms, '
                   f'reaching {format_ms(longest)}.')
    elif notices:
        state = 'unavailable'
        title = 'gp-api event-loop results are incomplete'
        summary = 'CI could not confirm a clean result. See the missing measurements or test results below.'
    else:
        state = 'clean'
        title = 'No gp-api event-loop stalls flagged in CI'
        summary = f'CI measured no event-loop delays over {THRESHOLD_MS} ms.'
    body = [
        MARKER,
        f'### {title}',
        '',
        f'**{summary}**',
        '',
    ]
    if flags or notices:
        action = ('Compare the tested commit with its base.' if flags else
                  'Check the linked CI run for missing measurements or failed steps.')
        body.extend([
            f'**Before handing off this PR:** {action} '
            'Record **Found**, **Checked**, and **Unresolved**. '
            f'[Triage guide](https://github.com/{github.repo}/blob/main/docs/testing.md#triage-a-gp-api-advisory)',
            '',
        ])
    body.extend([
        'This advisory does not block merging.',
        '',
        f'HEAD `{run["head_sha"]}` · [CI run](https://github.com/{github.repo}/actions/runs/{run_id}) '
        f'· attempts reviewed: {", ".join(map(str, attempts))}',
        f'Tested commit(s): {", ".join(f"`{sha}`" for sha in sorted(tested_shas)) or "unavailable"}',
    ])
    if flags:
        body.extend(['', '#### Flagged findings', '', *(
            f'- **Event-loop gap: {format_ms(gap)}** — {detail}'
            for gap, detail in sorted(flags, reverse=True)[:MAX_DETAILS]
        )])
        if len(flags) > MAX_DETAILS:
            body.append('- More flagged samples are retained in the run artifacts.')
    if notices:
        body.extend(['', '#### Report and test issues', '', *(f'- {notice}' for notice in notices[:MAX_DETAILS])])
        if len(notices) > MAX_DETAILS:
            body.append('- See the run artifacts and jobs for additional details.')
    if replay_results:
        body.extend(['', '#### Focused replays', '',
                     'See the run artifacts for CPU, GC, and HTTP probe timings.',
                     '', *replay_results[:MAX_DETAILS]])
    if flags or notices:
        body.extend([
            '',
            'Overlap is context, not evidence of cause. A clean rerun does not erase an earlier flag.',
        ])
    return state, '\n'.join(body)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=('watch', 'resolve', 'publish'))
    parser.add_argument('repo')
    parser.add_argument('run_id', type=int, nargs='?')
    parser.add_argument('--pr', type=int)
    parser.add_argument('--head')
    parser.add_argument('--attempt', type=int)
    args = parser.parse_args()
    run_label = 'no gp-api validation run available'
    try:
        github = GitHub(args.repo)
        if args.mode == 'watch':
            args.run_id = active_run_id(github.repo, json.load(sys.stdin))
            if args.run_id is None:
                raise Unavailable('no gp-api validation run in the readiness snapshot')
            run_label = f'https://github.com/{github.repo}/actions/runs/{args.run_id}'
        run = github.run(args.run_id)
        if args.mode == 'resolve':
            if run['run_attempt'] != args.attempt or run['status'] != 'completed':
                return
            for pr in github.read(f'commits/{run["head_sha"]}/pulls?per_page=100'):
                if (pr['state'] == 'open' and pr['head']['sha'] == run['head_sha']
                        and pr['base']['repo']['full_name'] == github.repo
                        and pr['base']['ref'] == 'main'
                        and github.current_pr_run(pr['number'], run)):
                    print(pr['number'])
                    return
            return
        if args.mode == 'publish' and (run['run_attempt'] != args.attempt or run['status'] != 'completed'
                                       or not github.current_pr_run(args.pr, run)):
            return
        if args.mode == 'watch' and run['head_sha'] != args.head:
            raise Unavailable('run is for a different PR head')
        state, body = summarize(github, run)
        if args.mode == 'watch':
            print(f'gp-api event-loop advisory: {state} (HEAD {args.head}, run {args.run_id}, attempt {run["run_attempt"]}).')
            print(body.removeprefix(MARKER).strip())
            return
        comments = github.read(
            f'issues/{args.pr}/comments?per_page=100', '--paginate', '--slurp',
        )
        existing = next((comment for page in comments for comment in page
                         if comment['user']['login'] == 'github-actions[bot]'
                         and comment['body'].startswith(MARKER)), None)
        if not existing and state in ('clean', 'not applicable'):
            return
        if github.run(args.run_id)['run_attempt'] != args.attempt or not github.current_pr_run(args.pr, run):
            return
        if existing:
            if existing['body'] != body:
                github.api(f'issues/comments/{existing["id"]}', '-X', 'PATCH', '-f', f'body={body}')
        else:
            github.api(f'issues/{args.pr}/comments', '-X', 'POST', '-f', f'body={body}')
    except (Unavailable, KeyError, ValueError, TypeError, RecursionError):
        if args.mode == 'watch':
            print(f'gp-api event-loop advisory: unavailable ({run_label}); inspect CI artifacts.')
            return
        parser.exit(1, 'gp-api event-loop advisory publisher could not read or publish the result.\n')


if __name__ == '__main__':
    main()
