# Build the Fedi News Dashboard into a single, self-contained HTML file that
# runs by opening it from disk (File ▸ Open) — no dev server, no npm at runtime.
#
#   make            # produce build/index.html (readable, unminified)
#   make MINIFY=1   # produce a smaller minified build/index.html
#   make check      # type-check the sources (esbuild itself doesn't type-check)
#   make clean      # remove the build output
#
# The output is one file with the app's JS (TypeScript + tslog, bundled by
# esbuild into a classic script) and CSS inlined, so there are no cross-file
# ES-module or importmap loads — which browsers block from a file:// origin.

NPM   := npm
NODE  := node
STAMP := node_modules/.install-stamp
OUT   := build/index.html

# Anything that can change the bundle.
SOURCES := $(shell find src -name '*.ts') \
           $(wildcard public/styles/*.css) \
           public/index.html \
           scripts/build-standalone.mjs

MINIFY_FLAG := $(if $(MINIFY),--minify,)

EXT_DIR := dist-ext

.PHONY: all app check clean extension ext ext-chrome ext-firefox ext-zip

all: app

# Install dev dependencies (esbuild, typescript) once; re-run if the manifest
# changes. The stamp keeps `make` from reinstalling on every invocation.
$(STAMP): package.json package-lock.json
	$(NPM) install
	@mkdir -p $(dir $(STAMP))
	@touch $(STAMP)

app: $(OUT)

$(OUT): $(STAMP) $(SOURCES)
	$(NODE) scripts/build-standalone.mjs $(MINIFY_FLAG)

# Browser extension (MV3). `make extension` builds both browsers into
# dist-ext/<browser>/ — load unpacked (chrome://extensions / about:debugging).
# `make ext-zip` packages them for the Chrome Web Store / AMO. `MINIFY=1` for a
# smaller bundle.
extension ext: ext-chrome ext-firefox

ext-chrome: $(STAMP)
	$(NODE) scripts/build-extension.mjs --target=chrome $(MINIFY_FLAG)

ext-firefox: $(STAMP)
	$(NODE) scripts/build-extension.mjs --target=firefox $(MINIFY_FLAG)

ext-zip: extension
	cd $(EXT_DIR)/chrome  && zip -qr ../chrome.zip  . && cd - >/dev/null
	cd $(EXT_DIR)/firefox && zip -qr ../firefox.zip . && cd - >/dev/null
	@echo "wrote $(EXT_DIR)/chrome.zip and $(EXT_DIR)/firefox.zip"

# Optional correctness gate — esbuild transpiles without type-checking.
check: $(STAMP)
	$(NPM) run typecheck

clean:
	rm -rf build $(EXT_DIR)
