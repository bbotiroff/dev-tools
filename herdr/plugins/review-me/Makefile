BIN := bin/review-me
PLUGIN_ID := bbotiroff.herdr-review-me
HERDR ?= herdr

# Offline and reproducible: no module downloads, no toolchain downloads.
# Dependencies must already be in the module cache (see README, "Building").
export GOFLAGS := -mod=readonly
export GOPROXY := off
export GOTOOLCHAIN := local
# Pure Go: no C code is compiled or linked.
export CGO_ENABLED := 0

.PHONY: build test check link unlink clean

build:
	go build -trimpath -o $(BIN) .

test:
	go test ./...

check:
	go vet ./...
	@test -z "$$(gofmt -l .)" || { gofmt -l .; echo "gofmt needed on the files above"; exit 1; }
	go test ./...

# `herdr plugin link` does not build; it stores a snapshot of herdr-plugin.toml.
# Re-run after any manifest change.
link: build
	$(HERDR) plugin link "$(CURDIR)"

unlink:
	$(HERDR) plugin unlink $(PLUGIN_ID)

clean:
	rm -rf bin
