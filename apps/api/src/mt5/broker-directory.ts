import { Injectable, Logger } from "@nestjs/common";
import type { Mt5Broker, Mt5BrokerListResponse, Mt5Server } from "@veytrix/shared";

/**
 * External broker search. Veytrix keeps no bundled broker or server list.
 * On a search it reads live broker directories, filters by broker name, prop
 * firm name or server name, and returns the matching brokers with their MT5
 * servers. Results are cached briefly so typing does not refetch on each key.
 */

const MTPRIDGE_SOURCE = "mtbridge.in";
const MTPRIDGE_URL = "https://mtbridge.in/brokers";
const TRADEVPS_SOURCE = "TradeVPS";
const TRADEVPS_URL = "https://broker-servers.apis.tradevps.net/";

const CACHE_MS = 30 * 60_000;
const FAILURE_CACHE_MS = 60_000;
const FETCH_TIMEOUT_MS = 12_000;
const MAX_RESULTS = 20;

type DirectoryBroker = Mt5Broker & { source: string };

type DirectoryCache = {
  at: number;
  brokers: DirectoryBroker[];
  sources: string[];
  totalServers: number;
  failed: boolean;
};

function decodeHtml(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&#x27;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) =>
      Number.isFinite(Number(code)) ? String.fromCharCode(Number(code)) : "",
    );
}

function cleanText(value: string): string {
  return decodeHtml(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function serverType(name: string): Mt5Server["type"] {
  return /(demo|trial|test|contest|sim|practice)/i.test(name) ? "demo" : "real";
}

function sortServers(servers: Mt5Server[]): Mt5Server[] {
  return [...servers].sort((a, b) => {
    if (a.type !== b.type) return a.type === "real" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

function normaliseName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { Accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

/** Parse the mtbridge.in broker directory page: broker name + server chips. */
function parseMtbridge(html: string): DirectoryBroker[] {
  const out: DirectoryBroker[] = [];
  const itemRegex = /<li\s+data-broker[\s\S]*?<\/li>/g;
  for (const match of html.matchAll(itemRegex)) {
    const item = match[0];
    const nameMatch = item.match(/<span[^>]*class="[^"]*broker-name[^"]*"[^>]*>([\s\S]*?)<\/span>/);
    const name = nameMatch ? cleanText(nameMatch[1]) : "";
    if (!name) continue;
    const servers: Mt5Server[] = [];
    const seen = new Set<string>();
    for (const chip of item.matchAll(/<span[^>]*class="[^"]*server-chip[^"]*"[^>]*>([\s\S]*?)<\/span>/g)) {
      const serverName = cleanText(chip[1]);
      const key = serverName.toLowerCase();
      if (!serverName || seen.has(key)) continue;
      seen.add(key);
      servers.push({ name: serverName, type: serverType(serverName) });
    }
    out.push({
      id: slug(name),
      name,
      servers: sortServers(servers),
      source: MTPRIDGE_SOURCE,
    });
  }
  return out;
}

/** Read the TradeVPS broker-server API (JSON: brokers[] with name, website, servers[]). */
function parseTradevps(payload: unknown): DirectoryBroker[] {
  if (typeof payload !== "object" || payload === null) return [];
  const rows = (payload as { brokers?: unknown }).brokers;
  if (!Array.isArray(rows)) return [];
  const out: DirectoryBroker[] = [];
  for (const raw of rows) {
    if (typeof raw !== "object" || raw === null) continue;
    const row = raw as Record<string, unknown>;
    const name = typeof row.name === "string" ? cleanText(row.name) : "";
    if (!name) continue;
    const website = typeof row.website === "string" ? row.website.trim() : undefined;
    const servers: Mt5Server[] = [];
    const seen = new Set<string>();
    const rawServers = Array.isArray(row.servers) ? row.servers : [];
    for (const item of rawServers) {
      if (typeof item !== "object" || item === null) continue;
      const server = item as Record<string, unknown>;
      const serverName = typeof server.name === "string" ? cleanText(server.name) : "";
      const key = serverName.toLowerCase();
      if (!serverName || seen.has(key)) continue;
      seen.add(key);
      servers.push({
        name: serverName,
        type: server.type === "demo" ? "demo" : serverType(serverName),
      });
    }
    out.push({
      id: slug(name),
      name,
      servers: sortServers(servers),
      website: website?.startsWith("http") ? website : undefined,
      source: TRADEVPS_SOURCE,
    });
  }
  return out;
}

@Injectable()
export class BrokerDirectoryService {
  private readonly logger = new Logger(BrokerDirectoryService.name);
  private cache: DirectoryCache | null = null;
  private inflight: Promise<DirectoryCache> | null = null;

  private async load(): Promise<DirectoryCache> {
    const now = Date.now();
    if (this.cache) {
      const maxAge = this.cache.failed ? FAILURE_CACHE_MS : CACHE_MS;
      if (now - this.cache.at < maxAge) return this.cache;
    }
    if (this.inflight) return this.inflight;

    this.inflight = (async () => {
      const [mtbridge, tradevps] = await Promise.allSettled([
        fetchText(MTPRIDGE_URL).then(parseMtbridge),
        fetchText(TRADEVPS_URL)
          .then((text) => JSON.parse(text) as unknown)
          .then(parseTradevps),
      ]);

      const byName = new Map<string, DirectoryBroker>();
      const sources: string[] = [];
      const add = (brokers: DirectoryBroker[]) => {
        for (const broker of brokers) {
          const key = normaliseName(broker.name);
          if (!key) continue;
          const existing = byName.get(key);
          if (!existing) {
            byName.set(key, { ...broker, servers: [...broker.servers] });
            continue;
          }
          const names = new Set(existing.servers.map((server) => server.name.toLowerCase()));
          for (const server of broker.servers) {
            if (!names.has(server.name.toLowerCase())) {
              existing.servers.push(server);
              names.add(server.name.toLowerCase());
            }
          }
          existing.servers = sortServers(existing.servers);
          if (!existing.website && broker.website) existing.website = broker.website;
        }
      };

      if (mtbridge.status === "fulfilled") {
        add(mtbridge.value);
        if (mtbridge.value.length) sources.push(MTPRIDGE_SOURCE);
      } else {
        this.logger.warn(
          `Broker directory ${MTPRIDGE_SOURCE} failed: ${String(mtbridge.reason)}`,
        );
      }
      if (tradevps.status === "fulfilled") {
        add(tradevps.value);
        if (tradevps.value.length) sources.push(TRADEVPS_SOURCE);
      } else {
        this.logger.warn(
          `Broker directory ${TRADEVPS_SOURCE} failed: ${String(tradevps.reason)}`,
        );
      }

      const brokers = [...byName.values()];
      const result: DirectoryCache = {
        at: Date.now(),
        brokers,
        sources,
        totalServers: brokers.reduce((sum, broker) => sum + broker.servers.length, 0),
        failed: brokers.length === 0,
      };
      // Keep an older good cache when every source fails.
      if (result.failed && this.cache && !this.cache.failed && this.cache.brokers.length) {
        this.cache = { ...this.cache, at: Date.now(), failed: true };
        return this.cache;
      }
      this.cache = result;
      if (!result.failed) {
        this.logger.log(
          `Broker directory loaded: ${brokers.length} brokers, ${result.totalServers} servers from ${sources.join(" + ")}`,
        );
      }
      return result;
    })();

    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  private score(broker: DirectoryBroker, query: string): number | null {
    const name = broker.name.toLowerCase();
    const title = normaliseName(broker.name);
    const q = query.toLowerCase().trim();
    let best: number | null = null;

    if (name === q || title === q) best = 0;
    else if (name.startsWith(q) || title.startsWith(q)) best = 1;
    else if (name.includes(q) || title.includes(q)) best = 2;

    if (best === null) {
      const words = q.split(/\s+/).filter(Boolean);
      if (words.length > 1 && words.every((word) => title.includes(word))) best = 3;
    }
    if (best === null && broker.servers.some((server) => server.name.toLowerCase().includes(q))) {
      best = 4;
    }
    if (best === null) {
      const domain = (broker.website ?? "")
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/^www\./, "")
        .split("/")[0];
      if (domain && domain.includes(q.replace(/\s+/g, ""))) best = 5;
    }
    return best;
  }

  /** Search external broker directories by broker, prop firm or server name. */
  async search(query?: string): Promise<Mt5BrokerListResponse> {
    const q = (query ?? "").trim();
    if (q.length < 2) {
      return {
        brokers: [],
        totalServers: 0,
        totalBrokers: 0,
        message: "Type at least 2 letters of your broker or prop firm name.",
      };
    }

    const directory = await this.load();
    if (!directory.brokers.length) {
      return {
        brokers: [],
        totalServers: 0,
        totalBrokers: 0,
        message:
          "The external broker search is offline now. Type the MT5 server name and your login to continue.",
      };
    }

    const ranked = directory.brokers
      .map((broker) => ({ broker, score: this.score(broker, q) }))
      .filter((item): item is { broker: DirectoryBroker; score: number } => item.score !== null)
      .sort((a, b) => {
        if (a.score !== b.score) return a.score - b.score;
        if (a.broker.servers.length !== b.broker.servers.length) {
          return b.broker.servers.length - a.broker.servers.length;
        }
        return a.broker.name.localeCompare(b.broker.name);
      })
      .slice(0, MAX_RESULTS);

    const brokers: Mt5Broker[] = ranked.map(({ broker }) => ({
      id: broker.id,
      name: broker.name,
      servers: broker.servers,
      website: broker.website,
      source: broker.source,
    }));

    return {
      brokers,
      totalServers: directory.totalServers,
      totalBrokers: directory.brokers.length,
      source: directory.sources.join(" + "),
      message: brokers.length
        ? undefined
        : "No broker matched. Check the spelling or type the MT5 server name directly.",
    };
  }
}
