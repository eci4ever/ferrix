# syntax=docker/dockerfile:1
FROM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS web
WORKDIR /build/apps/web
COPY apps/web/package*.json ./
COPY apps/web/vendor/ ./vendor/
RUN npm ci
COPY apps/web/ ./
RUN npm run build

FROM rust:1.100-bookworm@sha256:49b7b30d7c9511319995d1d5f6ad7a1859588064d6d8cb67dac487c548d71d86 AS chef
RUN cargo install cargo-chef --version 0.1.78 --locked
WORKDIR /build

FROM chef AS planner
COPY Cargo.toml Cargo.lock ./
COPY apps/api/ apps/api/
RUN cargo chef prepare --recipe-path recipe.json

FROM chef AS api
COPY --from=planner /build/recipe.json recipe.json
# Keep compiled dependencies in an ordinary layer: the release GHA cache exports
# layers, whereas mutable cache mounts are not included in that cache exporter.
RUN cargo chef cook --locked --release --recipe-path recipe.json -p ferrix-api
COPY Cargo.toml Cargo.lock ./
COPY apps/api/ apps/api/
COPY docs/api-keys.md docs/api-keys.md
RUN cargo build --locked --release -p ferrix-api

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS runtime
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
COPY LICENSE /usr/share/licenses/ferrix/LICENSE
RUN apt-get update && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 ferrix && useradd --uid 10001 --gid ferrix --no-create-home ferrix
COPY --from=api /build/target/release/ferrix-api /usr/local/bin/ferrix-api
COPY --from=web /build/apps/web/dist /opt/ferrix/web
ENV FERRIX_BIND=0.0.0.0:8080 FERRIX_STATIC_DIR=/opt/ferrix/web RUST_LOG=ferrix_api=info,tower_http=info
USER 10001:10001
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=30s --retries=5 CMD curl -fsS http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["/usr/local/bin/ferrix-api"]
