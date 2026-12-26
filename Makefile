# Build the Fedi News Dashboard's distributables from one source tree.
#
#   make            # everything: standalone HTML + extension zips + Android APK
#   make app        # just the self-contained build/index.html (open from disk)
#   make extension  # just the unpacked extensions (dist-ext/chrome, dist-ext/firefox)
#   make ext-zip    # just the per-browser extension zips (needs the `zip` CLI)
#   make ext-lint   # Mozilla's add-on linter (web-ext lint) on the Firefox build
#   make ext-sign   # get the Firefox build signed by Mozilla (docs/INSTALL-FIREFOX.md)
#   make android    # just the Android web assets (dist-android/www)
#   make apk        # debug APK -> build/fedi-news-debug.apk (needs an Android SDK)
#   make apk-release# release APK, signed if a keystore is configured
#   make MINIFY=1   # smaller, minified bundles (applies to all targets)
#   make check      # type-check the sources (esbuild itself doesn't type-check)
#   make clean      # remove all build output
#
# The standalone target inlines the app's JS (TypeScript + tslog, bundled by
# esbuild into a classic script) and CSS into one file, so there are no
# cross-file ES-module or importmap loads — which browsers block from a file://
# origin. The extension target emits an unpacked MV3 extension per browser. The
# Android target bundles the same web assets and lets Capacitor/Gradle wrap them.
#
# Only the APK needs anything beyond Node: a JDK and an Android SDK. So `apk`
# **skips itself with a notice and succeeds** when no SDK is present, and plain
# `make` keeps working on a Node-only machine.

NPM   := npm
NODE  := node
STAMP := node_modules/.install-stamp
OUT   := build/index.html

# Anything that can change the bundle.
SOURCES := $(shell find src -name '*.ts') \
           $(wildcard public/styles/*.css) \
           public/index.html \
           public/config.json \
           public/icons/icon.svg \
           $(wildcard public/lang/*.json) \
           public/topics/topics.txt \
           public/topics/satire.txt \
           scripts/build-standalone.mjs

MINIFY_FLAG := $(if $(MINIFY),--minify,)

EXT_DIR     := dist-ext
ANDROID_DIR := android
AWWW_DIR    := dist-android
APK_DEBUG   := build/fedi-news-debug.apk
APK_RELEASE := build/fedi-news-release.apk

# An Android SDK is required only for the Gradle step. Either env var will do;
# a local.properties written by Android Studio counts too.
ANDROID_SDK := $(or $(ANDROID_HOME),$(ANDROID_SDK_ROOT))

.PHONY: all app check clean extension ext ext-chrome ext-firefox ext-zip \
        ext-lint ext-sign android android-sync apk apk-release

# Default: build every distributable — the standalone HTML, the per-browser
# extension zips, and the Android APK (skipped when there's no Android SDK).
all: app ext-zip apk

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

# The old zips are removed first: `zip` appends into an existing archive, which
# would keep files the current build no longer emits.
ext-zip: extension
	rm -f $(EXT_DIR)/chrome.zip $(EXT_DIR)/firefox.zip
	cd $(EXT_DIR)/chrome  && zip -qr ../chrome.zip  . && cd - >/dev/null
	cd $(EXT_DIR)/firefox && zip -qr ../firefox.zip . && cd - >/dev/null
	@echo "wrote $(EXT_DIR)/chrome.zip and $(EXT_DIR)/firefox.zip"

# Mozilla's web-ext, pinned with its own lockfile in tools/web-ext so the app's
# `npm ci` (and the AMO reviewers' rebuild) never pulls it in. Installed on
# first use only.
WEBEXT_DIR := tools/web-ext
WEBEXT     := $(WEBEXT_DIR)/node_modules/.bin/web-ext

$(WEBEXT): $(WEBEXT_DIR)/package.json $(WEBEXT_DIR)/package-lock.json
	$(NPM) ci --prefix $(WEBEXT_DIR) --no-audit --no-fund
	@touch $@

# The linter AMO runs on every upload. Fails on errors; the remaining warnings
# are innerHTML templates whose values are all escaped (docs/INSTALL-FIREFOX.md).
ext-lint: ext-firefox $(WEBEXT)
	$(WEBEXT) lint --source-dir $(EXT_DIR)/firefox

# Build, lint, archive the source, check it rebuilds identically, and submit
# to Mozilla for unlisted signing. Needs .env.amo (or WEB_EXT_API_KEY/SECRET);
# pass options through SIGN_ARGS, e.g. SIGN_ARGS=--dry-run.
ext-sign: $(STAMP) $(WEBEXT)
	$(NODE) scripts/sign-firefox.mjs $(SIGN_ARGS)

# Android (Capacitor). `make android` bundles the web assets into
# dist-android/www; `make apk` wraps them in the committed android/ project and
# emits an installable APK (adb install -r build/fedi-news-debug.apk).
android: $(STAMP)
	$(NODE) scripts/build-android.mjs $(MINIFY_FLAG)

# Copies the web assets into the native project and re-registers plugins. Needs
# no Android SDK — only the Gradle step below does.
android-sync: android
	npx cap sync android

apk: android-sync
	@if [ -z "$(ANDROID_SDK)" ] && [ ! -f $(ANDROID_DIR)/local.properties ]; then \
	  echo "skipping APK: no Android SDK — set ANDROID_HOME or ANDROID_SDK_ROOT (everything else built fine)"; \
	else \
	  cd $(ANDROID_DIR) && ./gradlew --quiet assembleDebug && cd - >/dev/null && \
	  mkdir -p build && \
	  cp $(ANDROID_DIR)/app/build/outputs/apk/debug/app-debug.apk $(APK_DEBUG) && \
	  echo "wrote $(APK_DEBUG)"; \
	fi

# Signed when android/keystore.properties or the ANDROID_KEYSTORE* env vars are
# set (see android/app/build.gradle); otherwise the APK is emitted unsigned.
apk-release: android-sync
	@if [ -z "$(ANDROID_SDK)" ] && [ ! -f $(ANDROID_DIR)/local.properties ]; then \
	  echo "skipping release APK: no Android SDK — set ANDROID_HOME or ANDROID_SDK_ROOT"; \
	else \
	  cd $(ANDROID_DIR) && ./gradlew --quiet assembleRelease && cd - >/dev/null && \
	  mkdir -p build && \
	  src=$$(ls $(ANDROID_DIR)/app/build/outputs/apk/release/app-release*.apk | head -1) && \
	  cp "$$src" $(APK_RELEASE) && \
	  case "$$src" in *unsigned*) echo "wrote $(APK_RELEASE) (UNSIGNED — no keystore configured)";; \
	                  *)          echo "wrote $(APK_RELEASE) (signed)";; esac; \
	fi

# Optional correctness gate — esbuild transpiles without type-checking.
check: $(STAMP)
	$(NPM) run typecheck

# Removes build output only — never the committed android/ project itself, and
# never dist-ext/signed (Mozilla-signed .xpi files can't be rebuilt locally).
clean:
	rm -rf build $(AWWW_DIR) \
	       $(ANDROID_DIR)/build $(ANDROID_DIR)/app/build $(ANDROID_DIR)/.gradle
	@if [ -d $(EXT_DIR) ]; then find $(EXT_DIR) -mindepth 1 -maxdepth 1 ! -name signed -exec rm -rf {} +; fi
