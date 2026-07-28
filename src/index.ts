import { DurableObject } from "cloudflare:workers";
import { createStatus, type StatusData } from "./status";

const POSTS_URL = "https://jser.info/posts.json";
const ITEMS_URL = "https://jser.info/source-data/items.json";
const STORAGE_KEY = "status:v1";
const REFRESH_INTERVAL_MS = 2 * 60 * 1000;
const RETRY_INTERVAL_MS = 60 * 1000;
const MAX_STALE_MS = 24 * 60 * 60 * 1000;
const INTERNAL_FRESH_UNTIL = "x-status-fresh-until";
const INTERNAL_DATA_UPDATED_AT = "x-status-data-updated-at";
const INTERNAL_REFRESH_STATE = "x-status-refresh-state";

type SourceVersions = {
  posts: string | null;
  items: string | null;
};

type CacheEntry = {
  version: 1;
  data: StatusData;
  validatedAt: number;
  dataUpdatedAt: number;
  nextRefreshAt: number;
  sourceVersions: SourceVersions;
  lastErrorAt?: number;
};

export type StatusResult = {
  entry: CacheEntry;
  state: "hit" | "validated" | "updated" | "stale";
};

type SourceResponse<T> = {
  data: T;
  version: string | null;
};

type JSerStatArguments = Parameters<typeof createStatus>;

function sourceVersion(response: Response): string | null {
  return response.headers.get("etag") ?? response.headers.get("last-modified");
}

async function fetchSourceVersion(url: string): Promise<string | null> {
  const response = await fetch(url, {
    method: "HEAD",
    headers: {
      "cache-control": "no-cache",
    },
  });

  if (!response.ok) {
    throw new Error(`更新確認に失敗しました: ${url} (${response.status})`);
  }

  return sourceVersion(response);
}

async function fetchSource<T>(url: string): Promise<SourceResponse<T>> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "cache-control": "no-cache",
    },
  });

  if (!response.ok) {
    throw new Error(`データ取得に失敗しました: ${url} (${response.status})`);
  }

  return {
    data: (await response.json()) as T,
    version: sourceVersion(response),
  };
}

function versionsMatch(
  current: SourceVersions,
  previous: SourceVersions,
): boolean {
  return (
    current.posts !== null &&
    current.items !== null &&
    current.posts === previous.posts &&
    current.items === previous.items
  );
}

export interface Env {
  STATUS_REFRESHER: DurableObjectNamespace<StatusRefresher>;
}

export class StatusRefresher extends DurableObject<Env> {
  private cachedEntry: CacheEntry | undefined;
  private refreshPromise: Promise<StatusResult> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.cachedEntry = await ctx.storage.get<CacheEntry>(STORAGE_KEY);
    });
  }

  async getStatus(): Promise<StatusResult> {
    const now = Date.now();
    if (this.cachedEntry && now < this.cachedEntry.nextRefreshAt) {
      return { entry: this.cachedEntry, state: "hit" };
    }

    if (!this.refreshPromise) {
      this.refreshPromise = this.refresh().finally(() => {
        this.refreshPromise = undefined;
      });
    }

    return this.refreshPromise;
  }

  private async refresh(): Promise<StatusResult> {
    const now = Date.now();

    try {
      if (this.cachedEntry) {
        const [posts, items] = await Promise.all([
          fetchSourceVersion(POSTS_URL),
          fetchSourceVersion(ITEMS_URL),
        ]);
        const sourceVersions = { posts, items };

        if (versionsMatch(sourceVersions, this.cachedEntry.sourceVersions)) {
          const entry: CacheEntry = {
            ...this.cachedEntry,
            validatedAt: now,
            nextRefreshAt: now + REFRESH_INTERVAL_MS,
            sourceVersions,
            lastErrorAt: undefined,
          };
          await this.save(entry);
          return { entry, state: "validated" };
        }
      }

      const [posts, items] = await Promise.all([
        fetchSource<JSerStatArguments[1]>(POSTS_URL),
        fetchSource<JSerStatArguments[0]>(ITEMS_URL),
      ]);
      const entry: CacheEntry = {
        version: 1,
        data: createStatus(items.data, posts.data),
        validatedAt: now,
        dataUpdatedAt: now,
        nextRefreshAt: now + REFRESH_INTERVAL_MS,
        sourceVersions: {
          posts: posts.version,
          items: items.version,
        },
      };
      await this.save(entry);
      return { entry, state: "updated" };
    } catch (error) {
      if (
        this.cachedEntry &&
        now - this.cachedEntry.validatedAt <= MAX_STALE_MS
      ) {
        const entry: CacheEntry = {
          ...this.cachedEntry,
          nextRefreshAt: now + RETRY_INTERVAL_MS,
          lastErrorAt: now,
        };
        await this.save(entry);
        console.error("JSer.infoのステータス更新に失敗しました", error);
        return { entry, state: "stale" };
      }

      throw error;
    }
  }

  private async save(entry: CacheEntry): Promise<void> {
    await this.ctx.storage.put(STORAGE_KEY, entry);
    this.cachedEntry = entry;
  }
}

function cacheKey(request: Request): Request {
  const url = new URL(request.url);
  url.pathname = "/";
  url.search = "";
  return new Request(url, { method: "GET" });
}

function storedResponse(result: StatusResult): Response {
  const remainingStaleSeconds = Math.max(
    1,
    Math.ceil(
      (result.entry.validatedAt + MAX_STALE_MS - Date.now()) / 1000,
    ),
  );
  return new Response(JSON.stringify(result.entry.data, null, 4), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": `public, max-age=${remainingStaleSeconds}`,
      [INTERNAL_FRESH_UNTIL]: String(result.entry.nextRefreshAt),
      [INTERNAL_DATA_UPDATED_AT]: String(result.entry.dataUpdatedAt),
      [INTERNAL_REFRESH_STATE]: result.state,
    },
  });
}

function publicResponse(
  response: Response,
  method: string,
  cacheState: "HIT" | "STALE" | "MISS",
): Response {
  const headers = new Headers(response.headers);
  const dataUpdatedAt = Number(headers.get(INTERNAL_DATA_UPDATED_AT));
  const refreshState = headers.get(INTERNAL_REFRESH_STATE);
  headers.delete(INTERNAL_FRESH_UNTIL);
  headers.delete(INTERNAL_DATA_UPDATED_AT);
  headers.delete(INTERNAL_REFRESH_STATE);
  headers.set(
    "cache-control",
    "public, max-age=120, stale-while-revalidate=3600, stale-if-error=86400",
  );
  headers.set("access-control-allow-origin", "*");
  headers.set("access-control-allow-methods", "GET, HEAD, OPTIONS");
  headers.set("x-status-cache", cacheState);
  if (refreshState) {
    headers.set("x-status-refresh", refreshState);
  }
  if (Number.isFinite(dataUpdatedAt)) {
    headers.set("last-modified", new Date(dataUpdatedAt).toUTCString());
  }

  return new Response(method === "HEAD" ? null : response.body, {
    status: response.status,
    headers,
  });
}

async function refreshWorkerCache(
  cache: Cache,
  key: Request,
  env: Env,
): Promise<Response> {
  const result = await env.STATUS_REFRESHER.getByName("global").getStatus();
  const response = storedResponse(result);
  await cache.put(key, response.clone());
  return response;
}

function errorResponse(error: unknown): Response {
  console.error("ステータスAPIの応答に失敗しました", error);
  return new Response(
    JSON.stringify({ error: "Status is temporarily unavailable" }),
    {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "access-control-allow-origin": "*",
      },
    },
  );
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname !== "/") {
      return new Response("Not Found", { status: 404 });
    }

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, HEAD, OPTIONS",
          "access-control-max-age": "86400",
        },
      });
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { allow: "GET, HEAD, OPTIONS" },
      });
    }

    const cache = caches.default;
    const key = cacheKey(request);
    const cached = await cache.match(key);

    if (cached) {
      const freshUntil = Number(cached.headers.get(INTERNAL_FRESH_UNTIL));
      if (Number.isFinite(freshUntil) && Date.now() < freshUntil) {
        return publicResponse(cached, request.method, "HIT");
      }

      ctx.waitUntil(
        refreshWorkerCache(cache, key, env).catch((error) => {
          console.error("Worker Cacheの更新に失敗しました", error);
        }),
      );
      return publicResponse(cached, request.method, "STALE");
    }

    try {
      const response = await refreshWorkerCache(cache, key, env);
      return publicResponse(response, request.method, "MISS");
    } catch (error) {
      return errorResponse(error);
    }
  },
} satisfies ExportedHandler<Env>;
