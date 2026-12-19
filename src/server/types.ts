export type ProviderName =
  | 'mock'
  | 'ollama'
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'openrouter';

export type RetrievalStrategy = 'default' | 'hybrid' | 'semantic' | 'keyword';

export type StatusBarState = 'idle' | 'running' | 'completed' | 'cancelled' | 'failed';

export type PluginState = 'INITIALIZED' | 'ACTIVE' | 'DISABLED' | 'STOPPED';

export interface AppConfigData {
  app_name: string;
  version: string;
  environment: string;
  debug: boolean;
  ai: {
    provider: ProviderName;
    base_url: string;
    temperature: number;
    timeout: number;
    max_tokens: number;
  };
  models: {
    default_chat_model: string;
    default_research_model: string;
    default_embedding_model: string;
  };
  rag: {
    default_strategy: RetrievalStrategy;
    default_limit: number;
    default_min_score: number;
    default_max_tokens: number;
    timeout_seconds: number;
    enable_metrics: boolean;
    enable_events: boolean;
  };
  retrieval: {
    default_strategy: RetrievalStrategy;
    default_limit: number;
    min_score_threshold: number;
    semantic_weight: number;
    keyword_weight: number;
    rrf_k: number;
    default_reranker: string;
    context_token_budget: number;
  };
  knowledge: {
    chunk_size: number;
    chunk_overlap: number;
    auto_index: boolean;
    supported_formats: string[];
    storage_backend: string;
  };
  storage: {
    workspace: string;
    cache: string;
    data: string;
    temp: string;
  };
  plugins: {
    auto_load: boolean;
    sandbox_enabled: boolean;
  };
}

export interface KnowledgeChunk {
  id: string;
  document_id: string;
  index: number;
  content: string;
  token_count: number;
  start_char: number;
  end_char: number;
  metadata: Record<string, unknown>;
}

export interface KnowledgeDocument {
  id: string;
  title: string;
  content: string;
  source: string;
  collection: string;
  format: string;
  status: 'indexed' | 'pending';
  chunks_count: number;
  created_at: string;
  metadata: Record<string, unknown>;
}

export interface RetrievalProvenance {
  streams: string[];
  keyword_rank?: number;
  semantic_rank?: number;
  keyword_raw_score?: number;
  semantic_raw_score?: number;
  keyword_score?: number | null;
  semantic_score?: number | null;
}

export interface RetrievalResultItem {
  id: string;
  document_id: string;
  chunk_id: string | null;
  title: string;
  source: string;
  collection: string;
  content: string;
  score: number;
  raw_score: number;
  metadata: {
    provenance?: RetrievalProvenance;
    [key: string]: unknown;
  };
}

export interface ChatMessage {
  id: string;
  sender: 'You' | 'ScholarOS' | 'System';
  content: string;
  citations?: string[];
  model?: string;
  provider?: string;
  timestamp: string;
}

export interface CitationItem {
  title: string;
  source: string;
  url?: string | null;
}

export interface WorkflowStepRecord {
  name: 'planning' | 'retrieval' | 'analysis' | 'synthesis';
  status: 'pending' | 'running' | 'completed' | 'cancelled' | 'failed';
  duration_ms: number;
  summary?: string;
}

export interface ResearchPlanData {
  query: string;
  sub_questions: string[];
  strategy: RetrievalStrategy;
  limit_per_query: number;
  steps: string[];
}

export interface ResearchResultData {
  id: string;
  query: string;
  content: string;
  model: string;
  provider: string;
  latency_ms: number;
  is_cancelled: boolean;
  sources: string[];
  citations: CitationItem[];
  steps: WorkflowStepRecord[];
  plan: ResearchPlanData;
  created_at: string;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  license: string;
  scholaros: string;
  state: PluginState;
  permissions: string[];
  capabilities: string[];
  sandbox: string;
}

export interface ProviderHealthResult {
  provider: ProviderName;
  healthy: boolean;
  status: 'HEALTHY' | 'UNHEALTHY' | 'DEGRADED' | 'UNKNOWN';
  details: string;
  env_configured: boolean;
}

export interface DiagnosticsInfo {
  config_valid: boolean;
  config_error: string | null;
  active_provider: ProviderName;
  active_model: string;
  available_providers: ProviderName[];
  provider_env_status: Record<ProviderName, boolean>;
  provider_health_status: string;
  provider_health_details: string;
  provider_healthy: boolean;
  cache_stats: {
    size: number;
    hits: number;
    misses: number;
  };
  knowledge_stats: {
    documents_count: number;
    chunks_count: number;
    collections: string[];
  };
  plugins_stats: {
    total: number;
    active: number;
  };
}

export interface SystemInfoResponse {
  status: string;
  app_name: string;
  version: string;
  ai: boolean;
  rag: boolean;
  knowledge: boolean;
  plugins: boolean;
  active_provider: ProviderName;
  active_model: string;
  ai_status: {
    active_provider: ProviderName;
    active_model: string;
    provider_healthy: boolean;
    provider_health_status: string;
    available_providers: ProviderName[];
    env_configured: Record<ProviderName, boolean>;
  };
  knowledge_overview: {
    documents_count: number;
    chunks_count: number;
    collections: string[];
    status: string;
  };
  plugins_overview: {
    total: number;
    active: number;
    status: string;
  };
  recent_research: Array<{
    id: string;
    query: string;
    model: string;
    sources: string[];
    citations: CitationItem[];
    content: string;
    created_at: string;
  }>;
}
