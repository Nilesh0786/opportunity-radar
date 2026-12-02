import { GoogleGenAI } from "@google/genai";
import {
  OPPORTUNITY_CATEGORIES,
  type OpportunityCategory,
} from "@/config/sources";
import type { TinyFishSearchResult } from "@/lib/tinyfish";
import type {
  Opportunity,
  OpportunityMode,
  OpportunityType,
  UnderstandResult,
} from "@/lib/types";

export class GeminiError extends Error {
  status?: number;
  friendlyMessage: string;

  constructor(friendlyMessage: string, status?: number, rawMessage?: string) {
    super(rawMessage || friendlyMessage);
    this.name = "GeminiError";
    this.status = status;
    this.friendlyMessage = friendlyMessage;
  }
}

function getOpenRouterConfig(): { apiKey: string; model: string } | null {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return null;
  const model = process.env.OPENROUTER_MODEL?.trim() || "openrouter/free";
  return { apiKey, model };
}

function getGeminiClient(): { ai: GoogleGenAI; model: string } {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiError(
      "Your API key looks wrong",
      401,
      "Missing OPENROUTER_API_KEY or GEMINI_API_KEY"
    );
  }
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";
  return { ai: new GoogleGenAI({ apiKey }), model };
}

function mapGeminiError(err: unknown, provider = "AI"): GeminiError {
  if (err instanceof GeminiError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[${provider}] API error:`, msg);
  const lower = msg.toLowerCase();
  if (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("api_key_invalid") ||
    lower.includes("api key not valid") ||
    lower.includes("user not found")
  ) {
    return new GeminiError("Your API key looks wrong", 401, msg);
  }
  if (lower.includes("402") || lower.includes("insufficient credits")) {
    return new GeminiError("Daily free limit reached", 402, msg);
  }
  if (lower.includes("404") || lower.includes("not_found") || lower.includes("is not found")) {
    return new GeminiError(
      `Configured ${provider} model was not found — check your model setting in .env.local`,
      404,
      msg
    );
  }
  if (lower.includes("429") || lower.includes("resource_exhausted") || lower.includes("rate limit")) {
    return new GeminiError("Too many requests, wait a minute", 429, msg);
  }
  return new GeminiError(`Couldn't reach ${provider} service`, undefined, msg);
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    const cleaned = raw
      .trim()
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/```$/i, "")
      .trim();
    return JSON.parse(cleaned) as T;
  } catch {
    return fallback;
  }
}

function createGeminiLimiter(maxConcurrent: number, minIntervalMs: number) {
  let active = 0;
  let lastStart = 0;
  const queue: Array<() => void> = [];

  return async function runLimited<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    active++;
    try {
      const elapsed = Date.now() - lastStart;
      if (elapsed < minIntervalMs) {
        await new Promise((r) => setTimeout(r, minIntervalMs - elapsed));
      }
      lastStart = Date.now();
      return await fn();
    } finally {
      active--;
      const next = queue.shift();
      if (next) next();
    }
  };
}

const geminiLimiter = createGeminiLimiter(2, 1500);

async function callOpenRouter(
  apiKey: string,
  model: string,
  prompt: string
): Promise<string> {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "http://localhost:3000",
      "X-Title": "Opportunity Radar",
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          content:
            "You are a precise data extraction assistant. Return ONLY valid JSON matching the requested schema, with no markdown fences or extra text.",
        },
        { role: "user", content: prompt },
      ],
      temperature: 0.2,
    }),
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${bodyText}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content ?? "";
}

async function generateJson<T>(prompt: string, fallback: T): Promise<T> {
  const openRouter = getOpenRouterConfig();
  const maxRetries = 3;

  return geminiLimiter(async () => {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (openRouter) {
          const text = await callOpenRouter(
            openRouter.apiKey,
            openRouter.model,
            prompt
          );
          return parseJsonSafe<T>(text, fallback);
        }

        const { ai, model } = getGeminiClient();
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: "application/json",
          },
        });
        const text = response.text ?? "";
        return parseJsonSafe<T>(text, fallback);
      } catch (err) {
        const provider = openRouter ? "OpenRouter" : "Gemini";
        const mapped = mapGeminiError(err, provider);
        if (mapped.status === 429 && attempt < maxRetries) {
          const waitMs = 4000 * Math.pow(2, attempt); // 4s, 8s, 16s
          console.warn(
            `[${provider}] 429 rate limited; retrying in ${waitMs / 1000}s (attempt ${attempt + 1}/${maxRetries})...`
          );
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        throw mapped;
      }
    }
    return fallback;
  });
}

export async function understandUser(params: {
  lookingFor: string;
  profile: string;
  selectedCategories: OpportunityCategory[];
  todayIso: string;
}): Promise<UnderstandResult> {
  const categoryScope =
    params.selectedCategories.length > 0
      ? params.selectedCategories.join(", ")
      : OPPORTUNITY_CATEGORIES.join(", ");

  const prompt = `You are helping an Indian college student find currently open opportunities.
Today's date is ${params.todayIso}.

Student's goal ("What are you looking for?"):
${params.lookingFor || "Not specified"}

Student's profile:
${params.profile || "Indian college student"}

Allowed categories: ${categoryScope}
(All valid categories are: ${OPPORTUNITY_CATEGORIES.join(", ")})

Analyze the student's request and return JSON with this exact shape:
{
  "categories": ["...select relevant categories from the allowed categories..."],
  "keywords": ["5 to 8 specific keywords, e.g. machine learning, NLP, Python, stipend"],
  "skills": ["skills extracted from profile/request"],
  "level": "1st year | 2nd year | 3rd year | final year | graduate",
  "location_preference": "remote | <city> | any",
  "search_queries": [
    "5 short, specific search queries combining keywords with opportunity words like 'internship apply', 'hackathon registration open', 'scholarship 2026-27 last date', 'fellowship 2027 apply'"
  ]
}`;

  const raw = await generateJson<Partial<UnderstandResult>>(prompt, {});

  const validCategorySet = new Set<string>(OPPORTUNITY_CATEGORIES);
  const parsedCategories = (raw.categories ?? []).filter((c): c is OpportunityCategory =>
    validCategorySet.has(c)
  );
  const categories =
    params.selectedCategories.length > 0
      ? params.selectedCategories
      : parsedCategories.length > 0
        ? parsedCategories
        : [...OPPORTUNITY_CATEGORIES];

  const keywords = (raw.keywords ?? [])
    .map((k) => String(k).trim())
    .filter(Boolean)
    .slice(0, 8);

  const skills = (raw.skills ?? [])
    .map((s) => String(s).trim())
    .filter(Boolean);

  const search_queries = (raw.search_queries ?? [])
    .map((q) => String(q).trim())
    .filter(Boolean)
    .slice(0, 5);

  return {
    categories,
    keywords: keywords.length > 0 ? keywords : [params.lookingFor.trim() || "internship"],
    skills,
    level: raw.level?.trim() || "3rd year",
    location_preference: raw.location_preference?.trim() || "any",
    search_queries:
      search_queries.length > 0
        ? search_queries
        : [`${params.lookingFor.trim() || "college student"} apply India`],
  };
}

export interface TriagedUrl {
  url: string;
  reason: string;
}

export async function triageSearchResults(params: {
  results: TinyFishSearchResult[];
  keywords: string[];
  todayIso: string;
}): Promise<TriagedUrl[]> {
  if (params.results.length === 0) return [];

  const compactResults = params.results.slice(0, 40).map((r) => ({
    title: r.title,
    snippet: r.snippet,
    url: r.url,
    date: r.date ?? null,
  }));

  const prompt = `Today's date is ${params.todayIso}.
Target student keywords: ${params.keywords.join(", ")}

Review these search results and pick up to 8 most promising URLs that look like a SPECIFIC opportunity page or a live listing page for currently open or upcoming opportunities.
REJECT listicles ("top 10", "best", "how to", "tips"), news recaps, winners/results pages, and anything clearly past its date.

Search results:
${JSON.stringify(compactResults, null, 2)}

Return a JSON array of up to 8 objects:
[
  { "url": "...", "reason": "short reason why this looks like a live specific opportunity or listing" }
]`;

  const raw = await generateJson<Array<Partial<TriagedUrl>>>(prompt, []);
  if (!Array.isArray(raw)) return [];

  const seen = new Set<string>();
  const validUrls = new Set(params.results.map((r) => r.url));
  const picked: TriagedUrl[] = [];

  for (const item of raw) {
    const url = item?.url?.trim();
    if (!url || seen.has(url) || !validUrls.has(url)) continue;
    seen.add(url);
    picked.push({
      url,
      reason: item.reason?.trim() || "Promising opportunity page",
    });
    if (picked.length >= 8) break;
  }

  return picked;
}

const VALID_TYPES = new Set<OpportunityType>([
  "Internship",
  "Hackathon",
  "Competition",
  "Scholarship",
  "Fellowship",
  "Open Source",
]);

const VALID_MODES = new Set<OpportunityMode>([
  "Online",
  "In-person",
  "Hybrid",
  "Remote",
  "Unknown",
]);

export async function extractAndMatchOpportunities(params: {
  pageText: string;
  pageUrl: string;
  sourceName: string;
  todayIso: string;
  keywords: string[];
  profile: string;
  lookingFor: string;
}): Promise<Opportunity[]> {
  const snippet = params.pageText.slice(0, 20000);

  const prompt = `Today's date is ${params.todayIso}.
Source name: ${params.sourceName}
Page URL: ${params.pageUrl}
Student goal: ${params.lookingFor}
Student profile: ${params.profile}
Keywords: ${params.keywords.join(", ")}

Extract ONLY real, specific opportunities that are currently open or upcoming as of today. Ignore ads, navigation, and expired items. If the page only shows past dates or the program is between cycles, return an empty array. NEVER invent or guess deadlines.

Return a JSON array, max 10 items:
[
  {
    "title": "...",
    "organization": "...",
    "type": "Internship|Hackathon|Competition|Scholarship|Fellowship|Open Source",
    "mode": "Online|In-person|Hybrid|Remote|Unknown",
    "location": "...",
    "deadline_text": "...",
    "deadline_iso": "YYYY-MM-DD or null",
    "eligibility": "one line",
    "stipend_or_prize": "string or null",
    "link": "the specific opportunity URL if present in the page, otherwise the page URL",
    "evidence": "short quote from the page showing the deadline or open status",
    "keyword_matches": ["which user keywords it matches"],
    "fit_score": 8,
    "why_it_fits": "one sentence written directly to the student"
  }
]

Page text:
${snippet}`;

  const raw = await generateJson<Array<Record<string, unknown>>>(prompt, []);
  if (!Array.isArray(raw)) return [];

  return raw
    .slice(0, 10)
    .map((item): Opportunity | null => {
      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (!title) return null;

      const rawType = typeof item.type === "string" ? item.type.trim() : "Internship";
      const type: OpportunityType = VALID_TYPES.has(rawType as OpportunityType)
        ? (rawType as OpportunityType)
        : "Internship";

      const rawMode = typeof item.mode === "string" ? item.mode.trim() : "Unknown";
      const mode: OpportunityMode = VALID_MODES.has(rawMode as OpportunityMode)
        ? (rawMode as OpportunityMode)
        : "Unknown";

      const rawDeadlineIso =
        typeof item.deadline_iso === "string" ? item.deadline_iso.trim() : null;
      const deadline_iso =
        rawDeadlineIso && /^\d{4}-\d{2}-\d{2}$/.test(rawDeadlineIso)
          ? rawDeadlineIso
          : null;

      const rawLink = typeof item.link === "string" ? item.link.trim() : "";
      const link =
        rawLink.startsWith("http://") || rawLink.startsWith("https://")
          ? rawLink
          : params.pageUrl;

      const scoreNum = Number(item.fit_score);
      const fit_score = Number.isFinite(scoreNum)
        ? Math.min(10, Math.max(1, Math.round(scoreNum)))
        : 5;

      return {
        title,
        organization:
          typeof item.organization === "string" && item.organization.trim()
            ? item.organization.trim()
            : params.sourceName,
        type,
        mode,
        location:
          typeof item.location === "string" && item.location.trim()
            ? item.location.trim()
            : "India / Online",
        deadline_text:
          typeof item.deadline_text === "string" && item.deadline_text.trim()
            ? item.deadline_text.trim()
            : deadline_iso
              ? deadline_iso
              : "Deadline not listed - check link",
        deadline_iso,
        eligibility:
          typeof item.eligibility === "string" && item.eligibility.trim()
            ? item.eligibility.trim()
            : "Check link for eligibility",
        stipend_or_prize:
          typeof item.stipend_or_prize === "string" && item.stipend_or_prize.trim()
            ? item.stipend_or_prize.trim()
            : null,
        link,
        evidence:
          typeof item.evidence === "string" ? item.evidence.trim() : "",
        keyword_matches: Array.isArray(item.keyword_matches)
          ? item.keyword_matches
              .map((k) => String(k).trim())
              .filter(Boolean)
          : [],
        fit_score,
        why_it_fits:
          typeof item.why_it_fits === "string" && item.why_it_fits.trim()
            ? item.why_it_fits.trim()
            : "Matches your profile and search preferences.",
        source_name: params.sourceName,
      };
    })
    .filter((x): x is Opportunity => x !== null);
}
