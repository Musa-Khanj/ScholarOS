export type {
  AppConfigData,
  ChatMessage,
  CitationItem,
  DiagnosticsInfo,
  KnowledgeChunk,
  KnowledgeDocument,
  PluginInfo,
  PluginState,
  ProviderHealthResult,
  ProviderName,
  ResearchPlanData,
  ResearchResultData,
  RetrievalProvenance,
  RetrievalResultItem,
  RetrievalStrategy,
  StatusBarState,
  SystemInfoResponse,
  WorkflowStepRecord,
} from './server/types.ts';

export type WorkspaceViewId =
  | 'chat'
  | 'research'
  | 'library'
  | 'plugins'
  | 'settings';
