// Get the Firefox extension signed by Mozilla for self-distribution ("unlisted"
// on addons.mozilla.org): the result is a .xpi that ordinary release Firefox
// installs permanently via "Install Add-on From File…". Nothing is published
// on the AMO website. Step-by-step for the owner: docs/INSTALL-FIREFOX.md.
//
//   make ext-sign                                  # = node scripts/sign-firefox.mjs
//   node scripts/sign-firefox.mjs --dry-run        # everything except the upload
//   node scripts/sign-firefox.mjs --update-url=https://…/updates.json   # opt-in auto-update
//
// Steps: credentials → clean git tree → version is new → build → lint →
// source archive (git archive HEAD + reviewer README) → rebuild that archive in
// a scratch directory and require byte-identical output (what Mozilla's
// reviewers will do) → `web-ext sign --channel=unlisted` → signed .xpi in
// dist-ext/signed/ → record the version → print next steps.
//
// Options (each also as an environment variable):
//   --dry-run                     do everything except contacting Mozilla
//   --allow-dirty                 (dry run only) proceed with uncommitted changes
//   --update-url=URL   FEDI_UPDATE_URL     bake gecko.update_url into the build and
//                                          write a matching updates.json entry
//   --xpi-base-url=URL FEDI_XPI_BASE_URL   where you will upload the .xpi (for the
//                                          updates.json link); default: the folder
//                                          of --update-url
//   --approval-timeout-min=N      how long to wait for Mozilla's signature (default 30)
//   --skip-repro-check            skip the clean-room rebuild (not recommended)
//
// Credentials: WEB_EXT_API_KEY / WEB_EXT_API_SECRET from the environment, else
// from a gitignored `.env.amo` in the repo root (KEY=value lines). They are
// handed to web-ext through its environment, never on a command line.
//
// It never uploads anything anywhere except the one submission to Mozilla,
// and never commits: it tells you what to commit.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir, release, type as osType, arch } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOC = "docs/INSTALL-FIREFOX.md";
const RECORD = "release/firefox-versions.json";
const SIGNED_DIR = join(root, "dist-ext/signed");
const EXT_DIR = join(root, "dist-ext/firefox");
const WEBEXT_DIR = join(root, "tools/web-ext");
const WEBEXT = join(WEBEXT_DIR, "node_modules/.bin/web-ext");

// ---- options ------------------------------------------------------------------

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const option = (name, env) => {
  const i = argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i >= 0) return argv[i].includes("=") ? argv[i].slice(argv[i].indexOf("=") + 1) : argv[i + 1] ?? "";
  return (env && process.env[env]) || "";
};
const dryRun = flag("dry-run");
const allowDirty = flag("allow-dirty");
const skipRepro = flag("skip-repro-check");
const updateUrl = option("update-url", "FEDI_UPDATE_URL");
const xpiBaseOpt = option("xpi-base-url", "FEDI_XPI_BASE_URL");
const approvalMin = Number(option("approval-timeout-min") || 30);

// ---- output helpers -------------------------------------------------------------

let stepNo = 0;
const step = (title) => console.log(`\n[${++stepNo}] ${title}`);
const info = (line) => console.log(`    ${line}`);
const fail = (lines) => {
  console.error("\n✗ " + [].concat(lines).join("\n  "));
  process.exit(1);
};
const run = (cmd, args, opts = {}) => {
  const res = spawnSync(cmd, args, { cwd: root, encoding: "utf8", ...opts });
  if (res.error) fail(`could not run ${cmd}: ${res.error.message}`);
  return res;
};
const mustRun = (cmd, args, opts = {}) => {
  const res = run(cmd, args, { stdio: "inherit", ...opts });
  if (res.status !== 0) fail(`${cmd} ${args.join(" ")} failed (exit ${res.status})`);
  return res;
};

console.log(`Fedi News Dashboard — Firefox signing${dryRun ? " (DRY RUN: nothing is sent to Mozilla)" : ""}`);
if (allowDirty && !dryRun) fail("--allow-dirty is only for --dry-run: Mozilla must get the source of exactly what is signed.");
if (!Number.isFinite(approvalMin) || approvalMin < 0) fail("--approval-timeout-min must be a number of minutes");

// ---- 1. credentials -------------------------------------------------------------

step("Mozilla API credentials");
const creds = { key: process.env.WEB_EXT_API_KEY ?? "", secret: process.env.WEB_EXT_API_SECRET ?? "" };
let credSource = creds.key && creds.secret ? "environment" : "";
const envFile = join(root, ".env.amo");
if (!credSource && existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?(WEB_EXT_API_KEY|WEB_EXT_API_SECRET)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const value = m[2].replace(/^(['"])(.*)\1$/, "$2");
    if (m[1] === "WEB_EXT_API_KEY") creds.key = value;
    else creds.secret = value;
  }
  if (creds.key && creds.secret) credSource = ".env.amo";
}
if (credSource) {
  info(`found in ${credSource} (key ${creds.key.slice(0, 8)}…)`);
} else if (dryRun) {
  info("none found — fine for a dry run; a real run needs them");
} else {
  fail([
    "No Mozilla API credentials.",
    "Create a file named .env.amo in the repository folder containing:",
    "",
    "    WEB_EXT_API_KEY=user:12345678:123",
    "    WEB_EXT_API_SECRET=<the long secret>",
    "",
    "Both values come from https://addons.mozilla.org/en-US/developers/addon/api/key/",
    `(one-time setup, step by step: ${DOC}, part A). .env.amo is gitignored.`,
  ]);
}

// ---- 2. tools -----------------------------------------------------------------

step("Tools");
const nodeMajor = Number(process.versions.node.split(".")[0]);
info(`Node.js ${process.versions.node}, npm ${run("npm", ["--version"]).stdout.trim()}`);
if (nodeMajor < 22) {
  info("note: web-ext's dependencies ask for Node.js 22 or newer. Node 21 works in practice");
  info("(lint, dry run), but if web-ext misbehaves, install a current Node.js LTS first.");
}
if (!existsSync(WEBEXT)) {
  info("installing the pinned web-ext into tools/web-ext (one time)…");
  mustRun("npm", ["ci", "--prefix", WEBEXT_DIR, "--no-audit", "--no-fund"]);
}
info(`web-ext ${run(WEBEXT, ["--version"]).stdout.trim()}`);

// ---- 3. git state ---------------------------------------------------------------

step("Source state");
const head = run("git", ["rev-parse", "HEAD"]);
if (head.status !== 0) fail("not a git checkout — the source archive is made with `git archive HEAD`");
const commit = head.stdout.trim();
const dirty = run("git", ["status", "--porcelain"]).stdout.trim();
if (dirty) {
  const msg = [
    "There are uncommitted changes:",
    ...dirty.split("\n").slice(0, 10).map((l) => "  " + l),
    "Mozilla receives the source of HEAD, so it must match what is built. Commit (or stash) first.",
  ];
  if (!(dryRun && allowDirty)) fail(msg);
  info("WARNING (allowed for this dry run): " + msg.join("\n    "));
}
info(`commit ${commit.slice(0, 12)}`);

// ---- 4. version -----------------------------------------------------------------

step("Version");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const version = pkg.version;
// Firefox: 1–4 dot-separated integers without leading zeros, each ≤ 9 digits.
if (!/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){0,3}$/.test(version)) {
  fail(`package.json version "${version}" is not a valid Firefox add-on version (e.g. 1.2.3)`);
}
const cmpVersion = (a, b) => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
};
const recordPath = join(root, RECORD);
const record = JSON.parse(readFileSync(recordPath, "utf8"));
const highest = record.versions.map((v) => v.version).sort(cmpVersion).at(-1);
if (highest && cmpVersion(version, highest) <= 0) {
  fail([
    `Version ${version} is not newer than ${highest}, which was already sent to Mozilla (${RECORD}).`,
    "Every submission needs a new, higher version. Bump it, commit, and run again:",
    "",
    "    npm version patch --no-git-tag-version",
    `    git commit -am "chore(release): ${nextPatch(highest)}"`,
  ]);
}
info(`${version}${highest ? ` (last sent to Mozilla: ${highest})` : " (first submission)"}`);

function nextPatch(v) {
  const p = v.split(".").map(Number);
  while (p.length < 3) p.push(0);
  p[p.length - 1]++;
  return p.join(".");
}

// ---- 5. build -------------------------------------------------------------------

step("Build");
if (updateUrl && !/^https:\/\/[^/\s]+\/\S*$/.test(updateUrl)) fail(`--update-url must be an https:// URL: ${updateUrl}`);
const buildArgs = ["scripts/build-extension.mjs", "--target=firefox", ...(updateUrl ? [`--update-url=${updateUrl}`] : [])];
mustRun(process.execPath, buildArgs);
const manifest = JSON.parse(readFileSync(join(EXT_DIR, "manifest.json"), "utf8"));
const addonId = manifest.browser_specific_settings.gecko.id;
if (updateUrl) info(`auto-update: installed copies will check ${updateUrl}`);
else info("auto-update: off (install newer versions by hand; see the doc for the opt-in)");

// ---- 6. lint --------------------------------------------------------------------

step("Lint (Mozilla's add-on linter, as AMO runs it)");
const lintRes = run(WEBEXT, ["lint", "--source-dir", EXT_DIR, "--output=json", ...(updateUrl ? ["--self-hosted"] : [])], {
  maxBuffer: 64 * 1024 * 1024,
});
let lint;
try {
  lint = JSON.parse(lintRes.stdout);
} catch {
  fail(["web-ext lint did not produce a report:", lintRes.stderr || lintRes.stdout]);
}
const { errors, notices, warnings } = lint.summary;
info(`${errors} errors, ${notices} notices, ${warnings} warnings`);
const byCode = {};
for (const m of [...lint.errors, ...lint.notices, ...lint.warnings]) byCode[m.code] = (byCode[m.code] ?? 0) + 1;
for (const [code, n] of Object.entries(byCode)) info(`  ${n} × ${code}`);
if (byCode.UNSAFE_VAR_ASSIGNMENT) {
  info("  (UNSAFE_VAR_ASSIGNMENT: innerHTML templates whose every value is escaped with escapeHtml();");
  info("   warnings like these do not stop signing)");
}
if (errors > 0) {
  for (const m of lint.errors) info(`  ERROR ${m.code} ${m.file ?? ""}: ${m.message}`);
  fail("The linter reports errors; Mozilla would reject this upload.");
}

// ---- 7. source archive ----------------------------------------------------------

step("Source archive for Mozilla's reviewers");
mkdirSync(SIGNED_DIR, { recursive: true });
const sourceZip = join(SIGNED_DIR, `fedi-news-dashboard-${version}-source.zip`);
const scratch = mkdtempSync(join(tmpdir(), "fedi-sign-"));
const buildCmd = `node ${buildArgs.join(" ")}`;
const readme = reviewerReadme();
const readmePath = join(scratch, "REVIEWER-BUILD.md");
writeFileSync(readmePath, readme);
rmSync(sourceZip, { force: true });
mustRun("git", ["archive", "--format=zip", `--add-file=${readmePath}`, "-o", sourceZip, "HEAD"]);
info(`${relative(root, sourceZip)} (${Math.round(statSync(sourceZip).size / 1024)} KB, commit ${commit.slice(0, 12)})`);

function reviewerReadme() {
  let os = `${osType()} ${release()}`;
  try {
    const pretty = readFileSync("/etc/os-release", "utf8").match(/^PRETTY_NAME="?([^"\n]*)"?/m);
    if (pretty) os = `${pretty[1]} (kernel ${release()})`;
  } catch {
    // not Linux — os.type()/release() it is
  }
  const esbuild = JSON.parse(readFileSync(join(root, "node_modules/esbuild/package.json"), "utf8")).version;
  const npmVersion = run("npm", ["--version"]).stdout.trim();
  return `# Fedi News Dashboard ${version} — build instructions for reviewers

This archive is \`git archive\` of commit ${commit} of the project, plus this
file. The submitted extension is built from it by one script,
\`scripts/build-extension.mjs\`, which bundles the TypeScript sources with
esbuild into one plain script per entry point (\`dashboard.js\` for the page,
\`background.js\` for the background) and copies the static files. Nothing is
minified or obfuscated; the bundle keeps comments with each module's source
path.

## Environment of the submitted build

- OS: ${os}, ${arch()}
- Node.js ${process.versions.node}, npm ${npmVersion}
- esbuild ${esbuild} (pinned in \`package-lock.json\`)

The output does not depend on the OS or the Node.js version — esbuild, a native
binary pinned by the lockfile, does all the work — so the default reviewer
environment (Ubuntu 24.04, Node.js 24, npm 11) produces identical files. No
other tools are needed (no make, no global packages, no network access during
the build itself; \`npm ci\` needs the npm registry).

## Build

    npm ci
    ${buildCmd}

The extension is written to \`dist-ext/firefox/\`. Every file there is
byte-identical to the submitted package (the signing script checked this by
running exactly these two commands on this archive in an empty directory):

    unzip -d submitted <the submitted .xpi/.zip>
    diff -r submitted dist-ext/firefox

## Where things are

- \`src/main.ts\` — entry of the page: \`dashboard.html\` (toolbar button) and \`newtab.html\` (new-tab page and
  home page, which the user can give back in Firefox's settings), the same with a search field and the most visited sites on top
- \`src/platform/ext/WebSearch.ts\` — the search field: \`browser.search.query\` with the user's default engine, on Enter;
  the extension itself sends the text nowhere, stores nothing and has no engine or affiliate code of its own
- \`src/platform/ext/TopSites.ts\` — the most visited sites: \`browser.topSites\`, an optional permission asked for by
  a click; shown in the tab, neither stored nor sent
- \`src/ext/background-firefox.ts\` — entry of the background script (toolbar
  button, first-install tab, the alarm-driven background refresh)
- \`src/\` — all TypeScript sources; \`public/\` — HTML shell, CSS, \`config.json\`,
  \`lang/*.json\` (UI text), icons, \`public/ext/\` (manifest parts, \`_locales\`)
- \`scripts/build-extension.mjs\` — the complete build
- \`docs/PRIVACY.md\` — what the extension sends where; \`docs/ARCHITECTURE.md\`

\`android/\`, \`tools/\` and the other scripts belong to other targets or to
development and are not part of the extension.
`;
}

// ---- 8. clean-room rebuild ------------------------------------------------------

step("Reproducibility: rebuild the archive in an empty directory");
if (skipRepro) {
  info("skipped (--skip-repro-check)");
} else {
  const cleanDir = join(scratch, "src");
  mkdirSync(cleanDir);
  mustRun("unzip", ["-q", sourceZip, "-d", cleanDir]);
  info("npm ci …");
  mustRun("npm", ["ci", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: cleanDir });
  mustRun(process.execPath, buildArgs, { cwd: cleanDir, stdio: ["ignore", "ignore", "inherit"] });
  const diffs = compareTrees(EXT_DIR, join(cleanDir, "dist-ext/firefox"));
  if (diffs.length && dirty) {
    info("differs, as expected with uncommitted changes (HEAD was archived, the working tree built):");
    for (const d of diffs.slice(0, 10)) info("  " + d);
  } else if (diffs.length) {
    fail(["The rebuild differs from dist-ext/firefox — reviewers would reject it:", ...diffs.slice(0, 20)]);
  } else {
    info("identical ✓");
  }
}
rmSync(scratch, { recursive: true, force: true });

function listFiles(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? listFiles(join(dir, e.name), base) : e.name.startsWith(".") ? [] : [relative(base, join(dir, e.name))],
  );
}
function compareTrees(a, b) {
  const fa = new Set(listFiles(a));
  const fb = new Set(listFiles(b));
  const out = [];
  for (const f of fa) if (!fb.has(f)) out.push(`missing in rebuild: ${f}`);
  for (const f of fb) if (!fa.has(f)) out.push(`only in rebuild: ${f}`);
  for (const f of fa) if (fb.has(f) && !readFileSync(join(a, f)).equals(readFileSync(join(b, f)))) out.push(`differs: ${f}`);
  return out;
}

// ---- 9. sign --------------------------------------------------------------------

step("Submit to Mozilla for signing (unlisted: not shown on addons.mozilla.org)");
const signArgs = [
  "sign",
  "--source-dir", EXT_DIR,
  "--artifacts-dir", SIGNED_DIR,
  "--channel", "unlisted",
  "--upload-source-code", sourceZip,
  "--approval-timeout", String(Math.round(approvalMin * 60_000)),
  "--timeout", String(15 * 60_000),
];
info(`web-ext ${signArgs.map((a) => (a.includes(root) ? relative(root, a) : a)).join(" ")}`);
if (dryRun) {
  info("DRY RUN — stopping before the upload. Everything above is what a real run does first.");
  const repro = skipRepro ? "repro check skipped" : dirty ? "repro check not meaningful (uncommitted changes)" : "reproduced";
  console.log(`\n✓ Dry run complete for ${version}: built, linted, archived, ${repro}.`);
  process.exit(0);
}

const before = new Set(readdirSync(SIGNED_DIR));
const signed = run(WEBEXT, signArgs, {
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, WEB_EXT_API_KEY: creds.key, WEB_EXT_API_SECRET: creds.secret },
  maxBuffer: 64 * 1024 * 1024,
});
process.stdout.write(signed.stdout);
process.stderr.write(signed.stderr);
const out = signed.stdout + signed.stderr;
const devHub = `https://addons.mozilla.org/en-US/developers/addon/${encodeURIComponent(addonId)}/versions`;
// web-ext prints this once the version exists on AMO — from then on the
// version number is used up, whatever happens next.
const versionCreated = /Waiting for approval|signed xpi downloaded|Version .* created/i.test(out);

const remember = (status) => {
  record.versions.push({ version, status, date: new Date().toISOString().slice(0, 10), commit });
  writeFileSync(recordPath, JSON.stringify(record, null, 2) + "\n");
};

if (signed.status !== 0) {
  if (versionCreated) {
    remember("submitted");
    fail([
      `Mozilla accepted the upload of ${version} but has not signed it yet — probably a manual review.`,
      "Nothing is wrong with your setup. Mozilla emails the account when it is done; then download the",
      `signed file from ${devHub}`,
      `(${DOC}, "If it lands in manual review"). Version ${version} is used up either way:`,
      `it is now in ${RECORD} — commit that file.`,
    ]);
  }
  fail([
    "Signing failed before Mozilla created the version (see web-ext's message above).",
    "Common causes: wrong or expired API key/secret, the agreement not accepted on AMO, or a",
    `validation error. ${DOC} has a troubleshooting section. Nothing was recorded.`,
  ]);
}

const xpis = readdirSync(SIGNED_DIR).filter((f) => f.endsWith(".xpi") && !before.has(f));
if (xpis.length === 0 && approvalMin === 0) {
  remember("submitted");
  console.log(`\n✓ Submitted ${version} without waiting (--approval-timeout-min=0).`);
  console.log(`  Download the signed file once Mozilla has signed it: ${devHub}`);
  console.log(`  Then commit ${RECORD}.`);
  process.exit(0);
}
if (xpis.length !== 1) fail(`expected one new .xpi in ${relative(root, SIGNED_DIR)}, found: ${xpis.join(", ") || "none"}`);
const xpiPath = join(SIGNED_DIR, xpis[0]);
remember("signed");

// ---- 10. optional updates.json --------------------------------------------------

let updatesPath = "";
if (updateUrl) {
  const base = (xpiBaseOpt || updateUrl.slice(0, updateUrl.lastIndexOf("/"))).replace(/\/+$/, "");
  const hash = createHash("sha256").update(readFileSync(xpiPath)).digest("hex");
  updatesPath = join(SIGNED_DIR, "updates.json");
  const updates = existsSync(updatesPath) ? JSON.parse(readFileSync(updatesPath, "utf8")) : { addons: {} };
  const entry = (updates.addons[addonId] ??= { updates: [] });
  entry.updates = entry.updates.filter((u) => u.version !== version);
  entry.updates.push({
    version,
    update_link: `${base}/${xpis[0]}`,
    update_hash: `sha256:${hash}`,
    applications: { gecko: { strict_min_version: manifest.browser_specific_settings.gecko.strict_min_version } },
  });
  writeFileSync(updatesPath, JSON.stringify(updates, null, 2) + "\n");
}

// ---- 11. next steps -------------------------------------------------------------

console.log(`
✓ Signed: ${relative(root, xpiPath)}

Next steps
  1. Commit the version record:   git add ${RECORD} && git commit -m "chore(release): firefox ${version} signed"
  2. Copy ${xpis[0]} to the Windows PC (USB stick, e-mail, cloud drive).
  3. In Firefox there: menu ☰ → Add-ons and themes → gear icon → "Install Add-on From File…"
     → pick the .xpi → Add. (Installing a newer version over an older one keeps all data.)
     Details: ${DOC}, part C.${
  updatesPath
    ? `
  4. Auto-update: upload ${xpis[0]} so it is reachable at
       ${JSON.parse(readFileSync(updatesPath, "utf8")).addons[addonId].updates.at(-1).update_link}
     then replace the file at ${updateUrl}
     with ${relative(root, updatesPath)}. Installed copies pick it up within a day.`
    : ""
}
`);
