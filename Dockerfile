# Multi-stage hardened image: static Go binary + Alpine ffmpeg/ffprobe (non-root)
FROM golang:1.26-alpine AS builder

WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY . .

ARG VERSION=dev
ARG COMMIT=none
ARG DATE=unknown

RUN CGO_ENABLED=0 go build \
    -trimpath \
    -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.date=${DATE}" \
    -o /out/ontherecord \
    ./cmd/ontherecord

FROM alpine:3.21

RUN apk upgrade --no-cache \
    && apk add --no-cache ffmpeg tzdata ca-certificates \
    && addgroup -g 568 -S ontherecord \
    && adduser -u 568 -S -G ontherecord -H ontherecord \
    && mkdir -p /audio /data /etc/ontherecord \
    && chown -R 568:568 /audio /data /etc/ontherecord

COPY --from=builder /out/ontherecord /usr/local/bin/ontherecord

USER 568:568
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["/usr/local/bin/ontherecord", "healthcheck", "--url", "http://127.0.0.1:8080/healthz"]

ENTRYPOINT ["/usr/local/bin/ontherecord"]
CMD ["serve", "--config", "/etc/ontherecord/config.yaml"]
