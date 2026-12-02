import {
  OPPORTUNITY_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
} from "@/config/sources";
import {
  extractAndMatchOpportunities,
  GeminiError,
  triageSearchResults,
  understandUser,
} from "@/lib/gemini";
import {
  extractDomain,
  findSourceForUrl,
  getDaysAgoIsoDate,
  getTodayIsoDate,
  slugifyKeyword,
  validateAndRankOpportunities,
} from "@/lib/radar-utils";
import {
  fetchTinyFishBatch,
  searchTinyFish,
  TinyFishError,
  type TinyFishFetchPage,
  type TinyFishSearchResult,
} from "@/lib/tinyfish";
import type {
  Opportunity,
  RadarSSEEvent,
  SourceStatusEntry,
  SourceStatusValue,
} from "@/lib/types";

const OPEN_WEB_EXCLUDE_DOMAINS = [
  "instagram.com",
  "facebook.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "youtube.com",
  "reddit.com",
  "pinterest.com",
  "quora.com",
  "medium.com",
];

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let index = 0;

  async function next() {
    while (index < items.length) {
      const current = index++;
      results[current] = await worker(items[current]);
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => next()
  );
  await Promise.all(workers);
  return results;
}

export async function POST(request: Request) {
  let body: {
    lookingFor?: string;
    profile?: string;
    categories?: string[];
  };

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const lookingFor = (body.lookingFor ?? "").trim();
  const profile = (body.profile ?? "").trim();

  if (!lookingFor && !profile) {
    return Response.json(
      { error: "Please tell us what you're looking for or a bit about yourself." },
      { status: 400 }
    );
  }

  const validCategorySet = new Set<string>(OPPORTUNITY_CATEGORIES);
  const selectedCategories: OpportunityCategory[] = Array.isArray(body.categories)
    ? body.categories.filter((c): c is OpportunityCategory =>
        validCategorySet.has(c)
      )
    : [];

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: RadarSSEEvent) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
          );
        } catch {
          // Stream closed by client
        }
      };

      try {
        const todayIso = getTodayIsoDate();
        const afterDate = getDaysAgoIsoDate(60);

        // STEP 1 - UNDERSTAND (Gemini)
        send({
          type: "step",
          step: "understanding",
          message: "Understanding your profile and goals...",
        });

        const understood = await understandUser({
          lookingFor,
          profile,
          selectedCategories,
          todayIso,
        });

        console.log("[Radar][Step 1] Understood:", {
          categories: understood.categories,
          keywords: understood.keywords,
          level: understood.level,
          location_preference: understood.location_preference,
          search_queries: understood.search_queries,
        });

        send({ type: "understood", data: understood });

        // STEP 2 - GATHER (A: keyword search, B: source listing pages in parallel)
        send({
          type: "step",
          step: "searching",
          message: "Searching trusted sites...",
        });

        const activeSources = TRUSTED_SOURCES.filter((s) =>
          understood.categories.includes(s.category)
        );
        const includeDomains = Array.from(
          new Set(activeSources.map((s) => s.domain))
        );

        const internshalaKeywordUrls: string[] = [];
        if (understood.categories.includes("Internships")) {
          for (const kw of understood.keywords.slice(0, 2)) {
            const slug = slugifyKeyword(kw);
            if (slug) {
              internshalaKeywordUrls.push(
                `https://internshala.com/internships/${slug}-internship/`
              );
            }
          }
        }

        const listingUrls = activeSources.map((s) => s.url);

        // Run A (TinyFish Search) and B (initial listing URLs fetch) in parallel
        const searchPromise = (async () => {
          const queries = understood.search_queries.slice(0, 5);
          const searchTasks: Promise<TinyFishSearchResult[]>[] = queries.map(
            (q) =>
              searchTinyFish({
                query: q,
                location: "IN",
                language: "en",
                after_date: afterDate,
                include_domains: includeDomains,
              })
                .then((r) => r.results)
                .catch((err) => {
                  if (err instanceof TinyFishError && (err.status === 401 || err.status === 402)) {
                    throw err;
                  }
                  console.warn(`[Radar][Step 2A] Search failed for "${q}":`, err);
                  return [];
                })
          );

          // One extra open-web search with the best query
          const bestQuery = queries[0] || lookingFor || "college internship hackathon India";
          searchTasks.push(
            searchTinyFish({
              query: bestQuery,
              location: "IN",
              language: "en",
              after_date: afterDate,
              exclude_domains: OPEN_WEB_EXCLUDE_DOMAINS,
            })
              .then((r) => r.results)
              .catch((err) => {
                if (err instanceof TinyFishError && (err.status === 401 || err.status === 402)) {
                  throw err;
                }
                console.warn("[Radar][Step 2A] Open-web search failed:", err);
                return [];
              })
          );

          const allSearchArrays = await Promise.all(searchTasks);
          const merged: TinyFishSearchResult[] = [];
          const seenUrls = new Set<string>();
          const domainCounts = new Map<string, number>();

          for (const arr of allSearchArrays) {
            for (const item of arr) {
              if (!item?.url || seenUrls.has(item.url)) continue;
              const dom = extractDomain(item.url);
              const count = domainCounts.get(dom) ?? 0;
              if (count >= 3) continue;
              seenUrls.add(item.url);
              domainCounts.set(dom, count + 1);
              merged.push(item);
            }
          }

          console.log(
            `[Radar][Step 2A] Search results merged: ${merged.length} unique URLs`
          );
          return merged;
        })();

        const listingUrlsToFetch = Array.from(
          new Set([...listingUrls, ...internshalaKeywordUrls])
        );
        for (const u of listingUrlsToFetch) {
          const src = findSourceForUrl(u);
          send({
            type: "reading_page",
            url: u,
            label: src ? src.name : extractDomain(u) || u,
          });
        }

        const listingFetchPromise = fetchTinyFishBatch(listingUrlsToFetch);

        const [searchResults, listingFetchResult] = await Promise.all([
          searchPromise,
          listingFetchPromise,
        ]);

        // STEP 3 - TRIAGE SEARCH RESULTS (Gemini)
        const triaged = await triageSearchResults({
          results: searchResults,
          keywords: understood.keywords,
          todayIso,
        });

        console.log(
          `[Radar][Step 3] Triaged ${triaged.length} URLs:`,
          triaged.map((t) => `${t.url} (${t.reason})`)
        );

        // STEP 4 - FETCH triaged URLs
        send({
          type: "step",
          step: "reading",
          message: "Reading opportunity pages...",
        });

        const alreadyFetched = new Set(listingUrlsToFetch);
        const triagedToFetch = triaged
          .map((t) => t.url)
          .filter((u) => !alreadyFetched.has(u));

        for (const u of triagedToFetch) {
          const src = findSourceForUrl(u);
          send({
            type: "reading_page",
            url: u,
            label: src ? src.name : extractDomain(u) || u,
          });
        }

        const triagedFetchResult =
          triagedToFetch.length > 0
            ? await fetchTinyFishBatch(triagedToFetch)
            : { pages: new Map<string, TinyFishFetchPage>(), failed: new Set<string>() };

        const allPages = new Map<string, TinyFishFetchPage>([
          ...listingFetchResult.pages,
          ...triagedFetchResult.pages,
        ]);
        const allFailed = new Set<string>([
          ...listingFetchResult.failed,
          ...triagedFetchResult.failed,
        ]);

        const internshalaSet = new Set(internshalaKeywordUrls);
        const pagesToExtract: Array<{
          url: string;
          text: string;
          sourceName: string;
        }> = [];

        for (const [url, page] of allPages.entries()) {
          const chars = page.text.length;
          console.log(`[Radar][Step 4] Fetched ${url} -> ${chars} chars`);
          if (internshalaSet.has(url) && chars < 500) {
            // Ignore Internshala keyword URL if it returns thin text
            continue;
          }
          if (chars < 200) continue;
          const src = findSourceForUrl(url);
          pagesToExtract.push({
            url,
            text: page.text,
            sourceName: src ? src.name : extractDomain(url) || "Web",
          });
        }

        // STEP 5 - EXTRACT AND MATCH (Gemini, paced via lib/gemini.ts limiter)
        send({
          type: "step",
          step: "matching",
          message: `Matching opportunities across ${pagesToExtract.length} pages...`,
        });

        let extractionRateLimited = 0;
        const extractedPerPage = await runWithConcurrency(
          pagesToExtract,
          2,
          async (pageInfo) => {
            try {
              const items = await extractAndMatchOpportunities({
                pageText: pageInfo.text,
                pageUrl: pageInfo.url,
                sourceName: pageInfo.sourceName,
                todayIso,
                keywords: understood.keywords,
                profile,
                lookingFor,
              });
              console.log(
                `[Radar][Step 5] Extracted ${items.length} items from ${pageInfo.url}`
              );
              return items;
            } catch (err) {
              if (err instanceof GeminiError && err.status === 401) {
                throw err;
              }
              if (err instanceof GeminiError && err.status === 429) {
                extractionRateLimited++;
              }
              console.warn(
                `[Radar][Step 5] Extraction failed for ${pageInfo.url}:`,
                err
              );
              return [] as Opportunity[];
            }
          }
        );

        const allExtracted = extractedPerPage.flat();
        if (allExtracted.length === 0 && extractionRateLimited > 0 && extractionRateLimited === pagesToExtract.length) {
          throw new GeminiError("Too many requests, wait a minute", 429);
        }

        // STEP 6 - VALIDATE AND RANK (in code)
        const { ranked, droppedExpiredCount } = validateAndRankOpportunities(
          allExtracted,
          todayIso
        );

        console.log(
          `[Radar][Step 6] Ranked ${ranked.length} opportunities (dropped ${droppedExpiredCount} expired)`
        );

        // Build per-source status for all 20 sources
        const activeCategorySet = new Set(understood.categories);
        const countBySource = new Map<string, number>();
        for (const opp of ranked) {
          countBySource.set(
            opp.source_name,
            (countBySource.get(opp.source_name) ?? 0) + 1
          );
        }

        const sourcesStatus: SourceStatusEntry[] = TRUSTED_SOURCES.map((src) => {
          if (!activeCategorySet.has(src.category)) {
            return {
              name: src.name,
              domain: src.domain,
              category: src.category,
              status: "unused" as SourceStatusValue,
              count: 0,
            };
          }
          const page = allPages.get(src.url);
          let status: SourceStatusValue = "failed";
          let chars = 0;
          if (page) {
            chars = page.text.length;
            status = chars >= 500 ? "ok" : "thin";
          } else if (allFailed.has(src.url)) {
            status = "failed";
          }
          return {
            name: src.name,
            domain: src.domain,
            category: src.category,
            status,
            count: countBySource.get(src.name) ?? 0,
            chars,
          };
        });

        send({
          type: "results",
          opportunities: ranked,
          sources: sourcesStatus,
          droppedExpiredCount,
        });

        send({
          type: "step",
          step: "done",
          message: "Done",
        });
      } catch (err) {
        let friendly = "Something went wrong while scanning opportunities.";
        if (err instanceof TinyFishError || err instanceof GeminiError) {
          friendly = err.friendlyMessage;
        }
        console.error("[Radar] Pipeline error:", err);
        send({ type: "error", message: friendly });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
