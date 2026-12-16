# Build with --platform linux/amd64 and a named target. Keep immutable base revisions.
FROM golang:1.27.5-alpine@sha256:cf40e1b34de12ac6ed54971f02603801f1ae6071e4cf469d34af8b5f7ac5be3b AS gosu
RUN apk add --no-cache git
WORKDIR /src
RUN git clone https://github.com/tianon/gosu.git . \
 && git checkout 29b939aa5bd4dc588af765b8248f6e39150d2565 \
 && CGO_ENABLED=0 go build -mod=mod -trimpath -ldflags='-s -w' -o /out/gosu .

FROM postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73 AS postgres
RUN apk upgrade --no-cache
COPY --from=gosu --chmod=0755 /out/gosu /usr/local/bin/gosu
RUN gosu postgres true && postgres --version
LABEL io.ferrix.database.patch="2026-12-16" io.ferrix.database.major="17"

FROM mariadb:11.4@sha256:221c31c85c2243416cd7067326bc803694243bcf1d1edd3e655bee3e3124a476 AS mariadb
RUN apt-get -o APT::Update::Error-Mode=any update \
 && apt-get upgrade -y --no-install-recommends \
 && for pkg in libc-bin libc6; do dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$pkg")" ge 2.39-0ubuntu8.13 || exit 1; done \
 && rm -rf /var/lib/apt/lists/*
COPY --from=gosu --chmod=0755 /out/gosu /usr/local/bin/gosu
RUN gosu mysql true && mariadbd --version
LABEL io.ferrix.database.patch="2026-12-16" io.ferrix.database.major="11.4"

FROM redis:8-alpine@sha256:87c61606a75b9881ae72965b6c1e3a6d676294877cad108035812c34b06b7434 AS redis
RUN apk upgrade --no-cache && redis-server --version
LABEL io.ferrix.database.patch="2026-12-16" io.ferrix.database.major="8"

FROM golang:1.27.5-alpine@sha256:cf40e1b34de12ac6ed54971f02603801f1ae6071e4cf469d34af8b5f7ac5be3b AS mongo-tools
RUN apk add --no-cache git bash
ENV GOMAXPROCS=2 CGO_ENABLED=0 GOFLAGS="-mod=mod -p=2"
WORKDIR /src
RUN git clone https://github.com/mongodb/mongo-tools.git . \
 && git checkout 99fd6bc7140e31e0287a9b4ef7e03194d834c7f0
RUN go mod edit -require=golang.org/x/net@v0.62.0 \
 && go mod download \
 && go run release/release.go get-version >/dev/null
RUN ./make build -pkgs=bsondump,mongodump,mongoexport,mongofiles,mongoimport,mongorestore,mongostat,mongotop

FROM mongo:8@sha256:a387ca714af4a646dc05ae2006998315875726f93be45fe83be5f7076b636afa AS mongodb
RUN apt-get -o APT::Update::Error-Mode=any update \
 && apt-get upgrade -y --no-install-recommends \
 && for pkg in libc-bin libc6; do dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$pkg")" ge 2.39-0ubuntu8.13 || exit 1; done \
 && rm -rf /var/lib/apt/lists/*
COPY --from=gosu --chmod=0755 /out/gosu /usr/local/bin/gosu
COPY --from=mongo-tools --chmod=0755 /src/bin/ /usr/bin/
ADD --checksum=sha256:7f005cf0b8ee639b4557e0e321dc067c1f2aa0a442d096e03f2ab53353738794 https://registry.npmjs.org/js-yaml/-/js-yaml-3.15.2.tgz /tmp/js-yaml.tgz
RUN rm -rf /opt/js-yaml && mkdir -p /opt/js-yaml \
 && tar -xzf /tmp/js-yaml.tgz --strip-components=1 -C /opt/js-yaml \
 && rm /tmp/js-yaml.tgz \
 && ln -sf /opt/js-yaml/dist/js-yaml.js /js-yaml.js \
 && gosu mongodb true && mongod --version && mongodump --version \
 && grep -q '"version": "3.15.2"' /opt/js-yaml/package.json
LABEL io.ferrix.database.patch="2026-12-16" io.ferrix.database.major="8"
