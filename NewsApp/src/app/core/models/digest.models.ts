export type DigestBudget = 'short' | 'long';

export interface DigestSource {
  name: string;
  url: string;
  publishedAt: string | null;
}

export interface DigestSummary {
  tldr: string;
  keyPoints: string[];
  whyItMatters: string;
  context: string | null;
  technical: string | null;
  confidence: number | null;
  model: string | null;
}

export interface DigestItem {
  storyId: number;
  rank: number;
  section: string;
  sectionLabel: string;
  isMustRead: boolean;
  title: string;
  source: DigestSource;
  category: string | null;
  score: number;
  impact: number;
  density: number;
  clickbait: number;
  summary: DigestSummary | null;
}

export interface DigestSection {
  id: string;
  label: string;
  items: DigestItem[];
}

export interface DigestPayload {
  id: number;
  date: string;
  budget: DigestBudget;
  status: string;
  generatedAt: string | null;
  stale: boolean;
  itemCount: number;
  sections: DigestSection[];
}

export interface ProfileCategory {
  category: string;
  level: number;
  enabled: boolean;
}

export interface LlmPreference {
  provider: string | null;
  baseUrl: string | null;
  modelScore: string | null;
  modelSummary: string | null;
  modelEmbed: string | null;
}

export interface Profile {
  id: number;
  name: string;
  timezone: string;
  language: string;
  onboarded: boolean;
  llm: LlmPreference;
  categories: ProfileCategory[];
}
