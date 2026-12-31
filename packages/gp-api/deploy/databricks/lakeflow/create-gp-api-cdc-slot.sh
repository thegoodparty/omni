#!/usr/bin/env bash
# Creates the logical replication slot the Lakeflow Connect CDC pipeline reads
# (slot and publication both named databricks_lakeflow). Run it once per
# environment, in the same sitting as the Terraform change that creates the
# pipeline: a slot keeps WAL from the moment it exists, whether or not anything
# reads it.
#
#   create-gp-api-cdc-slot.sh <dev|prod>
#
# Connects with `psql service=gpapi-<env>` (VPN required). Set CDC_PSQL_CONNINFO
# to use another connection string, for example against a local database.
# Refuses unless wal_level is logical, enhanced logical replication is off and
# the publication exists. If the slot already exists it reports it and exits 0.
#
# The reboot that makes wal_level logical is a change window, not a detail: it
# takes the writer down for about two minutes and every database-backed route
# fails while it starts up (ENG-11891, 2026-12-11). Schedule it, announce it,
# and finish the slot creation in the same sitting; see deploy/AGENTS.md,
# "Production database restarts are a change window".
set -euo pipefail

SLOT=databricks_lakeflow
PUBLICATION=databricks_lakeflow

env_name="${1:-}"
case "$env_name" in
  dev | prod) ;;
  *)
    echo "usage: $0 <dev|prod>" >&2
    exit 2
    ;;
esac

conninfo="${CDC_PSQL_CONNINFO:-service=gpapi-$env_name}"

q() {
  psql "$conninfo" -X -v ON_ERROR_STOP=1 -q -t -A -c "$1"
}

wal_level="$(q 'SHOW wal_level')"
if [ "$wal_level" != "logical" ]; then
  echo "refusing: wal_level is '$wal_level', not 'logical'. Apply the parameter group and reboot the writer first." >&2
  exit 1
fi

enhanced="$(q "SELECT coalesce(current_setting('aurora.enhanced_logical_replication', true), 'unset')")"
if [ "$enhanced" != "off" ]; then
  echo "refusing: aurora.enhanced_logical_replication is '$enhanced', not 'off'. See deploy/AGENTS.md, \"Aurora parameters for Databricks CDC\"." >&2
  exit 1
fi

publication_count="$(q "SELECT count(*) FROM pg_publication WHERE pubname = '$PUBLICATION'")"
if [ "$publication_count" != "1" ]; then
  echo "refusing: publication $PUBLICATION does not exist in this database. Deploy the add_databricks_lakeflow_replication migration first." >&2
  exit 1
fi

existing="$(q "SELECT slot_name || ' plugin=' || plugin || ' active=' || active || ' wal_status=' || coalesce(wal_status, 'null') FROM pg_replication_slots WHERE slot_name = '$SLOT'")"
if [ -n "$existing" ]; then
  echo "slot already exists, nothing to do: $existing"
  exit 0
fi

q "SELECT slot_name FROM pg_create_logical_replication_slot('$SLOT', 'pgoutput')" >/dev/null
echo "created slot: $(q "SELECT slot_name || ' plugin=' || plugin || ' confirmed_flush_lsn=' || coalesce(confirmed_flush_lsn::text, 'null') FROM pg_replication_slots WHERE slot_name = '$SLOT'")"
