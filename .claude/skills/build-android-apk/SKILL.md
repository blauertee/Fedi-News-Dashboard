---
name: build-android-apk
description: Build the Fedi News Dashboard's Android debug APK (and the other `make all` artifacts — standalone HTML, browser extension zips) in a fresh sandbox/CI session that has no Android SDK preinstalled, then deliver the resulting file(s) to the user. Use whenever asked to build, test, or send Android artifacts/APK for this repo, or to set up the env for that.
---

# Build and deliver the Android APK

This repo's Android support is a Capacitor wrapper around the same web
source tree (see `AGENTS.md` → "Building the Android APK" and
`ROADMAP.md` → "Mobile (Android)"). A sandbox session ships a JDK and
Gradle but never an Android SDK, so the SDK has to be fetched from Google
and pointed at, once per session, before `make apk` produces anything.

## 0. Find the code

The `android/` Gradle project and the `make android` / `make apk` /
`make apk-release` Makefile targets may not exist on the branch you're on.
Check first:

```bash
git ls-tree -r --name-only HEAD | grep '^android/build.gradle'
```

If that's empty, search branches for the project instead of assuming it's
missing entirely:

```bash
git fetch origin --prune
for b in $(git branch -r | sed 's/^origin\///'); do
  git ls-tree -r --name-only "origin/$b" 2>/dev/null | grep -q '^android/build.gradle' && echo "origin/$b"
done
```

If the current checkout already has `android/build.gradle`, build in place
and skip the worktree step. Otherwise, build from the branch that has it
**without disturbing the user's checked-out branch** — use a git worktree in
the scratchpad:

```bash
SCRATCH=<the session's scratchpad dir>
git worktree add "$SCRATCH/android-build" origin/<branch-with-android>
cd "$SCRATCH/android-build" && npm install
```

No commit/push is needed for a pure build-and-deliver request — this is
read-only against the repo. Only touch the user's actual branch if they ask
for the Android project to be merged in, or if a real code fix is needed to
make the build pass (confirm with the user before pushing that).

Also check the tools the build needs besides the SDK:

- **Node 22 or later** for `npx cap sync` (`make apk` runs it); older ones are refused by Capacitor's command.
- **A JDK with its compiler.** `javac -version` must answer. With a mere runtime Gradle stops with "Toolchain … does not
  provide the required capabilities: [JAVA_COMPILER]"; point `JAVA_HOME` at a full JDK 21. With Java 25 (a recent
  Android Studio's `jbr`) Gradle 8.14 stops at the build scripts: "Unsupported class file major version 69".

## 1. Read the required SDK versions from the project itself

Don't hardcode version numbers — they drift. Read them from the checkout:

```bash
grep -E 'compileSdkVersion|targetSdkVersion|minSdkVersion' android/variables.gradle
grep distributionUrl android/gradle/wrapper/gradle-wrapper.properties   # confirms the Gradle version the wrapper will use
```

## 2. Download and install the Android SDK command-line tools

Pick a stable download URL for the SDK command-line tools from
https://developer.android.com/studio#command-line-tools-only (the package
name/version in the URL changes over time — verify current before reusing
verbatim). Install into the scratchpad, not the repo:

```bash
SDK="$SCRATCH/android-sdk"
mkdir -p "$SDK/cmdline-tools"
curl -sS -o "$SCRATCH/cmdline-tools.zip" \
  https://dl.google.com/android/repository/commandlinetools-linux-<BUILD>_latest.zip
unzip -q "$SCRATCH/cmdline-tools.zip" -d "$SDK/cmdline-tools"
mv "$SDK/cmdline-tools/cmdline-tools" "$SDK/cmdline-tools/latest"
```

Install exactly the packages the project needs (versions from step 1) and
auto-accept the Google SDK license prompts non-interactively:

```bash
yes | "$SDK/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$SDK" \
  "platform-tools" "platforms;android-<compileSdkVersion>" "build-tools;<compileSdkVersion>.0.0"
```

Gradle's Android plugin may also pull a second `build-tools` version on its
own during the build (observed: it silently installed `build-tools;35`
alongside a requested `;36`) — accept all outstanding licenses up front so
that doesn't block a non-interactive run:

```bash
yes | "$SDK/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$SDK" --licenses
```

## 3. Point Gradle at the SDK

`android/local.properties` is gitignored — write it fresh each session,
don't expect it to be committed:

```bash
echo "sdk.dir=$SDK" > android/local.properties
```

## 4. Build

```bash
export ANDROID_HOME="$SDK" ANDROID_SDK_ROOT="$SDK"
npm test          # tsc + every node suite
make all          # standalone HTML + extension zips + build/fedi-news-debug.apk
```

Run `make all` with `run_in_background: true` (or equivalent) — a first
Gradle invocation downloads its own distribution/dependencies and can take
several minutes; don't poll with `sleep`, wait for the completion
notification. `make apk` alone skips itself with a notice (not an error) if
`ANDROID_HOME`/`ANDROID_SDK_ROOT`/`local.properties` aren't set, so a bare
`make`/`make all` is always safe even without the SDK — that notice, if you
see it, means step 2 or 3 didn't take effect.

## 5. Verify before sending

```bash
file build/fedi-news-debug.apk                       # expect: "Android package (APK)..."
unzip -l build/fedi-news-debug.apk | grep -E 'AndroidManifest|classes\.dex'  # both must be present
```

What can be tried without a phone — the layout, Back, the reading view, the sign-in — is checked in headless Chrome with a
stand-in for the native side (docs/DEBUG.md, "The Android app without a phone"):

```bash
node --experimental-websocket scripts/dev/verify-phone.mjs "$SCRATCH/phone-shots"
node --experimental-websocket scripts/dev/verify-reader.mjs "$SCRATCH/reader-shots"
```

## 6. Deliver

Send the APK (and any other requested artifacts — `build/index.html`,
`dist-ext/chrome.zip`, `dist-ext/firefox.zip`) with the file-sending tool
available in this environment (e.g. `SendUserFile`), not by pasting a path.
Mention in the caption that it's an unsigned/debug build
(`adb install -r <apk>`, or enable "install unknown apps" on-device) unless
`android/keystore.properties` or the `ANDROID_KEYSTORE*` env vars were
configured for a signed `make apk-release`.
