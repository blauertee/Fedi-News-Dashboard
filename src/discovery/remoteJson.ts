import type { NetFacade } from "../platform/net/NetFacade.js";
import type { NetRequest, NetResponse } from "../platform/net/NetBackend.js";
import { AppError } from "../platform/net/NetErrors.js";
import { getConfig } from "../config/Config.js";
import { isPublicHost } from "../util/url.js";

/**
 * An anonymous GET to a server named by somebody else's data (a Wikidata
 * address, a WebFinger answer): `NetFacade.scrape`, so it never carries the
 * user's token or cookies, and only to a host on the public internet — a
 * vandalised entry must not make the browser call devices in the home network.
 */
export async function fetchRemote(net: NetFacade, req: NetRequest): Promise<NetResponse> {
  const host = new URL(req.url).hostname;
  if (!isPublicHost(host, getConfig().discovery.privateHostSuffixes)) {
    throw new AppError(`not a public host: ${host}`, "rejected");
  }
  return net.scrape(req);
}

/**
 * The JSON body of a `fetchRemote` answer, read up to the request's `maxBytes`
 * (a longer one is cut and so fails to parse). Throws when it isn't JSON.
 */
export async function remoteJson<T>(res: NetResponse): Promise<T> {
  return JSON.parse(await res.text()) as T;
}
