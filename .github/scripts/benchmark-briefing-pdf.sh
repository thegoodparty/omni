#!/usr/bin/env bash
set -euo pipefail

: "${RUNNER_TEMP:?}" "${RESULTS:?}" "${BENCHMARK_BASE:?}"
[[ "$(uname -sm)" == 'Linux x86_64' && "$(nproc)" -ge 4 ]]
root=/sys/fs/cgroup
grep -qw cpu "$root/cgroup.subtree_control"
grep -qw memory "$root/cgroup.subtree_control"
scratch=$(mktemp -d "$RUNNER_TEMP/pdf-cpu.XXXXXX")
db="gp-api-pdf-db-${scratch##*.}"
group=""
cleanup_group() {
  if [[ -n "$group" && -d "$group" ]]; then
    sudo tee "$group/cgroup.kill" <<<1 >/dev/null
    for _ in {1..40}; do
      if grep -qx 'populated 0' "$group/cgroup.events"; then break; fi
      sleep 0.05
    done
    sudo rmdir "$group"
  fi
}
cleanup() {
  cleanup_group
  docker rm -fv "$db" >/dev/null 2>&1 || true
}
trap cleanup EXIT
mkdir -p "$RESULTS"

cat > "$scratch/enter" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
# Move only this child; the replay supervisor and its HTTP probe stay outside.
sudo tee "$GP_API_BENCHMARK_CGROUP/cgroup.procs" <<<"$$" >/dev/null
exec "$@"
SH
chmod +x "$scratch/enter"

image=public.ecr.aws/docker/library/postgres:16-alpine
for attempt in 1 2 3; do
  if docker pull "$image"; then break; fi
  [[ "$attempt" -lt 3 ]] || exit 1
  sleep $((attempt * 5))
done
docker run -d --name "$db" -p 127.0.0.1::5432 \
  -e POSTGRES_USER=test_user -e POSTGRES_PASSWORD=test_password "$image" \
  postgres -c fsync=off -c synchronous_commit=off -c full_page_writes=off \
  -c max_connections=300 >/dev/null
for attempt in {1..30}; do
  if docker exec "$db" pg_isready -q -h 127.0.0.1 -U test_user -d postgres; then break; fi
  [[ "$attempt" -lt 30 ]] || exit 1
  sleep 1
done
port=$(docker port "$db" 5432/tcp | cut -d: -f2)
export OMNI_TEST_POSTGRES_URL="postgresql://test_user:test_password@127.0.0.1:$port/postgres"
unset GITHUB_STEP_SUMMARY
replay=packages/gp-api/scripts/event-loop-replay.mjs

jq -n --arg commit "$(git rev-parse HEAD)" --arg base "$BENCHMARK_BASE" \
  --arg node "$(node --version)" --arg kernel "$(uname -r)" --argjson runnerCpus "$(nproc)" \
  --arg cpuModel "$(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2 | xargs)" \
  '{commit:$commit,base:$base,node:$node,kernel:$kernel,runnerCpus:$runnerCpus,cpuModel:$cpuModel,
    quotaPeriodUs:100000,memoryBytes:4294967296,swapBytes:0,
    background:{cpuPerPulseMs:35,periodMs:50,workers:1}}' > "$RESULTS/environment.json"

EVENT_LOOP_REPLAY_REPORT="$RESULTS/controls.json" node "$replay" --controls > "$scratch/controls.log" 2>&1 || {
  echo 'The replay positive/negative controls did not calibrate.'
  exit 1
}
EVENT_LOOP_REPLAY_REPORT="$RESULTS/warmup.json" node "$replay" --pdf > "$scratch/warmup.log" 2>&1 || true
jq -e '.[0].correctness == "passed" and .[0].outcome == "passed"' "$RESULTS/warmup.json" >/dev/null

run_arm() {
  local mode=$1 pair=$2 ncpu=$3 report="$RESULTS/$1-$2-$3.json"
  local runner_path db_path workload_exit=0 background_pid=''
  group="$root/pdf-cpu-${scratch##*.}-$mode-$pair-$ncpu"
  sudo mkdir "$group"
  sudo tee "$group/cpu.max" <<<"$((ncpu * 100000)) 100000" >/dev/null
  sudo tee "$group/memory.max" <<<4294967296 >/dev/null
  sudo tee "$group/memory.swap.max" <<<0 >/dev/null
  [[ "$(< "$group/cpu.max")" == "$((ncpu * 100000)) 100000" ]]
  [[ "$(< "$group/memory.max")" == 4294967296 && "$(< "$group/memory.swap.max")" == 0 ]]
  runner_path=$(cat /proc/self/cgroup)
  db_path=$(sudo cat "/proc/$(docker inspect --format '{{.State.Pid}}' "$db")/cgroup")
  [[ "$runner_path" != *"/${group##*/}" && "$db_path" != *"/${group##*/}" ]]
  export GP_API_BENCHMARK_CGROUP="$group" GP_API_BENCHMARK_LAUNCHER="$scratch/enter"

  if [[ "$mode" == shared ]]; then
    "$scratch/enter" python3 - "$scratch/background-ready" <<'PY' &
import pathlib
import sys
import time

pathlib.Path(sys.argv[1]).touch()
while True:
    period_start = time.monotonic_ns()
    stop_cpu = time.process_time_ns() + 35_000_000
    while time.process_time_ns() < stop_cpu:
        pass
    time.sleep(max(0, 50_000_000 - (time.monotonic_ns() - period_start)) / 1e9)
PY
    background_pid=$!
    for attempt in {1..40}; do
      if [[ -f "$scratch/background-ready" ]]; then break; fi
      [[ "$attempt" -lt 40 ]] || exit 1
      sleep 0.05
    done
    rm "$scratch/background-ready"
  fi

  EVENT_LOOP_REPLAY_REPORT="$report" node "$replay" --pdf > "$scratch/$mode-$pair-$ncpu.log" 2>&1 || workload_exit=$?
  if [[ -n "$background_pid" ]]; then
    kill "$background_pid" || true
    wait "$background_pid" || true
  fi
  if [[ ! -s "$report" ]]; then
    printf '[{"outcome":"missing report","supervisorExit":%d}]\n' "$workload_exit" > "$report"
  fi
  cleanup_group
  group=''
  printf '%s pair %02d, %d vCPU: ' "$mode" "$pair" "$ncpu"
  jq -r '.[0] | [.outcome, (.measurements[]? | select(.label|endswith("render")) | "\(.label): \(.maxGapMs) ms")] | join("; ")' "$report"
  jq -e '.[0] | .correctness == "passed" and .outcome == "passed" and
    (.measurements | length == 3 and all(.[];
      [.worstGapThreadCpuMs, .worstGapGcOverlapMs, .cgroupCpuMs, .cpuThrottledPeriods, .cpuThrottledMs] |
      all(.[]; type == "number" and . >= 0)))' "$report" >/dev/null
}

run_pairs() {
  local mode=$1 pair first second
  for pair in {1..10}; do
    first=$((1 + (pair + 1) % 2))
    second=$((3 - first))
    run_arm "$mode" "$pair" "$first"
    run_arm "$mode" "$pair" "$second"
  done
}

run_pairs isolated
if jq -es '[.[][] | select(.correctness == "passed") | .measurements[] | select(.label == "briefing PDF first render" and .maxGapMs > 250)] | length < 3' "$RESULTS"/isolated-*-1.json; then
  run_pairs shared
fi
