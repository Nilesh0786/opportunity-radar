"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Loader2,
  MapPin,
  Radar,
  Search,
  Sparkles,
  AlertCircle,
} from "lucide-react";
import {
  OPPORTUNITY_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
} from "@/config/sources";
import type {
  Opportunity,
  OpportunityType,
  PipelineStep,
  RadarSSEEvent,
  SourceStatusEntry,
  UnderstandResult,
} from "@/lib/types";

const STEP_ORDER: Array<{ key: PipelineStep; label: string }> = [
  { key: "understanding", label: "Understanding you" },
  { key: "searching", label: "Searching trusted sites" },
  { key: "reading", label: "Reading pages" },
  { key: "matching", label: "Matching" },
  { key: "done", label: "Done" },
];

const EXAMPLES = [
  {
    label: "Paid AI/ML internship, 3rd year B.Tech",
    lookingFor: "Paid AI/ML or data science internship, remote or Bengaluru",
    profile:
      "3rd year B.Tech CSE student in Pune. Skills: Python, PyTorch, scikit-learn, FastAPI. Interested in applied ML and LLM projects.",
    categories: ["Internships"] as OpportunityCategory[],
  },
  {
    label: "Hackathons for beginners in web dev",
    lookingFor: "Beginner-friendly online or hybrid hackathons in web development",
    profile:
      "2nd year B.Tech IT student in Hyderabad. Skills: React, Next.js, TypeScript, Tailwind CSS, Node.js. Looking for team hackathons.",
    categories: ["Hackathons"] as OpportunityCategory[],
  },
  {
    label: "Scholarships for engineering students",
    lookingFor: "Merit or need-based scholarships and research fellowships for engineering students",
    profile:
      "2nd year B.E. Electronics student in Chennai, 8.9 CGPA. Interested in academic funding, summer research, and STEM scholarships.",
    categories: ["Scholarships", "Fellowships"] as OpportunityCategory[],
  },
];

const TYPE_BADGE_CLASSES: Record<OpportunityType, string> = {
  Internship:
    "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800",
  Hackathon:
    "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800",
  Competition:
    "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
  Scholarship:
    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
  Fellowship:
    "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
  "Open Source":
    "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800",
};

function daysUntil(isoDate: string | null): number | null {
  if (!isoDate) return null;
  const target = new Date(`${isoDate}T23:59:59Z`).getTime();
  if (Number.isNaN(target)) return null;
  const now = Date.now();
  return Math.ceil((target - now) / (1000 * 60 * 60 * 24));
}

function fitScoreClasses(score: number): string {
  if (score >= 8) {
    return "bg-emerald-50 text-emerald-700 ring-emerald-500/30 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-500/40";
  }
  if (score >= 5) {
    return "bg-amber-50 text-amber-700 ring-amber-500/30 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-500/40";
  }
  return "bg-slate-100 text-slate-600 ring-slate-400/30 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-600";
}

export default function OpportunityRadar() {
  const [lookingFor, setLookingFor] = useState("");
  const [profile, setProfile] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<
    OpportunityCategory[]
  >([]);

  const [isLoading, setIsLoading] = useState(false);
  const [currentStep, setCurrentStep] = useState<PipelineStep | null>(null);
  const [stepMessage, setStepMessage] = useState<string>("");
  const [understood, setUnderstood] = useState<UnderstandResult | null>(null);
  const [readingPages, setReadingPages] = useState<
    Array<{ url: string; label: string }>
  >([]);

  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [sourcesStatus, setSourcesStatus] = useState<SourceStatusEntry[]>(() =>
    TRUSTED_SOURCES.map((s) => ({
      name: s.name,
      domain: s.domain,
      category: s.category,
      status: "unused",
      count: 0,
    }))
  );
  const [hasSearched, setHasSearched] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Result filters
  const [typeFilter, setTypeFilter] = useState<string>("All");
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"fit" | "deadline">("fit");
  const [sourcesOpen, setSourcesOpen] = useState(false);

  const toggleCategory = (cat: OpportunityCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const applyExample = (ex: (typeof EXAMPLES)[number]) => {
    setLookingFor(ex.lookingFor);
    setProfile(ex.profile);
    setSelectedCategories(ex.categories);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookingFor.trim() && !profile.trim()) {
      setErrorMessage(
        "Please enter what you are looking for or a few details about yourself."
      );
      return;
    }

    setIsLoading(true);
    setHasSearched(true);
    setErrorMessage(null);
    setCurrentStep("understanding");
    setStepMessage("Understanding your profile and goals...");
    setUnderstood(null);
    setReadingPages([]);
    setOpportunities([]);
    setTypeFilter("All");
    setClosingSoonOnly(false);

    try {
      const response = await fetch("/api/radar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lookingFor,
          profile,
          categories: selectedCategories,
        }),
      });

      if (!response.ok || !response.body) {
        const errBody = await response.json().catch(() => ({}));
        setErrorMessage(
          errBody.error || "Couldn't reach Opportunity Radar server."
        );
        setIsLoading(false);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";

        for (const part of parts) {
          const line = part
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!line) continue;
          const jsonStr = line.slice(6).trim();
          if (!jsonStr) continue;

          try {
            const evt = JSON.parse(jsonStr) as RadarSSEEvent;
            if (evt.type === "step") {
              setCurrentStep(evt.step);
              setStepMessage(evt.message);
            } else if (evt.type === "understood") {
              setUnderstood(evt.data);
            } else if (evt.type === "reading_page") {
              setReadingPages((prev) =>
                prev.some((p) => p.url === evt.url)
                  ? prev
                  : [...prev, { url: evt.url, label: evt.label }]
              );
            } else if (evt.type === "results") {
              setOpportunities(evt.opportunities);
              setSourcesStatus(evt.sources);
            } else if (evt.type === "error") {
              setErrorMessage(evt.message);
            }
          } catch {
            // Ignore malformed SSE chunk
          }
        }
      }
    } catch {
      setErrorMessage("Couldn't reach TinyFish");
    } finally {
      setIsLoading(false);
    }
  };

  const filteredOpportunities = useMemo(() => {
    let list = opportunities;
    if (typeFilter !== "All") {
      list = list.filter((o) => o.type === typeFilter);
    }
    if (closingSoonOnly) {
      list = list.filter((o) => {
        const d = daysUntil(o.deadline_iso);
        return d !== null && d >= 0 && d <= 14;
      });
    }
    const sorted = [...list];
    if (sortBy === "deadline") {
      sorted.sort((a, b) => {
        if (a.deadline_iso && b.deadline_iso) {
          return a.deadline_iso.localeCompare(b.deadline_iso);
        }
        if (a.deadline_iso) return -1;
        if (b.deadline_iso) return 1;
        return b.fit_score - a.fit_score;
      });
    } else {
      sorted.sort((a, b) => {
        if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
        if (a.deadline_iso && b.deadline_iso) {
          return a.deadline_iso.localeCompare(b.deadline_iso);
        }
        if (a.deadline_iso) return -1;
        if (b.deadline_iso) return 1;
        return 0;
      });
    }
    return sorted;
  }, [opportunities, typeFilter, closingSoonOnly, sortBy]);

  const availableTypes = useMemo(() => {
    const set = new Set<string>();
    for (const o of opportunities) set.add(o.type);
    return Array.from(set);
  }, [opportunities]);

  const activeStepIndex = currentStep
    ? STEP_ORDER.findIndex((s) => s.key === currentStep)
    : -1;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        {/* Hero */}
        <header className="mb-8 text-center">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-indigo-200 bg-indigo-50 px-3.5 py-1 text-xs font-medium text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
            <Radar className="h-3.5 w-3.5" />
            <span>Live Web Opportunity Scanner</span>
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
            Opportunity Radar
          </h1>
          <p className="mt-2 text-base text-slate-600 dark:text-slate-400">
            Live opportunities from 20 trusted sources, matched to you
          </p>
        </header>

        {/* Search Form */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7 dark:border-slate-800 dark:bg-slate-900">
          <form onSubmit={handleSearch} className="space-y-5">
            <div className="grid gap-5 md:grid-cols-2">
              <div>
                <label
                  htmlFor="looking-for"
                  className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300"
                >
                  What are you looking for?
                </label>
                <textarea
                  id="looking-for"
                  rows={3}
                  value={lookingFor}
                  onChange={(e) => setLookingFor(e.target.value)}
                  placeholder="e.g., paid ML internship, remote, or AI hackathons"
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-800"
                />
              </div>
              <div>
                <label
                  htmlFor="about-you"
                  className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300"
                >
                  About you
                </label>
                <textarea
                  id="about-you"
                  rows={3}
                  value={profile}
                  onChange={(e) => setProfile(e.target.value)}
                  placeholder="Course, year, college/city, skills, interests (2–4 lines)"
                  className="w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:bg-slate-800"
                />
              </div>
            </div>

            {/* Category Chips */}
            <div>
              <span className="mb-2 block text-xs font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Categories
              </span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedCategories([])}
                  className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${
                    selectedCategories.length === 0
                      ? "border-indigo-600 bg-indigo-600 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  All
                </button>
                {OPPORTUNITY_CATEGORIES.map((cat) => {
                  const active = selectedCategories.includes(cat);
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => toggleCategory(cat)}
                      className={`rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${
                        active
                          ? "border-indigo-600 bg-indigo-600 text-white"
                          : "border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Examples + Submit */}
            <div className="flex flex-col gap-4 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Try:
                </span>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex.label}
                    type="button"
                    onClick={() => applyExample(ex)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-700 transition hover:border-indigo-300 hover:bg-indigo-50/60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-indigo-700"
                  >
                    {ex.label}
                  </button>
                ))}
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Scanning live web...</span>
                  </>
                ) : (
                  <>
                    <Search className="h-4 w-4" />
                    <span>Find opportunities</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </section>

        {/* Error Banner */}
        {errorMessage && (
          <div className="mt-6 flex items-center gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-200">
            <AlertCircle className="h-5 w-5 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Live Progress Tracker */}
        {(isLoading || currentStep) && (
          <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {STEP_ORDER.map((step, idx) => {
                const isDone =
                  currentStep === "done" || idx < activeStepIndex;
                const isCurrent =
                  isLoading && idx === activeStepIndex && currentStep !== "done";
                return (
                  <div
                    key={step.key}
                    className="flex items-center gap-2 text-xs font-medium sm:text-sm"
                  >
                    {isDone ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    ) : isCurrent ? (
                      <Loader2 className="h-4 w-4 animate-spin text-indigo-600 dark:text-indigo-400" />
                    ) : (
                      <span className="h-4 w-4 rounded-full border border-slate-300 dark:border-slate-600" />
                    )}
                    <span
                      className={
                        isDone
                          ? "text-slate-900 dark:text-slate-100"
                          : isCurrent
                            ? "text-indigo-600 dark:text-indigo-400"
                            : "text-slate-400 dark:text-slate-500"
                      }
                    >
                      {step.label}
                    </span>
                  </div>
                );
              })}
            </div>

            {stepMessage && isLoading && (
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                {stepMessage}
              </p>
            )}

            {/* Extracted Keywords */}
            {understood && understood.keywords.length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                  <span>AI understood your focus:</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {understood.keywords.map((kw) => (
                    <span
                      key={kw}
                      className="rounded-md bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Pages Being Read */}
            {readingPages.length > 0 && (
              <div className="mt-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                <p className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                  Pages read ({readingPages.length}):
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {readingPages.map((p) => (
                    <span
                      key={p.url}
                      title={p.url}
                      className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    >
                      {p.label}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Results Section */}
        {hasSearched && !isLoading && (
          <section className="mt-8">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                {filteredOpportunities.length}{" "}
                {filteredOpportunities.length === 1
                  ? "opportunity"
                  : "opportunities"}{" "}
                found
              </h2>

              {opportunities.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {/* Type filter chips */}
                  <button
                    type="button"
                    onClick={() => setTypeFilter("All")}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                      typeFilter === "All"
                        ? "border-indigo-600 bg-indigo-600 text-white"
                        : "border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    All
                  </button>
                  {availableTypes.map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTypeFilter(t)}
                      className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                        typeFilter === t
                          ? "border-indigo-600 bg-indigo-600 text-white"
                          : "border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                      }`}
                    >
                      {t}
                    </button>
                  ))}

                  {/* Closing soon toggle */}
                  <button
                    type="button"
                    onClick={() => setClosingSoonOnly((v) => !v)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                      closingSoonOnly
                        ? "border-rose-600 bg-rose-600 text-white"
                        : "border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                    }`}
                  >
                    Closing soon
                  </button>

                  {/* Sort */}
                  <select
                    aria-label="Sort opportunities"
                    value={sortBy}
                    onChange={(e) =>
                      setSortBy(e.target.value as "fit" | "deadline")
                    }
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="fit">Sort: Best match</option>
                    <option value="deadline">Sort: Deadline</option>
                  </select>
                </div>
              )}
            </div>

            {filteredOpportunities.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
                <p className="text-base font-medium text-slate-800 dark:text-slate-200">
                  No currently open opportunities matched your filters.
                </p>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                  Try broadening your keywords, selecting &ldquo;All&rdquo;
                  categories, or toggling off &ldquo;Closing soon&rdquo;.
                </p>
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {filteredOpportunities.map((opp, idx) => {
                  const days = daysUntil(opp.deadline_iso);
                  const isUrgent = days !== null && days >= 0 && days <= 7;
                  const isMissingDeadline = opp.deadline_iso === null;

                  return (
                    <article
                      key={`${opp.link}-${idx}`}
                      className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:shadow-md dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-1.5">
                            <span
                              className={`inline-block rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                                TYPE_BADGE_CLASSES[opp.type]
                              }`}
                            >
                              {opp.type}
                            </span>
                            <h3 className="text-base font-semibold leading-snug text-slate-900 dark:text-white">
                              {opp.title}
                            </h3>
                            <p className="text-sm font-medium text-slate-600 dark:text-slate-400">
                              {opp.organization}
                            </p>
                          </div>

                          {/* Fit Score Circle */}
                          <div
                            title={`Fit score: ${opp.fit_score}/10`}
                            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-bold ring-2 ${fitScoreClasses(
                              opp.fit_score
                            )}`}
                          >
                            {opp.fit_score}
                          </div>
                        </div>

                        {/* Meta row */}
                        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-400">
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="h-3.5 w-3.5" />
                            {opp.mode}
                            {opp.location ? ` · ${opp.location}` : ""}
                          </span>

                          <span
                            className={`inline-flex items-center gap-1 font-medium ${
                              isUrgent
                                ? "text-rose-600 dark:text-rose-400"
                                : isMissingDeadline
                                  ? "text-slate-400 dark:text-slate-500"
                                  : "text-slate-700 dark:text-slate-300"
                            }`}
                          >
                            <Clock className="h-3.5 w-3.5" />
                            {isMissingDeadline
                              ? "Deadline not listed"
                              : opp.deadline_text || opp.deadline_iso}
                            {isUrgent && days !== null
                              ? ` (${days === 0 ? "today" : `${days}d left`})`
                              : ""}
                          </span>
                        </div>

                        {opp.stipend_or_prize && (
                          <p className="mt-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                            Stipend / Prize: {opp.stipend_or_prize}
                          </p>
                        )}

                        <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            Eligibility:
                          </span>{" "}
                          {opp.eligibility}
                        </p>

                        <p className="mt-2.5 text-xs italic text-slate-700 dark:text-slate-300">
                          &ldquo;{opp.why_it_fits}&rdquo;
                        </p>

                        {opp.keyword_matches.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-1.5">
                            {opp.keyword_matches.map((kw) => (
                              <span
                                key={kw}
                                className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                              >
                                {kw}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-800">
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          via {opp.source_name}
                        </span>
                        <a
                          href={opp.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
                        >
                          <span>Apply / View</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Collapsible Sources Panel */}
        <section className="mt-10 rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setSourcesOpen((o) => !o)}
            className="flex w-full items-center justify-between px-5 py-4 text-left text-sm font-semibold text-slate-800 dark:text-slate-200"
          >
            <span>Sources ({sourcesStatus.length} trusted sites)</span>
            {sourcesOpen ? (
              <ChevronUp className="h-4 w-4 text-slate-500" />
            ) : (
              <ChevronDown className="h-4 w-4 text-slate-500" />
            )}
          </button>

          {sourcesOpen && (
            <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800">
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {sourcesStatus.map((src) => {
                  const dotClass =
                    src.status === "ok"
                      ? "bg-emerald-500"
                      : src.status === "thin"
                        ? "bg-amber-500"
                        : src.status === "failed"
                          ? "bg-rose-500"
                          : "bg-slate-400";

                  return (
                    <div
                      key={src.name}
                      className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-800/60"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`h-2.5 w-2.5 shrink-0 rounded-full ${dotClass}`}
                          title={src.status}
                        />
                        <div className="truncate">
                          <p className="truncate font-medium text-slate-800 dark:text-slate-200">
                            {src.name}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {src.category}
                          </p>
                        </div>
                      </div>
                      <span className="ml-2 shrink-0 rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 shadow-sm dark:bg-slate-900 dark:text-slate-300">
                        {src.count}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
