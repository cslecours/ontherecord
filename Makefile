BINARY := ontherecord
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT  ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo none)
DATE    ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
LDFLAGS := -s -w -X main.version=$(VERSION) -X main.commit=$(COMMIT) -X main.date=$(DATE)

.PHONY: test build-web build build-linux-amd64 clean

build-web:
	cd web && npm ci && npm run build

test:
	cd web && npm run typecheck
	go test -race -v ./...

build: build-web
	CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o dist/$(BINARY) ./cmd/ontherecord

build-linux-amd64: build-web
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "$(LDFLAGS)" -o dist/$(BINARY)-linux-amd64 ./cmd/ontherecord

clean:
	rm -rf dist samples internal/web/dist/*
	touch internal/web/dist/.gitkeep
