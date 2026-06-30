/**
 * Storage keys (and their schema revisions) that are shared across layers, so a
 * single source of truth avoids a cross-layer dependency. Most keys are private
 * to the module that owns them; this is only for the few read in more than one
 * place. Bump `rev` when the stored value's shape changes (see `AGENTS.md`).
 */

/** The OAuth access token: written by `OAuthClient`, read by `NetFacade`. */
export const ACCESS_TOKEN = { key: "accessToken", rev: 1 } as const;
