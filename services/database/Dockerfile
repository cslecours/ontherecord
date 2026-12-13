# PostgreSQL 18 (Alpine / musl) with pgvector compiled from source.
# Keeps exact libc/collation parity with postgres:18-alpine volumes while adding pgvector.
FROM postgres:18-alpine AS builder

ARG PGVECTOR_VERSION=v1.0.0

RUN apk add --no-cache git build-base \
    && git clone --depth 1 --branch "${PGVECTOR_VERSION}" https://github.com/pgvector/pgvector.git /tmp/pgvector \
    && cd /tmp/pgvector \
    && make OPTFLAGS="" with_llvm=no \
    && make install with_llvm=no \
    && rm -rf /tmp/pgvector

FROM postgres:18-alpine

# Remove upstream's stale Go-compiled gosu binary (emitting a clean OCI whiteout so
# Trivy drops it) and switch docker-entrypoint.sh to Alpine's native C su-exec.
RUN apk add --no-cache su-exec \
    && rm -f /usr/local/bin/gosu \
    && sed -i 's/\bgosu\b/su-exec/g' /usr/local/bin/docker-entrypoint.sh

COPY --from=builder /usr/local/lib/postgresql/vector.so /usr/local/lib/postgresql/
COPY --from=builder /usr/local/share/postgresql/extension/vector* /usr/local/share/postgresql/extension/
