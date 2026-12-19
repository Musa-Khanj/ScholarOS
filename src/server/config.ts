import type { AppConfigData, ProviderName, RetrievalStrategy } from './types.ts';

export const AVAILABLE_PROVIDERS: readonly ProviderName[] = [
  'mock',
  'ollama',
  'openai',
  'anthropic',
  'google',
  'openrouter',
] as const;

export const VALID_STRATEGIES: readonly RetrievalStrategy[] = [
  'default',
  'hybrid',
  'semantic',
  'keyword',
] as const;

export function createDefaultConfig(): AppConfigData {
  return {
    app_name: 'ScholarOS',
    version: '1.0.0',
    environment: 'development',
    debug: false,
    ai: {
      provider: 'ollama',
      base_url: process.env.OLLAMA_BASE_URL || 'http://localhost:11434',
      temperature: 0.0,
      timeout: 60.0,
      max_tokens: 4096,
    },
    models: {
      default_chat_model: 'qwen2.5:1.5b',
      default_research_model: 'qwen2.5:1.5b',
      default_embedding_model: 'all-minilm:latest',
    },
    rag: {
      default_strategy: 'hybrid',
      default_limit: 10,
      default_min_score: 0.0,
      default_max_tokens: 4000,
      timeout_seconds: 30.0,
      enable_metrics: true,
      enable_events: true,
    },
    retrieval: {
      default_strategy: 'hybrid',
      default_limit: 10,
      min_score_threshold: 0.0,
      semantic_weight: 0.5,
      keyword_weight: 0.5,
      rrf_k: 60,
      default_reranker: 'score',
      context_token_budget: 4000,
    },
    knowledge: {
      chunk_size: 1000,
      chunk_overlap: 200,
      auto_index: true,
      supported_formats: ['txt', 'md', 'pdf', 'json'],
      storage_backend: 'in-memory',
    },
    storage: {
      workspace: 'workspace',
      cache: '.cache',
      data: 'data',
      temp: '.temp',
    },
    plugins: {
      auto_load: true,
      sandbox_enabled: true,
    },
  };
}

export function getProviderEnvStatus(): Record<ProviderName, boolean> {
  return {
    mock: true,
    ollama: Boolean(process.env.OLLAMA_BASE_URL),
    openai: Boolean(process.env.OPENAI_API_KEY),
    anthropic: Boolean(process.env.ANTHROPIC_API_KEY),
    google: Boolean(process.env.GEMINI_API_KEY),
    openrouter: Boolean(process.env.OPENROUTER_API_KEY),
  };
}

export interface ConfigUpdatePayload {
  ai?: Partial<AppConfigData['ai']>;
  models?: Partial<AppConfigData['models']>;
  rag?: Partial<AppConfigData['rag']>;
  retrieval?: Partial<AppConfigData['retrieval']>;
  storage?: Partial<AppConfigData['storage']>;
}

export function validateConfigUpdate(updates: ConfigUpdatePayload): {
  valid: boolean;
  error: string | null;
} {
  if (updates.ai?.provider !== undefined) {
    if (!AVAILABLE_PROVIDERS.includes(updates.ai.provider)) {
      return {
        valid: false,
        error: `Unsupported provider '${updates.ai.provider}'. Valid options: ${AVAILABLE_PROVIDERS.join(', ')}`,
      };
    }
  }

  if (updates.ai?.base_url !== undefined) {
    const trimmed = updates.ai.base_url.trim();
    if (trimmed && !/^https?:\/\//i.test(trimmed)) {
      return {
        valid: false,
        error: 'Base URL must start with http:// or https://',
      };
    }
  }

  if (updates.ai?.temperature !== undefined) {
    const temp = Number(updates.ai.temperature);
    if (Number.isNaN(temp) || temp < 0 || temp > 2) {
      return {
        valid: false,
        error: 'Temperature must be between 0.0 and 2.0',
      };
    }
  }

  if (updates.models?.default_chat_model !== undefined) {
    if (!updates.models.default_chat_model.trim()) {
      return { valid: false, error: 'Chat model cannot be empty.' };
    }
  }

  if (updates.models?.default_research_model !== undefined) {
    if (!updates.models.default_research_model.trim()) {
      return { valid: false, error: 'Research model cannot be empty.' };
    }
  }

  if (updates.rag?.default_strategy !== undefined) {
    if (!VALID_STRATEGIES.includes(updates.rag.default_strategy)) {
      return {
        valid: false,
        error: `Invalid RAG strategy '${updates.rag.default_strategy}'.`,
      };
    }
  }

  if (updates.rag?.default_limit !== undefined) {
    const limit = Number(updates.rag.default_limit);
    if (!Number.isInteger(limit) || limit <= 0 || limit > 100) {
      return {
        valid: false,
        error: 'Result limit must be an integer between 1 and 100.',
      };
    }
  }

  if (updates.storage?.workspace !== undefined && !updates.storage.workspace.trim()) {
    return { valid: false, error: 'Workspace directory cannot be empty.' };
  }

  return { valid: true, error: null };
}
