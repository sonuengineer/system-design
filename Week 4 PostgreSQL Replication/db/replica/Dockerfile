FROM postgres:16-alpine

# Install dependencies for pg_basebackup
RUN apk add --no-cache bash

# Copy setup script and config
COPY setup.sh /docker-entrypoint-initdb.d/setup.sh
COPY postgresql.conf /etc/postgresql/postgresql.conf

# Override the default entrypoint to use our setup script
# The postgres image runs scripts in /docker-entrypoint-initdb.d/ before starting
# But for replication, we need to replace the entire startup
CMD ["bash", "/docker-entrypoint-initdb.d/setup.sh"]
