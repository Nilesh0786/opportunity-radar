import { TRUSTED_SOURCES, type TrustedSource } from "@/config/sources";
import type { Opportunity } from "@/lib/types";

export function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getDaysAgoIsoDate(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

export function slugifyKeyword(keyword: string): string {
  return keyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function extractDomain(urlStr: string): string {
  try {
    const hostname = new URL(urlStr).hostname.toLowerCase();
    return hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function findSourceForUrl(urlStr: string): TrustedSource | undefined {
  const host = extractDomain(urlStr);
  if (!host) return undefined;
  return TRUSTED_SOURCES.find(
    (s) =>
      host === s.domain.replace(/^www\./, "") ||
      host.endsWith("." + s.domain.replace(/^www\./, ""))
  );
}

function infoRichnessScore(opp: Opportunity): number {
  let score = 0;
  if (opp.deadline_iso) score += 3;
  if (opp.stipend_or_prize) score += 2;
  if (opp.evidence) score += 2;
  if (opp.eligibility && !opp.eligibility.startsWith("Check link")) score += 1;
  if (opp.keyword_matches.length > 0) score += 1;
  return score;
}

function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function validateAndRankOpportunities(
  items: Opportunity[],
  todayIso: string
): { ranked: Opportunity[]; droppedExpiredCount: number } {
  let droppedExpiredCount = 0;
  const active: Opportunity[] = [];

  for (const item of items) {
    if (item.deadline_iso && item.deadline_iso < todayIso) {
      droppedExpiredCount++;
      continue;
    }
    const normalizedItem: Opportunity = item.deadline_iso
      ? item
      : {
          ...item,
          deadline_text:
            item.deadline_text &&
            !item.deadline_text.toLowerCase().includes("not listed")
              ? item.deadline_text
              : "Deadline not listed - check link",
        };
    active.push(normalizedItem);
  }

  // Dedupe by normalized title + organization (keep the one with more info)
  const dedupedMap = new Map<string, Opportunity>();
  for (const opp of active) {
    const key = `${normalizeKey(opp.title)}::${normalizeKey(opp.organization)}`;
    const existing = dedupedMap.get(key);
    if (!existing) {
      dedupedMap.set(key, opp);
    } else if (infoRichnessScore(opp) > infoRichnessScore(existing)) {
      dedupedMap.set(key, opp);
    }
  }

  const deduped = Array.from(dedupedMap.values());

  // Sort by fit_score desc, then nearest deadline (null deadlines last)
  deduped.sort((a, b) => {
    if (b.fit_score !== a.fit_score) {
      return b.fit_score - a.fit_score;
    }
    if (a.deadline_iso && b.deadline_iso) {
      return a.deadline_iso.localeCompare(b.deadline_iso);
    }
    if (a.deadline_iso) return -1;
    if (b.deadline_iso) return 1;
    return 0;
  });

  return {
    ranked: deduped.slice(0, 30),
    droppedExpiredCount,
  };
}
