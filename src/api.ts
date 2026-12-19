import type {
  AppConfigData,
  ChatMessage,
  DiagnosticsInfo,
  KnowledgeChunk,
  KnowledgeDocument,
  PluginInfo,
  ProviderName,
  ResearchResultData,
  RetrievalResultItem,
  RetrievalStrategy,
  SystemInfoResponse,
  WorkflowStepRecord,
} from './types.ts';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed with HTTP ${res.status}`);
  }
  return data;
}

export const api = {
  getInfo: () => requestJson<SystemInfoResponse>('/api/info'),
  getDiagnostics: () => requestJson<DiagnosticsInfo>('/api/diagnostics'),
  getConfig: () => requestJson<AppConfigData>('/api/config'),
  validateConfig: (updates: Record<string, unknown>) =>
    requestJson<{ valid: boolean; error: string | null }>('/api/config/validate', {
      method: 'POST',
      body: JSON.stringify(updates),
    }),
  saveConfig: (updates: Record<string, unknown>) =>
    requestJson<{ valid: boolean; error: string | null; config: AppConfigData }>('/api/config', {
      method: 'PUT',
      body: JSON.stringify(updates),
    }),
  switchProvider: (provider: ProviderName) =>
    requestJson<{ valid: boolean; error: string | null; config: AppConfigData }>(
      '/api/config/provider',
      {
        method: 'POST',
        body: JSON.stringify({ provider }),
      },
    ),

  getChatHistory: () => requestJson<{ messages: ChatMessage[] }>('/api/chat/history'),
  sendChat: (prompt: string) =>
    requestJson<{ message: ChatMessage; citations: string[] }>('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ prompt }),
    }),
  clearChat: () => requestJson<{ ok: boolean }>('/api/chat/clear', { method: 'POST' }),

  getRecentResearch: () => requestJson<{ items: ResearchResultData[] }>('/api/research/recent'),
  cancelResearch: (reason = 'User requested cancellation') =>
    requestJson<{ cancelled: boolean }>('/api/research/cancel', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  streamResearch: async (
    query: string,
    onStage: (stage: WorkflowStepRecord['name']) => void,
  ): Promise<ResearchResultData> => {
    const res = await fetch('/api/research/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    if (!res.ok || !res.body) {
      throw new Error(`Research request failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult: ResearchResultData | null = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() ?? '';

      for (const block of parts) {
        const lines = block.split('\n');
        let eventName = 'message';
        let dataRaw = '';
        for (const line of lines) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          if (line.startsWith('data:')) dataRaw += line.slice(5).trim();
        }
        if (!dataRaw) continue;
        const parsed = JSON.parse(dataRaw) as Record<string, unknown>;
        if (eventName === 'stage' && typeof parsed.stage === 'string') {
          onStage(parsed.stage as WorkflowStepRecord['name']);
        } else if (eventName === 'done') {
          finalResult = parsed as unknown as ResearchResultData;
        } else if (eventName === 'error') {
          throw new Error(String(parsed.error || 'Research workflow error'));
        }
      }
    }

    if (!finalResult) {
      throw new Error('Research stream ended without a result.');
    }
    return finalResult;
  },

  listDocuments: () =>
    requestJson<{
      documents: KnowledgeDocument[];
      overview: SystemInfoResponse['knowledge_overview'];
    }>('/api/knowledge/documents'),
  getDocument: (id: string) =>
    requestJson<{ document: KnowledgeDocument; chunks: KnowledgeChunk[] }>(
      `/api/knowledge/documents/${encodeURIComponent(id)}`,
    ),
  addDocument: (payload: {
    title: string;
    content: string;
    collection?: string;
    source?: string;
    format?: string;
  }) =>
    requestJson<{ document: KnowledgeDocument; chunks: KnowledgeChunk[] }>(
      '/api/knowledge/documents',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  removeDocument: (id: string) =>
    requestJson<{ removed: boolean }>(`/api/knowledge/documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  reindexKnowledge: () =>
    requestJson<{ chunks_indexed: number; overview: SystemInfoResponse['knowledge_overview'] }>(
      '/api/knowledge/reindex',
      { method: 'POST' },
    ),
  searchKnowledge: (query: string, strategy?: RetrievalStrategy, limit?: number) =>
    requestJson<{
      results: RetrievalResultItem[];
      strategy: RetrievalStrategy;
      latency_ms: number;
      cache: { size: number; hits: number; misses: number };
    }>('/api/knowledge/search', {
      method: 'POST',
      body: JSON.stringify({ query, strategy, limit }),
    }),

  listPlugins: () =>
    requestJson<{ plugins: PluginInfo[]; overview: SystemInfoResponse['plugins_overview'] }>(
      '/api/plugins',
    ),
  enablePlugin: (id: string) =>
    requestJson<PluginInfo>(`/api/plugins/${encodeURIComponent(id)}/enable`, { method: 'POST' }),
  disablePlugin: (id: string) =>
    requestJson<PluginInfo>(`/api/plugins/${encodeURIComponent(id)}/disable`, { method: 'POST' }),
  discoverPlugins: () =>
    requestJson<{ plugins: PluginInfo[]; count: number }>('/api/plugins/discover', {
      method: 'POST',
    }),
};
