#!/bin/bash
# ── Replica Setup Script ─────────────────────────────────
# This waits for the primary, then clones it via pg_basebackup
# and starts PostgreSQL in hot standby mode.

set -e

PRIMARY_HOST="primary"
PRIMARY_PORT="5432"
REPLICA_DATA_DIR="/var/lib/postgresql/data"

# Wait for primary to be ready
echo "⏳ Waiting for primary to be ready..."
until pg_isready -h  -p  -U postgres; do
  sleep 2
done
echo "✅ Primary is ready. Cloning data..."

# Clean data dir (PostgreSQL creates it on first run, but we need it empty for basebackup)
rm -rf ""/*

# Clone primary using pg_basebackup (this creates the replica)
pg_basebackup -h  -p  -U replicator   -D "" -Fp -Xs -R -P -v   --slot=replica_slot

# Create standby signal file
touch "/standby.signal"

# Copy our custom config
cp /etc/postgresql/postgresql.conf "/postgresql.conf"

echo "✅ Replica setup complete. Starting PostgreSQL..."

# Start PostgreSQL
exec postgres -c config_file="/postgresql.conf"
