import type { ILogObj } from "tslog";
import { log } from "./log.js";
import { getConfig } from "../config/Config.js";
import { getStrings } from "../lang/Strings.js";
import { isDevPage } from "./devPage.js";
import { isNative } from "../platform/native/capacitor.js";
import type { StorageFacade } from "../platform/storage/StorageFacade.js";
import type { Tier } from "../platform/storage/StorageBackend.js";
import type { OAuthClient } from "../auth/OAuthClient.js";
import type { SettingsStore } from "../app/SettingsStore.js";
import type { TopicStore } from "../topics/TopicStore.js";
import type { NewsItem } from "../domain/models.js";
import type { EditionPage } from "../ui/editionPage.js";

/**
 * Dev-only introspection facade — a sibling of `log` that lets the CLI debug
 * tool (`scripts/debug.mjs`) see live data from a running, logged-in page over
 * the Chrome DevTools Protocol.
 *
 * It is **inert unless enabled** (see `isDebugEnabled`): on the extension
 * (`chrome-extension://`), the standalone (`file://`) and the Android builds
 * the gate is false, so nothing is exposed and `sample()` is a no-op — the debug surface
 * never ships. When enabled it keeps small ring buffers of real data sampled at
 * pipeline stages and a buffer of all log records, and exposes them (plus the
 * core services) on `window.__fedi`.
 *
 * See `docs/DEBUG.md`. Per `AGENTS.md`, debug code must never affect production
 * behaviour: keep every call cheap and guarded.
 */

function computeEnabled(): boolean {
  if (typeof window === "undefined" || typeof location === "undefined") return false;
  // Never on Android, whatever the URL/storage say: Capacitor serves from
  // https://localhost, which would otherwise look like the dev page.
  if (isNative()) return false;
  // Nor in the extension or the standalone file, even with the switches below:
  // those exist for a dev page served from another host.
  if (!/^https?:$/.test(location.protocol)) return false;
  if (isDevPage()) return true;
  try {
    if (new URLSearchParams(location.search).get("debug") === "1") return true;
    if (localStorage.getItem("fediDebug")) return true;
  } catch {
    // localStorage can throw in locked-down contexts — ignore.
  }
  return false;
}

const enabled = computeEnabled();

/** Whether the dev debug surface is active in this context. */
export function isDebugEnabled(): boolean {
  return enabled;
}

const DEFAULT_CAP = 30;
const LOG_CAP = 200;
const buffers: Record<string, unknown[]> = {};

function push(channel: string, value: unknown, cap: number): void {
  const arr = buffers[channel] ?? (buffers[channel] = []);
  arr.push(value);
  if (arr.length > cap) arr.splice(0, arr.length - cap);
}

/** Best-effort JSON-safe snapshot so buffered samples can't mutate or leak refs. */
function snapshot(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return String(value);
    }
  }
}

export interface DebugRefs {
  storage: StorageFacade;
  auth: OAuthClient;
  settings: SettingsStore;
  topicStore: TopicStore;
  /** The news pool, once there is one. */
  items: () => NewsItem[] | undefined;
  /** The edition on screen. */
  page: () => EditionPage | null;
}

let transportAttached = false;

function attachLogTransport(): void {
  if (transportAttached) return;
  transportAttached = true;
  log.attachTransport((rec: ILogObj) => {
    const r = rec as Record<string, unknown>;
    const meta = (r["_meta"] ?? {}) as Record<string, unknown>;
    const name = meta["name"];
    const date = meta["date"];
    const entry = {
      level: meta["logLevelName"] ?? "",
      logger: Array.isArray(name) ? name.join("/") : (name ?? ""),
      time: date instanceof Date ? date.toISOString() : (date ?? new Date().toISOString()),
      args: Object.keys(r)
        .filter((k) => k !== "_meta")
        .map((k) => snapshot(r[k])),
    };
    push("logs", entry, LOG_CAP);
    // The CLI may register a CDP binding to stream logs live.
    const emit = (globalThis as Record<string, unknown>)["__fediEmit"];
    if (typeof emit === "function") {
      try {
        (emit as (s: string) => void)(JSON.stringify(entry));
      } catch {
        // streaming is best-effort
      }
    }
  });
}

const TIERS: Tier[] = ["SECRET", "PROFILE", "CACHE"];

function redact(key: string, value: unknown): unknown {
  if (key === "accessToken" || key === "pkceVerifier" || key === "oauthState") return "<redacted>";
  if (value && typeof value === "object" && "clientSecret" in (value as object)) {
    return { ...(value as Record<string, unknown>), clientSecret: "<redacted>" };
  }
  return value;
}

async function storageDump(
  storage: StorageFacade,
  tier?: Tier,
  opts?: { secrets?: boolean },
): Promise<Record<string, Record<string, unknown>>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const t of tier ? [tier] : TIERS) {
    const obj: Record<string, unknown> = {};
    for (const k of await storage.list(t)) {
      const v = await storage.peek(t, k); // inspection: unwrap without a revision check
      obj[k] = opts?.secrets ? v : redact(k, v);
    }
    out[t] = obj;
  }
  return out;
}

export const debug = {
  /** Record a real-world sample on a named channel (no-op unless enabled). */
  sample(channel: string, value: unknown, cap = DEFAULT_CAP): void {
    if (!enabled) return;
    push(channel, snapshot(value), cap);
  },

  /** Expose the core services + sample/log buffers on `window.__fedi`. */
  installWindowHook(refs: DebugRefs): void {
    if (!enabled) return;
    attachLogTransport();
    const hook = {
      get config() {
        return getConfig();
      },
      get strings() {
        try {
          return getStrings();
        } catch {
          return null;
        }
      },
      storage: refs.storage,
      auth: refs.auth,
      settings: refs.settings,
      topicStore: refs.topicStore,
      /** The news pool: every item an edition can be composed from. */
      items: () => refs.items() ?? [],
      /** The edition on screen, with its stories. */
      page: () => refs.page(),
      /** The learned topic tree (PROFILE). */
      tree: () => refs.topicStore.getTree(),
      /** Raw per-channel sample buffers (status, card, meta, pruned, item). */
      samples: buffers,
      /** Buffered log records. */
      logs: () => buffers["logs"] ?? [],
      /** Dump storage tiers (secrets redacted unless `{ secrets: true }`). */
      storageDump: (tier?: Tier, opts?: { secrets?: boolean }) =>
        storageDump(refs.storage, tier, opts),
    };
    (window as unknown as Record<string, unknown>)["__fedi"] = hook;
    log.info("debug hook installed (window.__fedi)");
  },
};

// Capture logs from the very first line (before the window hook is installed).
if (enabled) attachLogTransport();
