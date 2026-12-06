import type { FetchedSource, SourceRow } from './types.js';
import type { RawArticle } from '../../pipeline/types.js';
import { normalizeWhitespace } from '../../utils/html.js';

interface KevVulnerability {
  cveID?: string;
  vendorProject?: string;
  product?: string;
  vulnerabilityName?: string;
  dateAdded?: string;
  shortDescription?: string;
  requiredAction?: string;
  dueDate?: string;
  knownRansomwareCampaignUse?: string;
  notes?: string;
}

interface KevResponse {
  vulnerabilities?: KevVulnerability[];
}

function toIsoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export async function fetchCisaKevSource(
  source: SourceRow,
  jsonText: string,
): Promise<FetchedSource> {
  const payload = JSON.parse(jsonText) as KevResponse;
  const vulns = Array.isArray(payload.vulnerabilities) ? payload.vulnerabilities : [];
  const warnings: string[] = [];

  const sorted = [...vulns].sort((a, b) => {
    const da = a.dateAdded ? new Date(a.dateAdded).getTime() : 0;
    const db = b.dateAdded ? new Date(b.dateAdded).getTime() : 0;
    return db - da;
  });

  const articles: RawArticle[] = [];
  for (const vuln of sorted.slice(0, source.max_items)) {
    const cve = normalizeWhitespace(vuln.cveID);
    const name = normalizeWhitespace(vuln.vulnerabilityName);
    if (!cve || !name) {
      warnings.push('vuln ignorée: CVE ou nom manquant');
      continue;
    }

    const vendor = normalizeWhitespace(vuln.vendorProject);
    const product = normalizeWhitespace(vuln.product);
    const title = [cve, vendor, product, name].filter(Boolean).join(' — ');
    const description = normalizeWhitespace(vuln.shortDescription);
    const action = normalizeWhitespace(vuln.requiredAction);
    const due = normalizeWhitespace(vuln.dueDate);
    const ransomware = normalizeWhitespace(vuln.knownRansomwareCampaignUse);

    const excerptParts = [
      description,
      action ? `Action requise : ${action}.` : null,
      due ? `Date limite : ${due}.` : null,
      ransomware ? `Ransomware connu : ${ransomware}.` : null,
    ].filter((part): part is string => Boolean(part));

    articles.push({
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      url: `https://www.cve.org/CVERecord?id=${encodeURIComponent(cve)}`,
      title,
      publishedAt: toIsoDate(vuln.dateAdded),
      excerpt: excerptParts.join(' ') || null,
      content: excerptParts.join('\n') || null,
      author: 'CISA',
      lang: source.lang,
      category: source.category,
    });
  }

  return { articles, warnings };
}
