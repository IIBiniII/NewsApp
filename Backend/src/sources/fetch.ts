import type { FetchedSource, FetchSourceOptions, SourceRow } from './adapters/types.js';
import { fetchRssSource } from './adapters/rss.js';
import { fetchHnSource } from './adapters/hn.js';
import { fetchCisaKevSource } from './adapters/cisaKev.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_USER_AGENT = 'NewsAppLocal/0.1 (+local; rss-reader)';

export interface FetchTextResult {
  body: string;
  status: number;
  etag: string | null;
  lastModified: string | null;
}

export type TextFetcher = (
  source: SourceRow,
  options: Required<FetchSourceOptions>,
) => Promise<FetchTextResult>;

async function readBodyWithLimit(response: Response, maxBytes: number): Promise<string> {
  // Prefer streaming when available to enforce size limit.
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          void reader.cancel();
          throw new Error(`Réponse trop volumineuse (> ${maxBytes} octets)`);
        }
        chunks.push(value);
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8').decode(merged);
  }

  const text = await response.text();
  const size = new TextEncoder().encode(text).byteLength;
  if (size > maxBytes) {
    throw new Error(`Réponse trop volumineuse (> ${maxBytes} octets)`);
  }
  return text;
}

export const defaultTextFetcher: TextFetcher = async (source, options) => {
  const response = await fetch(source.url, {
    headers: {
      'User-Agent': options.userAgent,
      Accept:
        'application/rss+xml, application/atom+xml, application/xml, application/json, text/xml;q=0.9, */*;q=0.8',
    },
    signal: AbortSignal.timeout(options.timeoutMs),
    redirect: 'follow',
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
  }

  const body = await readBodyWithLimit(response, options.maxBytes);
  return {
    body,
    status: response.status,
    etag: response.headers.get('etag'),
    lastModified: response.headers.get('last-modified'),
  };
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface FetchSourceResult extends FetchedSource {
  status: number;
  etag: string | null;
  lastModified: string | null;
}

export async function fetchSource(
  source: SourceRow,
  options: FetchSourceOptions = {},
  fetcher: TextFetcher = defaultTextFetcher,
): Promise<FetchSourceResult> {
  const resolved: Required<FetchSourceOptions> = {
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
    userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
  };

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fetched = await fetcher(source, resolved);
      const parsed = await parseSourceBody(source, fetched.body);
      return {
        ...parsed,
        status: fetched.status,
        etag: fetched.etag,
        lastModified: fetched.lastModified,
      };
    } catch (error) {
      lastError = error;
      if (attempt < 2) {
        await sleep(300 * (attempt + 1));
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function parseSourceBody(source: SourceRow, body: string): Promise<FetchedSource> {
  switch (source.adapter) {
    case 'rss':
      return fetchRssSource(source, body);
    case 'hn':
      return fetchHnSource(source, body);
    case 'cisa-kev':
      return fetchCisaKevSource(source, body);
    default:
      throw new Error(`Adaptateur de source inconnu: ${source.adapter}`);
  }
}
