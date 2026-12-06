import type {
  ChatOptions,
  LlmClient,
  LlmHealth,
  LlmMessage,
  LlmProviderName,
  LlmRuntimeConfig,
} from './types.js';
import { isLocalBaseUrl } from './types.js';

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function authHeaders(apiKey?: string): Record<string, string> {
  if (!apiKey) return {};
  return { Authorization: `Bearer ${apiKey}` };
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.slice(0, 300);
  } catch {
    return `HTTP ${response.status}`;
  }
}

class OpenAiCompatibleClient implements LlmClient {
  readonly provider: LlmProviderName;
  readonly baseUrl: string;
  readonly isLocal: boolean;
  private readonly config: LlmRuntimeConfig;

  constructor(config: LlmRuntimeConfig, provider: LlmProviderName = 'openai-compatible') {
    this.config = { ...config, baseUrl: normalizeBaseUrl(config.baseUrl) };
    this.provider = provider;
    this.baseUrl = this.config.baseUrl;
    this.isLocal = isLocalBaseUrl(this.baseUrl);
  }

  async health(): Promise<LlmHealth> {
    const base: Omit<LlmHealth, 'status' | 'models'> & {
      status?: LlmHealth['status'];
      models?: string[];
    } = {
      provider: this.provider,
      baseUrl: this.baseUrl,
      isLocal: this.isLocal,
      configuredModels: {
        score: this.config.scoreModel,
        summary: this.config.summaryModel,
        embed: this.config.embedModel,
      },
    };

    try {
      const response = await fetch(`${this.baseUrl}/models`, {
        headers: authHeaders(this.config.apiKey),
        signal: AbortSignal.timeout(Math.min(this.config.timeoutMs, 5_000)),
      });

      if (!response.ok) {
        return {
          ...base,
          status: 'down',
          models: [],
          error: `HTTP ${response.status}: ${await readErrorBody(response)}`,
        };
      }

      const payload = await readJson<{ data?: Array<{ id?: string }> }>(response);
      return {
        ...base,
        status: 'up',
        models: (payload.data ?? [])
          .map((model) => model.id)
          .filter((id): id is string => Boolean(id))
          .slice(0, 50),
      };
    } catch (error) {
      return {
        ...base,
        status: 'down',
        models: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async chat(messages: LlmMessage[], options: ChatOptions = {}): Promise<string> {
    const model = options.model ?? this.config.summaryModel;
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(this.config.apiKey),
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: options.temperature ?? 0.2,
        ...(options.maxTokens ? { max_tokens: options.maxTokens } : {}),
        ...(options.json ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? this.config.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`LLM HTTP ${response.status}: ${await readErrorBody(response)}`);
    }

    const payload = await readJson<{
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
    }>(response);

    const content = payload.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
      return content
        .map((part) => (typeof part.text === 'string' ? part.text : ''))
        .join('')
        .trim();
    }
    throw new Error('Réponse LLM invalide : contenu manquant.');
  }
}

class OllamaClient implements LlmClient {
  readonly provider: LlmProviderName = 'ollama';
  readonly baseUrl: string;
  readonly isLocal: boolean;
  private readonly config: LlmRuntimeConfig;

  constructor(config: LlmRuntimeConfig) {
    this.config = { ...config, baseUrl: normalizeBaseUrl(config.baseUrl) };
    this.baseUrl = this.config.baseUrl;
    this.isLocal = isLocalBaseUrl(this.baseUrl);
  }

  async health(): Promise<LlmHealth> {
    const base = {
      provider: this.provider,
      baseUrl: this.baseUrl,
      isLocal: this.isLocal,
      configuredModels: {
        score: this.config.scoreModel,
        summary: this.config.summaryModel,
        embed: this.config.embedModel,
      },
    } as const;

    try {
      const response = await fetch(`${this.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(Math.min(this.config.timeoutMs, 5_000)),
      });
      if (!response.ok) {
        return { ...base, status: 'down', models: [], error: `HTTP ${response.status}` };
      }
      const payload = await readJson<{ models?: Array<{ name?: string }> }>(response);
      return {
        ...base,
        status: 'up',
        models: (payload.models ?? [])
          .map((model) => model.name)
          .filter((name): name is string => Boolean(name))
          .slice(0, 50),
      };
    } catch (error) {
      return {
        ...base,
        status: 'down',
        models: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async chat(messages: LlmMessage[], options: ChatOptions = {}): Promise<string> {
    const model = options.model ?? this.config.summaryModel;
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        ...(options.json ? { format: 'json' } : {}),
        options: {
          temperature: options.temperature ?? 0.2,
          ...(options.maxTokens ? { num_predict: options.maxTokens } : {}),
        },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? this.config.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`LLM HTTP ${response.status}: ${await readErrorBody(response)}`);
    }

    const payload = await readJson<{ message?: { content?: string } }>(response);
    const content = payload.message?.content;
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error('Réponse LLM invalide : contenu manquant.');
    }
    return content.trim();
  }
}

export function createLlmClient(config: LlmRuntimeConfig): LlmClient {
  switch (config.provider) {
    case 'ollama':
      return new OllamaClient(config);
    case 'lmstudio':
      return new OpenAiCompatibleClient(config, 'lmstudio');
    case 'openai-compatible':
    default:
      return new OpenAiCompatibleClient(config, 'openai-compatible');
  }
}
