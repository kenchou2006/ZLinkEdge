import { NextRequest, NextResponse } from "next/server";
import { neon } from "@neondatabase/serverless";
import { GA4Client, createGAClient } from "./ga4";
import { notFoundHtml } from "./notFound";

const TABLE_NAME = "shortener_link";
const CODE_COLUMN = "short_code";
const URL_COLUMN = "original_url";
const DEFAULT_CACHE_PREFIX = ":shortener:url:";
const DEFAULT_CACHE_VERSION = "0";
const SAFE_IDENT = /^[a-zA-Z0-9_]+$/;

type Config = {
  cacheKeyPrefix: string;
  cacheVersion: string;
  cachePersistent: boolean;
  cacheTTLSeconds: number;
  gaMeasurementId: string;
  gaApiSecret: string;
  gaTimeoutMs: number;
  gaAsync: boolean;
};

type LinkCacheValue = {
  url: string;
  id: number;
  cachedAt: number;
};

type CacheClient = {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string, ttlSeconds?: number) => Promise<void>;
};

type ResolverDeps = {
  req: NextRequest;
  code: string;
  kv: CacheClient | null;
  cfg: Config;
  gaClient: GA4Client | null;
  sql: NeonClient | null;
};

type NeonClient = ReturnType<typeof neon>;

const config = loadConfigFromEnv();
const effectiveCacheKeyPrefix = computeCacheKeyPrefix(
  config.cacheKeyPrefix,
  config.cacheVersion,
);
let kvPromise: Promise<CacheClient | null> | null = null;
let gaClientCache: GA4Client | null = null;
let sqlPromise: Promise<NeonClient | null> | null = null;

export async function handleRoot(req: NextRequest) {
  return handleResolve({
    req,
    code: "@root",
    kv: await getKV(),
    cfg: config,
    gaClient: getGAClient(),
    sql: await getSql(),
  });
}

export async function handleCode(req: NextRequest, code: string) {
  const derived = code || req.nextUrl.pathname.replace(/^\//, "");
  const normalized = decodeURIComponent(derived);
  if (!normalized) {
    return NextResponse.json({ error: "code required" }, { status: 400 });
  }
  return handleResolve({
    req,
    code: normalized,
    kv: await getKV(),
    cfg: config,
    gaClient: getGAClient(),
    sql: await getSql(),
  });
}

function loadConfigFromEnv(): Config {
  const cacheKeyPrefix = DEFAULT_CACHE_PREFIX;
  const cacheVersion = process.env.CACHE_VERSION?.trim() || DEFAULT_CACHE_VERSION;
  const cacheTTLInput =
    process.env.CACHE_TTL?.trim() || process.env.CACHE_TTL_SECONDS?.trim() || "";
  const parsedTTL = cacheTTLInput ? Number(cacheTTLInput) : NaN;
  const cachePersistent = Number.isNaN(parsedTTL) || parsedTTL < 0;
  const cacheTTLSeconds = cachePersistent ? 0 : parsedTTL;

  const gaMeasurementId = process.env.GA_MEASUREMENT_ID?.trim() || "";
  const gaApiSecret = process.env.GA_API_SECRET?.trim() || "";
  const gaTimeoutEnv = process.env.GA4_TIMEOUT?.trim();
  const gaTimeoutMs = gaTimeoutEnv ? Number(gaTimeoutEnv) * 1000 : 3000;
  const gaAsyncEnv = process.env.GA4_ASYNC?.trim();
  const gaAsync = gaAsyncEnv ? gaAsyncEnv.toLowerCase() !== "false" : true;

  return {
    cacheKeyPrefix,
    cacheVersion,
    cachePersistent,
    cacheTTLSeconds,
    gaMeasurementId,
    gaApiSecret,
    gaTimeoutMs,
    gaAsync,
  };
}

function computeCacheKeyPrefix(prefix: string, version: string) {
  if (version) {
    const trimmed = prefix.replace(/^:+|:+$/g, "");
    return trimmed ? `:${version}:${trimmed}:` : `:${version}:`;
  }
  if (prefix) {
    return prefix.endsWith(":") ? prefix : `${prefix}:`;
  }
  return "link:";
}

async function getKV(): Promise<CacheClient | null> {
  if (kvPromise) return kvPromise;
  kvPromise = (async () => {
    const base = process.env.KV_REST_API_URL?.trim();
    const token = process.env.KV_REST_API_TOKEN?.trim();
    if (!base) return null;

    const isUpstash = base.includes("upstash.io");
    const upstashUrl = base.replace(/\/$/, "");
    const upstashToken = token || process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

    if (isUpstash) {
      if (!upstashToken) {
        return null;
      }
      const headers = { Authorization: `Bearer ${upstashToken}` };
      const client: CacheClient = {
        async get(key: string) {
          const res = await fetch(`${upstashUrl}/get/${encodeURIComponent(key)}`, {
            method: "POST",
            headers,
          });
          if (res.status === 404) return null;
          if (!res.ok) {
            return null;
          }
          const data = (await res.json().catch(() => null)) as { result?: string | null } | null;
          return data?.result ?? null;
        },
        async set(key: string, value: string, ttlSeconds?: number) {
          const path = ttlSeconds && ttlSeconds > 0
            ? `${upstashUrl}/set/${encodeURIComponent(key)}/${encodeURIComponent(value)}/EX/${ttlSeconds}`
            : `${upstashUrl}/set/${encodeURIComponent(key)}/${encodeURIComponent(value)}`;
          await fetch(path, { method: "POST", headers });
        },
      };
      return client;
    }

    const normalized = base.endsWith("/") ? base.slice(0, -1) : base;
    const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    const client: CacheClient = {
      async get(key: string) {
        const res = await fetch(`${normalized}/values/${encodeURIComponent(key)}`, { headers });
        if (res.status === 404) return null;
        if (!res.ok) {
          return null;
        }
        return await res.text();
      },
      async set(key: string, value: string, ttlSeconds?: number) {
        const url = new URL(`${normalized}/values/${encodeURIComponent(key)}`);
        if (ttlSeconds && ttlSeconds > 0) {
          url.searchParams.set("expiration_ttl", String(ttlSeconds));
        }
        await fetch(url.toString(), {
          method: "PUT",
          headers: { ...headers, "Content-Type": "text/plain" },
          body: value,
        });
      },
    };
    return client;
  })();
  return kvPromise;
}

function getGAClient() {
  if (gaClientCache) return gaClientCache;
  gaClientCache = createGAClient({
    measurementId: config.gaMeasurementId,
    apiSecret: config.gaApiSecret,
    timeoutMs: config.gaTimeoutMs,
    asyncSend: config.gaAsync,
  });
  return gaClientCache;
}

async function getSql(): Promise<NeonClient | null> {
  if (sqlPromise) return sqlPromise;
  sqlPromise = (async () => {
    const conn = process.env.NEON_DATABASE_URL || process.env.POSTGRES_URL || process.env.DATABASE_URL;
    if (!conn) {
      console.error("db init failed: no connection string (NEON_DATABASE_URL/POSTGRES_URL/DATABASE_URL)");
      return null;
    }
    try {
      return neon(conn);
    } catch (err) {
      console.error("db init failed", err);
      return null;
    }
  })();
  return sqlPromise;
}

async function handleResolve(deps: ResolverDeps) {
  const { req, code, kv, cfg, gaClient, sql } = deps;
  const variants = getCacheKeyVariants(code);

  if (kv) {
    for (const key of variants) {
      try {
        const raw = await kv.get(key);
        if (!raw) continue;
        const cached = safeParseCache(raw);
        if (!cached) continue;
        if (!cfg.cachePersistent && cfg.cacheTTLSeconds > 0) {
          await kv.set(key, raw, cfg.cacheTTLSeconds);
        }
        if (gaClient) {
          await gaClient.sendEvent(req, cached.url, fullShortURL(req));
        }
        return NextResponse.redirect(cached.url, 302);
      } catch (err) {
        console.error(`cache get failed for ${key}`, err);
      }
    }
  }

  const row = await fetchOriginal(sql, code);
  if (row.status === "notfound") {
    return render404();
  }
  if (row.status === "error") {
    return NextResponse.json({ error: "internal" }, { status: 500 });
  }

  if (kv) {
    try {
      const payload: LinkCacheValue = {
        url: row.url,
        id: row.id,
        cachedAt: Date.now() / 1000,
      };
      const serialized = JSON.stringify(payload);
      const targetKey = variants[0];
      await kv.set(targetKey, serialized, cfg.cachePersistent ? undefined : cfg.cacheTTLSeconds);
    } catch (err) {
      console.error(`cache set failed for ${variants[0]}`, err);
    }
  }

  if (gaClient) {
    await gaClient.sendEvent(req, row.url, fullShortURL(req));
  }

  return NextResponse.redirect(row.url, 302);
}

function getCacheKeyVariants(code: string) {
  const variants: string[] = [];
  const add = (k: string) => {
    if (!k || variants.includes(k)) return;
    variants.push(k);
  };
  add(linkCacheKey(code));
  add(linkCacheKey(encodeURIComponent(code)));
  const noAt = code.startsWith("@") ? code.slice(1) : code;
  if (noAt !== code) {
    add(linkCacheKey(noAt));
    add(linkCacheKey(encodeURIComponent(noAt)));
  }
  return variants;
}

function linkCacheKey(code: string) {
  return `${effectiveCacheKeyPrefix}${code}`;
}

function safeParseCache(raw: string): LinkCacheValue | null {
  try {
    const parsed = JSON.parse(raw) as LinkCacheValue;
    if (!parsed || typeof parsed.url !== "string") return null;
    return parsed;
  } catch (err) {
    console.error("cache unmarshal failed", err);
    return null;
  }
}

function render404() {
  return new NextResponse(notFoundHtml, {
    status: 404,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function fullShortURL(req: NextRequest) {
  return req.nextUrl.pathname || "/";
}

type QueryRow = { id: unknown; url: unknown };

function normalizeRows(res: unknown): QueryRow[] {
  if (Array.isArray(res)) {
    return res as QueryRow[];
  }
  if (res && typeof res === "object" && "rows" in res) {
    const rowsVal = (res as { rows?: unknown }).rows;
    if (Array.isArray(rowsVal)) {
      return rowsVal as QueryRow[];
    }
  }
  return [];
}

async function fetchOriginal(sqlClient: NeonClient | null, code: string) {
  if (!sqlClient) return { status: "error" as const };
  if (!SAFE_IDENT.test(TABLE_NAME) || !SAFE_IDENT.test(CODE_COLUMN) || !SAFE_IDENT.test(URL_COLUMN)) {
    return { status: "error" as const };
  }
  try {
    const res = await sqlClient`SELECT id, original_url as url FROM shortener_link WHERE short_code = ${code} LIMIT 1`;
    const rows = normalizeRows(res);
    console.info("db query", { code, rows: rows.length });
    if (!rows || rows.length === 0) {
      return { status: "notfound" as const };
    }
    const row = rows[0] as { id: unknown; url: unknown };
    if (typeof row.url !== "string") {
      return { status: "error" as const };
    }
    return { status: "ok" as const, id: Number(row.id), url: row.url };
  } catch (err) {
    console.error("db query failed", err);
    return { status: "error" as const };
  }
}
