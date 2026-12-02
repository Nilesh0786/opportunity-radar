export class TinyFishError extends Error {
  status?: number;
  friendlyMessage: string;

  constructor(friendlyMessage: string, status?: number, rawMessage?: string) {
    super(rawMessage || friendlyMessage);
    this.name = "TinyFishError";
    this.status = status;
    this.friendlyMessage = friendlyMessage;
  }
}

export function mapTinyFishStatusToFriendly(status?: number): string {
  if (status === 401 || status === 403) return "Your API key looks wrong";
  if (status === 429) return "Too many requests, wait a minute";
  if (status === 402) return "Daily free limit reached";
  return "Couldn't reach TinyFish";
}

export interface TinyFishSearchResult {
  position?: number;
  title: string;
  snippet: string;
  url: string;
  site_name?: string;
  date?: string;
}

export interface TinyFishSearchResponse {
  query?: string;
  results: TinyFishSearchResult[];
  total_results?: number;
  page?: number;
}

export interface TinyFishFetchPage {
  url: string;
  final_url?: string;
  title?: string;
  text: string;
}

export interface TinyFishFetchError {
  url: string;
  error?: string;
  message?: string;
}

export interface TinyFishFetchResponse {
  results: TinyFishFetchPage[];
  errors?: TinyFishFetchError[];
}

// Simple concurrency limiter (max 4 parallel TinyFish calls)
function createConcurrencyLimiter(maxConcurrent: number) {
  let active = 0;
  const queue: Array<() => void> = [];

  return async function runLimited<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = queue.shift();
      if (next) next();
    }
  };
}

const tinyFishLimiter = createConcurrencyLimiter(4);

// 30-minute in-memory cache for fetched pages (key = URL)
const FETCH_CACHE_TTL_MS = 30 * 60 * 1000;
const fetchCache = new Map<
  string,
  { page: TinyFishFetchPage | null; expiresAt: number }
>();

let loggedFirstSearchResponse = false;

function getTinyFishApiKey(): string {
  const key = process.env.TINYFISH_API_KEY?.trim();
  if (!key) {
    throw new TinyFishError("Your API key looks wrong", 401, "Missing TINYFISH_API_KEY");
  }
  return key;
}

async function fetchWithTimeoutAndRetry(
  input: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const attempt = async (): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(input, { ...init, signal: controller.signal });
    } catch (err) {
      throw new TinyFishError(
        "Couldn't reach TinyFish",
        undefined,
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await attempt();
  for (let retry = 0; retry < 2 && res.status === 429; retry++) {
    const bodyClone = await res.clone().text().catch(() => "");
    if (bodyClone.includes("free_allowance_exhausted")) {
      throw new TinyFishError("Daily free limit reached", 402, bodyClone);
    }
    const waitMs = 3000 * (retry + 1);
    console.warn(`[TinyFish] 429 rate limited; retrying in ${waitMs / 1000}s...`);
    await new Promise((r) => setTimeout(r, waitMs));
    res = await attempt();
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    console.error(`[TinyFish] HTTP ${res.status}: ${bodyText.slice(0, 300)}`);
    throw new TinyFishError(
      mapTinyFishStatusToFriendly(res.status),
      res.status,
      `HTTP ${res.status}: ${bodyText}`
    );
  }

  return res;
}

export interface SearchParams {
  query: string;
  location?: string;
  language?: string;
  after_date?: string;
  include_domains?: string[];
  exclude_domains?: string[];
}

export async function searchTinyFish(
  params: SearchParams
): Promise<TinyFishSearchResponse> {
  const apiKey = getTinyFishApiKey();
  const url = new URL("https://api.search.tinyfish.ai");
  url.searchParams.set("query", params.query);
  url.searchParams.set("location", params.location ?? "IN");
  url.searchParams.set("language", params.language ?? "en");
  if (params.after_date) {
    url.searchParams.set("after_date", params.after_date);
  }
  if (params.include_domains && params.include_domains.length > 0) {
    url.searchParams.set("include_domains", params.include_domains.join(","));
  }
  if (params.exclude_domains && params.exclude_domains.length > 0) {
    url.searchParams.set("exclude_domains", params.exclude_domains.join(","));
  }

  return tinyFishLimiter(async () => {
    const res = await fetchWithTimeoutAndRetry(
      url.toString(),
      {
        method: "GET",
        headers: {
          "X-API-Key": apiKey,
        },
      },
      15_000
    );

    const data = (await res.json()) as TinyFishSearchResponse;
    if (!loggedFirstSearchResponse) {
      loggedFirstSearchResponse = true;
      console.log(
        "[TinyFish] Raw first search response:",
        JSON.stringify(data).slice(0, 2000)
      );
    }
    return {
      ...data,
      results: Array.isArray(data.results) ? data.results : [],
    };
  });
}

export async function fetchTinyFishBatch(
  urls: string[],
  options?: { skipCache?: boolean }
): Promise<{
  pages: Map<string, TinyFishFetchPage>;
  failed: Set<string>;
}> {
  const apiKey = getTinyFishApiKey();
  const now = Date.now();
  const pages = new Map<string, TinyFishFetchPage>();
  const failed = new Set<string>();
  const urlsToFetch: string[] = [];

  for (const url of urls) {
    if (!options?.skipCache) {
      const cached = fetchCache.get(url);
      if (cached && cached.expiresAt > now) {
        if (cached.page) {
          pages.set(url, cached.page);
        } else {
          failed.add(url);
        }
        continue;
      }
    }
    urlsToFetch.push(url);
  }

  // Batch in chunks of max 10 URLs
  const chunks: string[][] = [];
  for (let i = 0; i < urlsToFetch.length; i += 10) {
    chunks.push(urlsToFetch.slice(i, i + 10));
  }

  await Promise.all(
    chunks.map((chunk) =>
      tinyFishLimiter(async () => {
        const res = await fetchWithTimeoutAndRetry(
          "https://api.fetch.tinyfish.ai",
          {
            method: "POST",
            headers: {
              "X-API-Key": apiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ urls: chunk }),
          },
          150_000
        );

        const data = (await res.json()) as TinyFishFetchResponse;
        const returnedUrls = new Set<string>();

        for (const page of data.results ?? []) {
          const keyUrl = page.url;
          returnedUrls.add(keyUrl);
          const normalized: TinyFishFetchPage = {
            url: keyUrl,
            final_url: page.final_url,
            title: page.title,
            text: page.text ?? "",
          };
          pages.set(keyUrl, normalized);
          fetchCache.set(keyUrl, {
            page: normalized,
            expiresAt: Date.now() + FETCH_CACHE_TTL_MS,
          });
        }

        for (const err of data.errors ?? []) {
          if (err?.url) {
            failed.add(err.url);
            returnedUrls.add(err.url);
            fetchCache.set(err.url, {
              page: null,
              expiresAt: Date.now() + FETCH_CACHE_TTL_MS,
            });
          }
        }

        // Any requested URL missing from both results and errors
        for (const reqUrl of chunk) {
          if (!returnedUrls.has(reqUrl)) {
            failed.add(reqUrl);
          }
        }
      })
    )
  );

  return { pages, failed };
}
