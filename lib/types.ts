import type { OpportunityCategory } from "@/config/sources";

export type OpportunityType =
  | "Internship"
  | "Hackathon"
  | "Competition"
  | "Scholarship"
  | "Fellowship"
  | "Open Source";

export type OpportunityMode =
  | "Online"
  | "In-person"
  | "Hybrid"
  | "Remote"
  | "Unknown";

export interface Opportunity {
  title: string;
  organization: string;
  type: OpportunityType;
  mode: OpportunityMode;
  location: string;
  deadline_text: string;
  deadline_iso: string | null;
  eligibility: string;
  stipend_or_prize: string | null;
  link: string;
  evidence: string;
  keyword_matches: string[];
  fit_score: number;
  why_it_fits: string;
  source_name: string;
}

export interface UnderstandResult {
  categories: OpportunityCategory[];
  keywords: string[];
  skills: string[];
  level: string;
  location_preference: string;
  search_queries: string[];
}

export type SourceStatusValue = "ok" | "thin" | "failed" | "unused";

export interface SourceStatusEntry {
  name: string;
  domain: string;
  category: OpportunityCategory;
  status: SourceStatusValue;
  count: number;
  chars?: number;
}

export type PipelineStep =
  | "understanding"
  | "searching"
  | "reading"
  | "matching"
  | "done";

export type RadarSSEEvent =
  | { type: "step"; step: PipelineStep; message: string }
  | { type: "understood"; data: UnderstandResult }
  | { type: "reading_page"; url: string; label: string }
  | {
      type: "results";
      opportunities: Opportunity[];
      sources: SourceStatusEntry[];
      droppedExpiredCount: number;
    }
  | { type: "error"; message: string };
