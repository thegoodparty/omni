#!/usr/bin/env bash
# Creates the Unity Catalog connection `gp_api_cdc_<env>` that the gp-api CDC
# pipeline reads Aurora through. gp-terraform-dataplatform's gp_api_cdc.tf
# grants on it but does not create it, because a connection resource would put
# the Postgres password in state.
# The password is resolved inside Databricks from the secret the human stored in
# the scope `gp-api-lakeflow-<env>`, so it never reaches this machine.
#
#   create-gp-api-cdc-connection.sh <dev|prod> [--host HOST] [--update-host] [--dry-run]
#
# HOST defaults to the DNS name of the replication NLB gp-api-db-<env>-replication
# (the stack output databricksReplicationHost), read with the AWS CLI under
# AWS_PROFILE (default gp-readonly). Re-running is safe: with the same host it
# does nothing, and with a different host it refuses unless --update-host is
# given, which changes only the host value (for example to move to the cluster
# endpoint when the pipeline goes classic). ALTER CONNECTION ... OPTIONS replaces
# the whole option list, so --update-host sends every option again (the password
# as the same secret reference, so it never reaches this machine). --dry-run
# prints what it would run.
#
# TLS is verified (trustServerCertificate=false) against the Amazon RDS CA
# bundle for us-west-2, supplied as the connection's user-provided server
# certificate. Aurora's certificate is not in the JVM truststore, so without it
# the pipeline fails with "PKIX path building failed". Set RDS_CA_BUNDLE_URL to
# use the global bundle instead.
set -euo pipefail

env_name=""
host=""
update_host=false
dry_run=false
while [ $# -gt 0 ]; do
  case "$1" in
    dev | prod) env_name="$1" ;;
    --host)
      host="${2:?--host needs a value}"
      shift
      ;;
    --update-host) update_host=true ;;
    --dry-run) dry_run=true ;;
    *)
      echo "usage: $0 <dev|prod> [--host HOST] [--update-host] [--dry-run]" >&2
      exit 2
      ;;
  esac
  shift
done
if [ -z "$env_name" ]; then
  echo "usage: $0 <dev|prod> [--host HOST] [--update-host] [--dry-run]" >&2
  exit 2
fi

name="gp_api_cdc_${env_name}"
warehouse_id="${DATABRICKS_WAREHOUSE_ID:-18583d8b081c6486}"
ca_url="${RDS_CA_BUNDLE_URL:-https://truststore.pki.rds.amazonaws.com/us-west-2/us-west-2-bundle.pem}"

if [ -z "$host" ]; then
  host="$(AWS_PROFILE="${AWS_PROFILE:-gp-readonly}" AWS_DEFAULT_REGION=us-west-2 \
    aws elbv2 describe-load-balancers --names "gp-api-db-${env_name}-replication" \
    --query 'LoadBalancers[0].DNSName' --output text)"
fi
case "$host" in
  "" | None | *[!A-Za-z0-9.-]*)
    echo "refusing: '$host' is not a host name" >&2
    exit 1
    ;;
esac

# Runs one statement on the warehouse and fails unless it succeeds.
run_sql() {
  local result
  result="$(jq -n --arg warehouse_id "$warehouse_id" --arg statement "$1" \
    '{warehouse_id: $warehouse_id, statement: $statement, wait_timeout: "50s"}' |
    databricks api post /api/2.0/sql/statements --json @/dev/stdin)"
  if [ "$(jq -r '.status.state' <<<"$result")" != "SUCCEEDED" ]; then
    jq -r '"statement failed: " + (.status.state // "?") + " " + (.status.error.message // "")' <<<"$result" >&2
    exit 1
  fi
}

if [ "$dry_run" = true ]; then
  ca="<contents of $ca_url>"
else
  ca="$(curl -fsS "$ca_url")"
fi

options="host '$host',
  port '5432',
  database 'gpdb',
  user 'databricks_lakeflow',
  password secret('gp-api-lakeflow-$env_name', 'postgres-password'),
  trustServerCertificate 'false',
  userProvidedServerCertificate '$ca'"

existing_host=""
if [ "$dry_run" = false ] && existing="$(databricks connections get "$name" -o json 2>/dev/null)"; then
  existing_host="$(jq -r '.options.host // ""' <<<"$existing")"
  if [ "$existing_host" = "$host" ]; then
    echo "$name already exists with host $host, nothing to do"
    exit 0
  fi
  if [ "$update_host" = false ]; then
    echo "refusing: $name exists with host $existing_host, not $host. Pass --update-host to change the host." >&2
    exit 1
  fi
  run_sql "ALTER CONNECTION $name OPTIONS (
  $options
)"
  echo "$name host changed from $existing_host to $host"
  exit 0
fi

if [ "$update_host" = true ] && [ "$dry_run" = false ]; then
  echo "refusing: --update-host given but $name does not exist" >&2
  exit 1
fi

statement="CREATE CONNECTION $name TYPE postgresql
OPTIONS (
  $options
)
COMMENT 'gp-api Postgres ($env_name) for the Lakeflow Connect CDC pipeline (gp-terraform-dataplatform gp_api_cdc.tf)'"

if [ "$dry_run" = true ]; then
  echo "$statement"
  echo "then: transfer ownership of $name to github-action"
  exit 0
fi

run_sql "$statement"

# github-action creates the pipeline in CI and so must own the connection.
owner_id="$(databricks service-principals list --filter 'displayName eq "github-action"' -o json |
  jq -r '.[0].applicationId // empty')"
if [ -z "$owner_id" ]; then
  echo "created $name, but could not find the github-action service principal to hand it to" >&2
  exit 1
fi
databricks connections update "$name" --json "{\"owner\": \"$owner_id\"}" >/dev/null
echo "created $name (host $host), owned by github-action"
