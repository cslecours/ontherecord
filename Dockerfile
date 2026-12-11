# Stage 1: Build TypeScript Web Components SPA (Node never ships in final image)
FROM node:26-alpine AS web-builder

WORKDIR /web
COPY web/package.json web/package-lock.json* ./
RUN npm ci
COPY web/ ./
RUN npm run build

# Stage 2: Build static Go binary with embedded SPA assets
FROM golang:1.26-alpine AS go-builder

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

COPY . .
COPY --from=web-builder /internal/web/dist ./internal/web/dist

ARG VERSION=dev
ARG COMMIT=none
ARG DATE=unknown

RUN CGO_ENABLED=0 go build \
    -trimpath \
    -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" \
    -o /out/ontherecord \
    ./cmd/ontherecord

# Stage 3: Minimal non-root runtime (Alpine + ffmpeg + single Go binary)
FROM alpine:3.21

RUN apk upgrade --no-cache \
    && apk add --no-cache ffmpeg tzdata ca-certificates \
    && addgroup -g 568 -S ontherecord \
    && adduser -u 568 -S -G ontherecord -H ontherecord \
    && mkdir -p /audio /data /etc/ontherecord \
    && chown -R 568:568 /audio /data /etc/ontherecord

COPY --from=go-builder /out/ontherecord /usr/local/bin/ontherecord

USER 568:568
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["/usr/local/bin/ontherecord", "healthcheck", "--url", "http://127.0.0.1:8080/healthz"]

ENTRYPOINT ["/usr/local/bin/ontherecord"]
CMD ["serve", "--config", "/etc/ontherecord/config.yaml"]
