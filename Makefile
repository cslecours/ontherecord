BINARY := ontherecord
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT  ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo none)
DATE    ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
LDFLAGS := -s -w -X main.version=$(VERSION) -X main.commit=$(COMMIT) -X main.date=$(DATE)
PY_BIN  ?= $(shell if [ -x services/transcriber/.venv-mlx/bin/python ]; then echo services/transcriber/.venv-mlx/bin/python; else echo python3; fi)

.PHONY: dev-mock lint test-web test-e2e test-go test-py test build-web build build-linux-amd64 desktop-test desktop-build desktop-run desktop-app-macos clean

dev-mock:
	cd web && npm run dev:mock

lint:
	cd web && npm run tokens:check && npm run lint && npm run typecheck
	go vet ./...

test-web:
	cd web && npm run tokens:check && npm run lint && npm run typecheck && npm test

test-e2e:
	cd web && npm run test:e2e

test-go:
	go vet ./...
	go test -race -v ./...

test-py:
	$(PY_BIN) -m py_compile services/transcriber/vad.py services/transcriber/filters.py services/transcriber/worker.py services/transcriber/bench.py services/diarizer/diarize.py services/diarizer/worker.py
	$(PY_BIN) -m unittest discover -s services/transcriber -p 'test_*.py' -v
	$(PY_BIN) -m unittest discover -s services/diarizer -p 'test_*.py' -v

test: test-web test-go test-py

build-web:
	cd web && npm ci && npm run build

build: build-web
	CGO_ENABLED=0 go build -trimpath -ldflags "$(LDFLAGS)" -o dist/$(BINARY) ./cmd/ontherecord

build-linux-amd64: build-web
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags "$(LDFLAGS)" -o dist/$(BINARY)-linux-amd64 ./cmd/ontherecord

desktop-test:
	cd desktop && go vet ./... && go test -race -v ./...

desktop-build: build
	cd desktop && go build -tags production -trimpath -ldflags "$(LDFLAGS)" -o ../dist/$(BINARY)-desktop .

desktop-run: desktop-build
	./dist/$(BINARY)-desktop

desktop-app-macos:
	./desktop/scripts/bundle-macos.sh

clean:
	rm -rf dist samples internal/web/dist/*
	touch internal/web/dist/.gitkeep
