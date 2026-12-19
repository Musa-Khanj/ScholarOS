import { randomUUID } from 'node:crypto';
import {
  AVAILABLE_PROVIDERS,
  createDefaultConfig,
  getProviderEnvStatus,
  validateConfigUpdate,
  type ConfigUpdatePayload,
} from './config.ts';
import { PluginRegistry } from './plugins.ts';
import { checkProviderHealth, generateCompletion } from './providers.ts';
import { KnowledgeStore } from './retrieval.ts';
import type {
  AppConfigData,
  ChatMessage,
  CitationItem,
  DiagnosticsInfo,
  ProviderName,
  ResearchPlanData,
  ResearchResultData,
  RetrievalResultItem,
  RetrievalStrategy,
  SystemInfoResponse,
  WorkflowStepRecord,
} from './types.ts';

/**
 * Port of scholaros/planner/research_planner.py _decompose_query
 */
export function decomposeResearchQuery(query: string): string[] {
  const cleaned = query.trim();
  if (/\s+(?:and|vs|versus)\s+/i.test(cleaned)) {
    const parts = cleaned
      .split(/\s+(?:and|vs|versus)\s+/i)
      .map((p) => p.trim().replace(/[?.]+$/, ''))
      .filter((p) => p.length > 3);
    if (parts.length > 1) {
      return parts.map((sq) => (sq.endsWith('?') ? sq : `${sq}?`));
    }
  }
  const base = cleaned.replace(/[?.]+$/, '');
  return [
    cleaned,
    `Key mechanisms and background of ${base}`,
    `Applications and empirical findings on ${base}`,
  ];
}

export class ScholarOSRuntime {
  config: AppConfigData;
  readonly knowledge = new KnowledgeStore();
  readonly plugins = new PluginRegistry();
  private chatHistory: ChatMessage[] = [];
  private recentResearch: ResearchResultData[] = [];
  private activeResearchCancel: { id: string; cancelled: boolean; reason: string; controller: AbortController } | null = null;
  private lastConfigError: string | null = null;

  constructor() {
    this.config = createDefaultConfig();
  }

  getChatHistory(): ChatMessage[] {
    return [...this.chatHistory];
  }

  clearChat(): void {
    this.chatHistory = [];
  }

  getRecentResearch(): ResearchResultData[] {
    return [...this.recentResearch];
  }

  async getSystemInfo(): Promise<SystemInfoResponse> {
    const health = await checkProviderHealth(this.config);
    const kOverview = this.knowledge.getOverview();
    const pOverview = this.plugins.getOverview();
    const envStatus = getProviderEnvStatus();

    return {
      status: 'READY',
      app_name: this.config.app_name,
      version: this.config.version,
      ai: true,
      rag: true,
      knowledge: true,
      plugins: true,
      active_provider: this.config.ai.provider,
      active_model: this.config.models.default_chat_model,
      ai_status: {
        active_provider: this.config.ai.provider,
        active_model: this.config.models.default_chat_model,
        provider_healthy: health.healthy,
        provider_health_status: health.status,
        available_providers: [...AVAILABLE_PROVIDERS],
        env_configured: envStatus,
      },
      knowledge_overview: kOverview,
      plugins_overview: pOverview,
      recent_research: this.recentResearch.slice(0, 5).map((r) => ({
        id: r.id,
        query: r.query,
        model: r.model,
        sources: r.sources,
        citations: r.citations,
        content: r.content,
        created_at: r.created_at,
      })),
    };
  }

  async getDiagnostics(): Promise<DiagnosticsInfo> {
    const health = await checkProviderHealth(this.config);
    const kOverview = this.knowledge.getOverview();
    const pOverview = this.plugins.getOverview();
    return {
      config_valid: this.lastConfigError === null,
      config_error: this.lastConfigError,
      active_provider: this.config.ai.provider,
      active_model: this.config.models.default_chat_model,
      available_providers: [...AVAILABLE_PROVIDERS],
      provider_env_status: getProviderEnvStatus(),
      provider_health_status: health.status,
      provider_health_details: health.details,
      provider_healthy: health.healthy,
      cache_stats: this.knowledge.getCacheStats(),
      knowledge_stats: {
        documents_count: kOverview.documents_count,
        chunks_count: kOverview.chunks_count,
        collections: kOverview.collections,
      },
      plugins_stats: {
        total: pOverview.total,
        active: pOverview.active,
      },
    };
  }

  updateConfig(updates: ConfigUpdatePayload): { valid: boolean; error: string | null; config: AppConfigData } {
    const validation = validateConfigUpdate(updates);
    if (!validation.valid) {
      this.lastConfigError = validation.error;
      return { valid: false, error: validation.error, config: this.config };
    }
    this.lastConfigError = null;
    if (updates.ai) {
      this.config.ai = { ...this.config.ai, ...updates.ai };
    }
    if (updates.models) {
      this.config.models = { ...this.config.models, ...updates.models };
    }
    if (updates.rag) {
      this.config.rag = { ...this.config.rag, ...updates.rag };
      this.config.retrieval.default_strategy = this.config.rag.default_strategy;
      this.config.retrieval.default_limit = this.config.rag.default_limit;
    }
    if (updates.retrieval) {
      this.config.retrieval = { ...this.config.retrieval, ...updates.retrieval };
    }
    if (updates.storage) {
      this.config.storage = { ...this.config.storage, ...updates.storage };
    }
    return { valid: true, error: null, config: this.config };
  }

  setProvider(provider: ProviderName): { valid: boolean; error: string | null; config: AppConfigData } {
    return this.updateConfig({ ai: { provider } });
  }

  async chat(prompt: string): Promise<{ message: ChatMessage; citations: string[] }> {
    const userMsg: ChatMessage = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      sender: 'You',
      content: prompt,
      timestamp: new Date().toISOString(),
    };
    this.chatHistory.push(userMsg);

    const retrieved = this.knowledge.search({
      query: prompt,
      strategy: this.config.rag.default_strategy,
      limit: Math.min(5, this.config.rag.default_limit),
    });

    const historyForModel = this.chatHistory
      .filter((m) => m.sender !== 'System')
      .slice(-8)
      .map((m) => ({
        role: (m.sender === 'You' ? 'user' : 'assistant') as 'user' | 'assistant',
        content: m.content,
      }));

    const out = await generateCompletion({
      prompt,
      history: historyForModel,
      contextResults: retrieved,
      model: this.config.models.default_chat_model,
      config: this.config,
    });

    const citations = Array.from(new Set(retrieved.map((r) => `${r.title} (${r.source})`)));
    const assistantMsg: ChatMessage = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      sender: 'ScholarOS',
      content: out.content,
      citations,
      model: out.model,
      provider: out.provider,
      timestamp: new Date().toISOString(),
    };
    this.chatHistory.push(assistantMsg);
    return { message: assistantMsg, citations };
  }

  cancelActiveResearch(reason = 'User requested cancellation'): boolean {
    if (!this.activeResearchCancel || this.activeResearchCancel.cancelled) {
      return false;
    }
    this.activeResearchCancel.cancelled = true;
    this.activeResearchCancel.reason = reason;
    this.activeResearchCancel.controller.abort();
    return true;
  }

  async runResearch(
    query: string,
    strategyOverride?: RetrievalStrategy,
    onStage?: (stage: WorkflowStepRecord['name']) => void,
  ): Promise<ResearchResultData> {
    const startTime = performance.now();
    const runId = `res-${randomUUID().slice(0, 8)}`;
    const cancelToken = {
      id: runId,
      cancelled: false,
      reason: '',
      controller: new AbortController(),
    };
    this.activeResearchCancel = cancelToken;

    const strategy: RetrievalStrategy = strategyOverride ?? this.config.rag.default_strategy;
    const steps: WorkflowStepRecord[] = [];

    const makeCancelledResult = (plan: ResearchPlanData): ResearchResultData => {
      const result: ResearchResultData = {
        id: runId,
        query,
        content: `[Workflow Cancelled] ${cancelToken.reason || 'Operation was cancelled'}`,
        model: 'cancelled',
        provider: this.config.ai.provider,
        latency_ms: Number((performance.now() - startTime).toFixed(1)),
        is_cancelled: true,
        sources: [],
        citations: [],
        steps,
        plan,
        created_at: new Date().toISOString(),
      };
      this.recentResearch.unshift(result);
      if (this.recentResearch.length > 20) this.recentResearch.pop();
      return result;
    };

    try {
      // Stage 1: Planning
      const tPlan = performance.now();
      onStage?.('planning');
      const subQuestions = decomposeResearchQuery(query);
      const plan: ResearchPlanData = {
        query,
        sub_questions: subQuestions,
        strategy,
        limit_per_query: Math.min(5, this.config.rag.default_limit),
        steps: ['retrieve_knowledge', 'analyze_evidence', 'synthesize_findings'],
      };
      steps.push({
        name: 'planning',
        status: 'completed',
        duration_ms: Number((performance.now() - tPlan).toFixed(2)),
        summary: `Generated ${subQuestions.length} sub-questions`,
      });
      if (cancelToken.cancelled) return makeCancelledResult(plan);

      // Stage 2: Retrieval
      const tRet = performance.now();
      onStage?.('retrieval');
      const seenKeys = new Set<string>();
      const allResults: RetrievalResultItem[] = [];
      for (const subQ of plan.sub_questions) {
        if (cancelToken.cancelled) break;
        const hits = this.knowledge.search({
          query: subQ,
          strategy: plan.strategy,
          limit: plan.limit_per_query,
        });
        for (const hit of hits) {
          const key = hit.chunk_id ?? hit.document_id;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            allResults.push(hit);
          }
        }
      }
      steps.push({
        name: 'retrieval',
        status: cancelToken.cancelled ? 'cancelled' : 'completed',
        duration_ms: Number((performance.now() - tRet).toFixed(2)),
        summary: `Retrieved ${allResults.length} unique passage(s)`,
      });
      if (cancelToken.cancelled) return makeCancelledResult(plan);

      // Stage 3: Evidence Analysis
      const tAna = performance.now();
      onStage?.('analysis');
      const uniqueDocs = new Set(allResults.map((r) => r.document_id));
      steps.push({
        name: 'analysis',
        status: 'completed',
        duration_ms: Number((performance.now() - tAna).toFixed(2)),
        summary: `Analyzed ${allResults.length} passage(s) across ${uniqueDocs.size} document(s)`,
      });
      if (cancelToken.cancelled) return makeCancelledResult(plan);

      // Stage 4: Synthesis
      const tSyn = performance.now();
      onStage?.('synthesis');
      const synthesisPrompt = [
        `Research Topic: ${query}`,
        `Sub-questions explored:\n${subQuestions.map((sq, i) => `${i + 1}. ${sq}`).join('\n')}`,
        'Provide a concise, well-structured research synthesis citing the retrieved context.',
      ].join('\n\n');

      const out = await generateCompletion({
        prompt: synthesisPrompt,
        contextResults: allResults,
        model: this.config.models.default_research_model,
        config: this.config,
        signal: cancelToken.controller.signal,
      });

      if (cancelToken.cancelled) {
        steps.push({
          name: 'synthesis',
          status: 'cancelled',
          duration_ms: Number((performance.now() - tSyn).toFixed(2)),
        });
        return makeCancelledResult(plan);
      }

      steps.push({
        name: 'synthesis',
        status: 'completed',
        duration_ms: Number((performance.now() - tSyn).toFixed(2)),
        summary: `Synthesized with ${out.provider}:${out.model}`,
      });

      const seenCitations = new Set<string>();
      const citations: CitationItem[] = [];
      for (const r of allResults) {
        if (!seenCitations.has(r.document_id)) {
          seenCitations.add(r.document_id);
          citations.push({
            title: r.title,
            source: r.source,
            url: null,
          });
        }
      }

      const result: ResearchResultData = {
        id: runId,
        query,
        content: out.content,
        model: out.model,
        provider: out.provider,
        latency_ms: Number((performance.now() - startTime).toFixed(1)),
        is_cancelled: false,
        sources: citations.map((c) => `${c.title} — ${c.source}`),
        citations,
        steps,
        plan,
        created_at: new Date().toISOString(),
      };
      this.recentResearch.unshift(result);
      if (this.recentResearch.length > 20) this.recentResearch.pop();
      return result;
    } finally {
      if (this.activeResearchCancel?.id === runId) {
        this.activeResearchCancel = null;
      }
    }
  }
}
