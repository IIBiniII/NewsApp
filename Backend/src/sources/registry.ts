export const SOURCE_CATEGORIES = [
  'tech',
  'ai',
  'cyber',
  'france',
  'world',
  'economy',
  'science',
] as const;

export type SourceCategory = (typeof SOURCE_CATEGORIES)[number];

export type SourceKind = 'rss' | 'atom' | 'json' | 'api';

/**
 * Adaptateur utilisé par le pipeline d'ingestion.
 * `rss` couvre RSS et Atom. Les autres adaptateurs seront branchés en phase 1.
 */
export type SourceAdapter = 'rss' | 'hn' | 'cisa-kev';

export interface SourceDefinition {
  name: string;
  url: string;
  kind: SourceKind;
  adapter: SourceAdapter;
  category: SourceCategory;
  lang: string;
  trust: number;
  fetchIntervalMinutes: number;
  maxItems: number;
  termsUrl?: string;
}

/**
 * Registre initial. Aucune clé API, uniquement des flux publics.
 * Les URLs sont revérifiées au démarrage de la phase 1.
 */
export const SOURCE_DEFINITIONS: SourceDefinition[] = [
  {
    name: 'next.ink',
    url: 'https://next.ink/feed',
    kind: 'rss',
    adapter: 'rss',
    category: 'tech',
    lang: 'fr',
    trust: 4,
    fetchIntervalMinutes: 120,
    maxItems: 12,
  },
  {
    name: 'Hacker News (front page)',
    url: 'https://hn.algolia.com/api/v1/search?tags=front_page',
    kind: 'json',
    adapter: 'hn',
    category: 'tech',
    lang: 'en',
    trust: 3,
    fetchIntervalMinutes: 60,
    maxItems: 15,
    termsUrl: 'https://hn.algolia.com/api',
  },
  {
    name: 'Lobsters',
    url: 'https://lobste.rs/rss',
    kind: 'rss',
    adapter: 'rss',
    category: 'tech',
    lang: 'en',
    trust: 4,
    fetchIntervalMinutes: 120,
    maxItems: 12,
  },
  {
    name: 'Angular releases',
    url: 'https://github.com/angular/angular/releases.atom',
    kind: 'atom',
    adapter: 'rss',
    category: 'tech',
    lang: 'en',
    trust: 5,
    fetchIntervalMinutes: 360,
    maxItems: 5,
    termsUrl: 'https://github.com/angular/angular',
  },
  {
    name: 'Node.js releases',
    url: 'https://github.com/nodejs/node/releases.atom',
    kind: 'atom',
    adapter: 'rss',
    category: 'tech',
    lang: 'en',
    trust: 5,
    fetchIntervalMinutes: 360,
    maxItems: 5,
    termsUrl: 'https://github.com/nodejs/node',
  },
  {
    name: 'Hugging Face blog',
    url: 'https://huggingface.co/blog/feed.xml',
    kind: 'rss',
    adapter: 'rss',
    category: 'ai',
    lang: 'en',
    trust: 4,
    fetchIntervalMinutes: 240,
    maxItems: 10,
  },
  {
    name: 'arXiv cs.AI',
    url: 'https://export.arxiv.org/api/query?search_query=cat:cs.AI&sortBy=submittedDate&sortOrder=descending&max_results=10',
    kind: 'atom',
    adapter: 'rss',
    category: 'ai',
    lang: 'en',
    trust: 4,
    fetchIntervalMinutes: 720,
    maxItems: 10,
    termsUrl: 'https://info.arxiv.org/help/api/index.html',
  },
  {
    name: 'CERT-FR',
    url: 'https://www.cert.ssi.gouv.fr/feed/',
    kind: 'rss',
    adapter: 'rss',
    category: 'cyber',
    lang: 'fr',
    trust: 5,
    fetchIntervalMinutes: 60,
    maxItems: 15,
    termsUrl: 'https://www.cert.ssi.gouv.fr/',
  },
  {
    name: 'CISA KEV',
    url: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
    kind: 'json',
    adapter: 'cisa-kev',
    category: 'cyber',
    lang: 'en',
    trust: 5,
    fetchIntervalMinutes: 360,
    maxItems: 15,
    termsUrl: 'https://www.cisa.gov/known-exploited-vulnerabilities-catalog',
  },
  {
    name: 'BleepingComputer',
    url: 'https://www.bleepingcomputer.com/feed/',
    kind: 'rss',
    adapter: 'rss',
    category: 'cyber',
    lang: 'en',
    trust: 4,
    fetchIntervalMinutes: 120,
    maxItems: 10,
  },
  {
    name: 'France Info',
    url: 'https://www.francetvinfo.fr/titres.rss',
    kind: 'rss',
    adapter: 'rss',
    category: 'france',
    lang: 'fr',
    trust: 4,
    fetchIntervalMinutes: 120,
    maxItems: 12,
  },
  {
    name: 'Le Monde',
    url: 'https://www.lemonde.fr/rss/une.xml',
    kind: 'rss',
    adapter: 'rss',
    category: 'france',
    lang: 'fr',
    trust: 4,
    fetchIntervalMinutes: 120,
    maxItems: 12,
  },
  {
    name: 'BBC News',
    url: 'https://feeds.bbci.co.uk/news/rss.xml',
    kind: 'rss',
    adapter: 'rss',
    category: 'world',
    lang: 'en',
    trust: 5,
    fetchIntervalMinutes: 120,
    maxItems: 12,
  },
  {
    name: 'Al Jazeera',
    url: 'https://www.aljazeera.com/xml/rss/all.xml',
    kind: 'rss',
    adapter: 'rss',
    category: 'world',
    lang: 'en',
    trust: 4,
    fetchIntervalMinutes: 120,
    maxItems: 12,
  },
  {
    name: 'Les Échos',
    url: 'https://services.lesechos.fr/rss/les-echos-economie.xml',
    kind: 'rss',
    adapter: 'rss',
    category: 'economy',
    lang: 'fr',
    trust: 4,
    fetchIntervalMinutes: 180,
    maxItems: 10,
  },
  {
    name: 'Nature',
    url: 'https://www.nature.com/nature.rss',
    kind: 'rss',
    adapter: 'rss',
    category: 'science',
    lang: 'en',
    trust: 5,
    fetchIntervalMinutes: 720,
    maxItems: 8,
  },
  {
    name: 'Quanta Magazine',
    url: 'https://www.quantamagazine.org/feed/',
    kind: 'rss',
    adapter: 'rss',
    category: 'science',
    lang: 'en',
    trust: 4,
    fetchIntervalMinutes: 720,
    maxItems: 8,
  },
];
