export type LlmProviderName = 'lmstudio' | 'ollama' | 'openai-compatible';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  timeoutMs?: number;
  /**
   * Quand true, demande une réponse JSON (support dépend du provider/modèle).
   * Le caller reste responsable de la validation Zod.
   */
  json?: boolean;
  maxTokens?: number;
}

export interface LlmHealth {
  provider: LlmProviderName;
  status: 'up' | 'down';
  baseUrl: string;
  isLocal: boolean;
  models: string[];
  configuredModels: {
    score: string;
    summary: string;
    embed: string;
  };
  error?: string;
}

export interface LlmClient {
  readonly provider: LlmProviderName;
  readonly baseUrl: string;
  readonly isLocal: boolean;
  health(): Promise<LlmHealth>;
  chat(messages: LlmMessage[], options?: ChatOptions): Promise<string>;
}

export interface LlmRuntimeConfig {
  provider: LlmProviderName;
  baseUrl: string;
  apiKey?: string;
  timeoutMs: number;
  scoreModel: string;
  summaryModel: string;
  embedModel: string;
}

export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return ['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'].includes(url.hostname);
  } catch {
    return false;
  }
}
