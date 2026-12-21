#!/usr/bin/env python3
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile


REPO = 'thegoodparty/omni'
HEAD = 'a' * 40
TESTED = 'b' * 40
WORKFLOW = '.github/workflows/gp-api.yml'
BASE = f'https://github.com/{REPO}/actions/runs'
ADVISORY = Path(__file__).resolve().with_name('pr-gp-api-advisory.py')
WATCHER = ADVISORY.with_name('pr-ready-wait.sh')
LABELS = [['statewide Civic read', 'statewide Civic results'],
          ['Peerly loopback'], ['Peerly scheduled sweep']]


def check(run):
    return dict(__typename='CheckRun', name='Validate (gp-api)',
                detailsUrl=f'{BASE}/{run}/job/5', status='COMPLETED', conclusion='SUCCESS')


def archive(attempt, shard, scenario):
    flagged = scenario in ('rerun', 'malformed-probes') and attempt == 1 and shard == 2
    gap = 400.0 if flagged else 11.4
    sample = dict(file='src/test/heartbeat.test.ts', testId='-123_1_2',
                  elapsedMs=411, title='PRIVATE_TEST_TITLE',
                  worstGap=dict(durationMs=gap, startMs=20, routes=[
                      {'name': 'GET /v1/example/:id'}, {'name': 'GET /?token=PRIVATE_TOKEN'},
                  ], jobs=[{'name': 'syntheticSweep'}]))
    heartbeat = dict(schemaVersion=1, thresholdMs=250, run=dict(
        shard=f'{shard}/4', runId='101', runAttempt=str(attempt), sha=TESTED, testOutcome='success',
    ), measurementStatus='available', summary=dict(flagged=int(gap > 250), measured=1), tests=[sample])
    replay = [dict(labels=labels, correctness='passed', timeoutPhase=None, interrupted=False,
                   malformedProgressLines=0, durationMs=420,
                   metadata=dict(mode='default', commitSha=TESTED, workflowRunId='101',
                                 workflowRunAttempt=str(attempt), gapBudgetMs=250),
                   measurements=[dict(label=label, maxGapMs=gap, elapsedMs=400) for label in labels],
                   probes=[dict(label=label, status='measured', target='PRIVATE_PROBE') for label in labels])
              for labels in LABELS]
    if scenario == 'missing':
        replay[1].update(measurements=[], correctness='unknown', timeoutPhase='setup', probes=[])
    if scenario == 'mismatched-replay':
        replay[1]['metadata']['commitSha'] = 'd' * 40
    if scenario == 'replay-flag':
        replay[1]['measurements'][0].update(maxGapMs=353.7, elapsedMs=1131.5)
        replay[1]['durationMs'] = 3527
    if scenario == 'malformed-probes':
        replay[1]['probes'] = [None]
        replay[2]['probes'] = [{'label': [], 'status': 'measured'}]
    with io.BytesIO() as data:
        with zipfile.ZipFile(data, 'w') as bundle:
            bundle.writestr('gp-api-route-heartbeat.json', json.dumps(heartbeat))
            if shard == 1:
                bundle.writestr('gp-api-event-loop-replay.json', json.dumps(replay))
            bundle.writestr('gp-api-route-heartbeat.jsonl', 'PRIVATE_RAW_LOG')
        sys.stdout.buffer.write(data.getvalue())


def gh_fixture():
    args = sys.argv[1:]
    scenario = os.environ['SCENARIO']
    state = Path(os.environ['COMMENTS'])
    comments = json.loads(state.read_text())
    attempts = 2 if scenario == 'rerun' else 1
    if args[:2] == ['pr', 'view']:
        checks = [check(101), check(102)] if scenario == 'replaced' else [check(101)]
        payload = dict(headRefOid='c' * 40 if scenario == 'stale' else HEAD, state='OPEN',
                       baseRefName='main', mergeable='MERGEABLE', mergeStateStatus='CLEAN',
                       statusCheckRollup=checks)
        print(json.dumps(payload))
        return
    key = args[1].removeprefix(f'repos/{REPO}/').split('?')[0]
    if key == 'actions/runs/101':
        payload = dict(id=101, event='pull_request', path=WORKFLOW, head_sha=HEAD,
                       run_attempt=attempts, status='completed')
    elif key.endswith('/pulls'):
        payload = [dict(number=42, state='open', head=dict(sha=HEAD),
                        base=dict(ref='main', repo=dict(full_name=REPO)))]
    elif key.endswith('/statuses'):
        payload = [dict(context='pr-reviewer', state='success', description='Approved',
                        created_at='2026-01-01T00:00:02Z')]
    elif key.endswith('/jobs'):
        attempt = int(key.split('/')[-2])
        shards = [2] if attempt == 2 else range(1, 5)
        validate = 'failure' if scenario == 'failed-detection' else 'success'
        tests = ([dict(name='Test (shard ${{ matrix.shard }})', conclusion='skipped')]
                 if scenario in ('skip', 'failed-detection') else
                 [dict(name=f'Test (shard {shard})', conclusion='success') for shard in shards])
        payload = dict(jobs=tests + [dict(name='Detect changes', conclusion=validate),
                                    dict(name='Validate (gp-api)', conclusion=validate)])
    elif key == 'actions/runs/101/artifacts':
        indexes = [] if scenario in ('skip', 'failed-detection') else [11, 12, 13, 14]
        if scenario == 'missing':
            indexes.remove(13)
        if attempts == 2:
            indexes.append(22)
        payload = dict(total_count=len(indexes), artifacts=[
            dict(id=index, name=f'gp-api-event-loop-shard-{index % 10}-attempt-{index // 10}',
                 expired=False, size_in_bytes=2048) for index in indexes
        ])
    elif key.endswith('/zip'):
        index = int(key.split('/')[-2])
        archive(index // 10, index % 10, scenario)
        return
    elif key == 'issues/42/comments' and '-X' not in args:
        payload = [comments]
    elif key == 'issues/42/comments' and 'POST' in args:
        comments.append(dict(id=42, user=dict(login='github-actions[bot]'), body=args[-1][5:]))
        state.write_text(json.dumps(comments))
        payload = comments[-1]
    elif key == 'issues/comments/42' and 'PATCH' in args:
        comments[-1]['body'] = args[-1][5:]
        state.write_text(json.dumps(comments))
        payload = comments[-1]
    else:
        sys.exit(f'unexpected fixture call: {args}')
    print(json.dumps(payload))


class AdvisoryTest(unittest.TestCase):
    def setUp(self):
        fixture = self.enterContext(tempfile.TemporaryDirectory())
        self.comments = Path(fixture) / 'comments.json'
        self.comments.write_text('[]')
        (Path(fixture) / 'gh').symlink_to(Path(__file__).resolve())
        self.env = dict(os.environ, PATH=f'{fixture}:{os.environ["PATH"]}', COMMENTS=str(self.comments))

    def run_fixture(self, scenario, *args):
        return subprocess.run(args, env=dict(self.env, SCENARIO=scenario), text=True,
                              capture_output=True, check=True, timeout=20).stdout

    def advisory(self, scenario, mode, attempt=1):
        return self.run_fixture(scenario, sys.executable, ADVISORY, mode, REPO, '101',
                                '--attempt', str(attempt), '--pr', '42')

    def watch(self, scenario):
        output = self.run_fixture(scenario, 'bash', WATCHER, '42', '--sha', HEAD)
        self.assertIn('is ready', output)
        return output

    def test_original_flag_survives_clean_shard_rerun_and_matches_comment(self):
        self.assertEqual(self.advisory('rerun', 'resolve', 2).strip(), '42')
        output = self.watch('rerun')
        self.assertEqual(json.loads(self.comments.read_text()), [])
        self.advisory('rerun', 'publish', 2)
        comments = json.loads(self.comments.read_text())
        self.assertEqual(len(comments), 1)
        body = comments[0]['body']
        intro = ('### Possible gp-api event-loop stall in CI\n\n'
                 '**CI measured 1 event-loop delay over 250 ms, reaching 400.0 ms.**\n\n'
                 '**Before handing off this PR:** Compare the tested commit with its base. '
                 'Record **Found**, **Checked**, and **Unresolved**. '
                 f'[Triage guide](https://github.com/{REPO}/blob/main/docs/testing.md#triage-a-gp-api-advisory)\n\n'
                 'This advisory does not block merging.\n\n'
                 f'HEAD `{HEAD}`')
        self.assertIn(intro, output)
        self.assertIn(intro, body)
        for text in ('**Event-loop gap: 400.0 ms** — attempt 1, shard 2',
                     '**Test:** `src/test/heartbeat.test.ts` · **Test ID:** `-123_1_2`',
                     '**Gap began:** 20.0 ms after test timing started · **Measured test time:** 411.0 ms',
                     '**Shard test step:** passed',
                     '**Overlapped the gap:** HTTP routes: `GET /v1/example/:id` · jobs: `syntheticSweep`',
                     'attempts reviewed: 1, 2', HEAD, TESTED,
                     'longest event-loop gap: 11.4 ms · measured workload time: 400.0 ms'):
            self.assertIn(text, output)
            self.assertIn(text, body)
        self.assertNotIn('PRIVATE_', body + output)
        self.advisory('rerun', 'publish', 1)
        self.advisory('rerun', 'publish', 2)
        self.assertEqual(json.loads(self.comments.read_text()), comments)

    def test_async_wait_is_clean_and_refreshes_existing_comment(self):
        self.advisory('clean', 'publish')
        self.assertEqual(json.loads(self.comments.read_text()), [])
        self.advisory('missing', 'publish')
        self.advisory('clean', 'publish')
        comments = json.loads(self.comments.read_text())
        self.assertEqual(len(comments), 1)
        self.assertIn('No gp-api event-loop stalls flagged in CI', comments[0]['body'])
        self.assertIn('CI measured no event-loop delays over 250 ms.', comments[0]['body'])
        self.assertNotIn('Before handing off this PR', comments[0]['body'])
        self.assertIn('advisory: clean', self.watch('clean'))

    def test_missing_artifact_and_setup_timeout_stay_advisory(self):
        self.advisory('missing', 'publish')
        outputs = [self.watch('missing'), json.loads(self.comments.read_text())[0]['body']]
        for output in outputs:
            self.assertIn('gp-api event-loop results are incomplete', output)
            self.assertIn('Check the linked CI run for missing measurements or failed steps.', output)
            self.assertIn('shard 3: heartbeat report unavailable', output)
            self.assertIn('Peerly loopback: missing measurements', output)
            self.assertIn('correctness unknown', output)
            self.assertIn('timed out during setup', output)

    def test_replay_flag_distinguishes_gap_workload_and_total_time(self):
        self.advisory('replay-flag', 'publish')
        outputs = [self.watch('replay-flag'), json.loads(self.comments.read_text())[0]['body']]
        for output in outputs:
            self.assertIn('**Event-loop gap: 353.7 ms** — attempt 1, Peerly loopback replay', output)
            self.assertIn('**Measured workload time:** 1,131.5 ms · **Correctness:** passed', output)
            self.assertIn('**Total replay time (including setup and teardown):** 3,527.0 ms', output)

    def test_intentional_skip_differs_from_failed_detection(self):
        self.advisory('missing', 'publish')
        self.advisory('skip', 'publish')
        self.assertIn('intentionally skipped', json.loads(self.comments.read_text())[0]['body'])
        self.assertIn('advisory: not applicable', self.watch('skip'))
        self.assertIn('advisory: unavailable', self.watch('failed-detection'))

    def test_replay_from_another_commit_is_unavailable(self):
        output = self.watch('mismatched-replay')
        self.assertIn('Peerly loopback: replay identity does not match the run.', output)
        self.assertNotIn('d' * 40, output)

    def test_malformed_probes_preserve_other_shard_flags(self):
        self.advisory('malformed-probes', 'publish')
        outputs = [self.watch('malformed-probes'), json.loads(self.comments.read_text())[0]['body']]
        for output in outputs:
            self.assertIn('400.0 ms', output)
            self.assertIn('Peerly loopback: HTTP probe measurements unavailable.', output)
            self.assertIn('Peerly scheduled sweep: HTTP probe measurements unavailable.', output)
            self.assertIn('**statewide Civic read:** longest event-loop gap: 11.4 ms', output)

    def test_stale_head_or_superseded_same_head_run_cannot_publish(self):
        self.advisory('missing', 'publish')
        original = self.comments.read_text()
        for scenario in ('stale', 'replaced'):
            self.assertEqual(self.advisory(scenario, 'resolve'), '')
            self.advisory(scenario, 'publish')
            self.assertEqual(self.comments.read_text(), original)


if __name__ == '__main__':
    if Path(sys.argv[0]).name == 'gh':
        gh_fixture()
    else:
        unittest.main()
