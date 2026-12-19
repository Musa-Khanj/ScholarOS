import { useEffect, useState } from 'react';
import { api } from '../api.ts';
import type { DiagnosticsInfo, ProviderName, RetrievalStrategy } from '../types.ts';

interface SettingsViewProps {
  onRefreshInfo: () => void;
  onNotify: (message: string) => void;
}

const PROVIDERS: ProviderName[] = ['ollama', 'openai', 'anthropic', 'google', 'openrouter', 'mock'];

export function SettingsView({ onRefreshInfo, onNotify }: SettingsViewProps) {
  const [provider, setProvider] = useState<ProviderName>('ollama');
  const [baseUrl, setBaseUrl] = useState('http://localhost:11434');
  const [chatModel, setChatModel] = useState('qwen2.5:1.5b');
  const [researchModel, setResearchModel] = useState('qwen2.5:1.5b');
  const [strategy, setStrategy] = useState<RetrievalStrategy>('hybrid');
  const [resultLimit, setResultLimit] = useState('10');
  const [workspaceDir, setWorkspaceDir] = useState('workspace');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsInfo | null>(null);

  async function reload() {
    try {
      const [cfg, diag] = await Promise.all([api.getConfig(), api.getDiagnostics()]);
      setProvider(cfg.ai.provider);
      setBaseUrl(cfg.ai.base_url);
      setChatModel(cfg.models.default_chat_model);
      setResearchModel(cfg.models.default_research_model);
      setStrategy(cfg.rag.default_strategy);
      setResultLimit(String(cfg.rag.default_limit));
      setWorkspaceDir(cfg.storage.workspace);
      setDiagnostics(diag);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load settings');
    }
  }

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function buildUpdates() {
    return {
      ai: {
        provider,
        base_url: baseUrl.trim(),
      },
      models: {
        default_chat_model: chatModel.trim(),
        default_research_model: researchModel.trim(),
      },
      rag: {
        default_strategy: strategy,
        default_limit: Number(resultLimit.trim()),
      },
      storage: {
        workspace: workspaceDir.trim(),
      },
    };
  }

  async function handleSave() {
    try {
      const res = await api.saveConfig(buildUpdates());
      if (!res.valid) {
        setFeedback(res.error || 'Invalid configuration');
        return;
      }
      setFeedback('Saved.');
      onNotify('Settings saved');
      await reload();
      onRefreshInfo();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Save failed');
    }
  }

  async function handleRunDiagnostics() {
    try {
      const diag = await api.getDiagnostics();
      setDiagnostics(diag);
      onNotify('Diagnostics updated');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Diagnostics failed');
    }
  }

  return (
    <div className="page-scroll">
      <div className="page-container narrow">
        <div className="page-heading-block">
          <div>
            <h1 className="page-title">Settings</h1>
            <p className="page-subtitle">
              Configure your AI provider, default models, and retrieval preferences.
            </p>
          </div>
        </div>

        <section className="section-block">
          <h2 className="section-title">AI provider &amp; models</h2>
          <div className="settings-grid">
            <div className="field-group">
              <label htmlFor="cfg-provider" className="field-label">
                Provider
              </label>
              <select
                id="cfg-provider"
                className="field-select"
                value={provider}
                onChange={(e) => setProvider(e.target.value as ProviderName)}
              >
                {PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="cfg-url" className="field-label">
                Base URL
              </label>
              <input
                id="cfg-url"
                className="field-input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="cfg-chat-model" className="field-label">
                Chat model
              </label>
              <input
                id="cfg-chat-model"
                className="field-input"
                value={chatModel}
                onChange={(e) => setChatModel(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="cfg-research-model" className="field-label">
                Research model
              </label>
              <input
                id="cfg-research-model"
                className="field-input"
                value={researchModel}
                onChange={(e) => setResearchModel(e.target.value)}
              />
            </div>
          </div>
        </section>

        <hr className="section-divider" />

        <section className="section-block">
          <h2 className="section-title">Retrieval &amp; RAG</h2>
          <div className="settings-grid">
            <div className="field-group">
              <label htmlFor="cfg-strategy" className="field-label">
                Strategy
              </label>
              <select
                id="cfg-strategy"
                className="field-select"
                value={strategy}
                onChange={(e) => setStrategy(e.target.value as RetrievalStrategy)}
              >
                <option value="hybrid">Hybrid (RRF)</option>
                <option value="semantic">Semantic</option>
                <option value="keyword">Keyword</option>
                <option value="default">Default</option>
              </select>
            </div>

            <div className="field-group">
              <label htmlFor="cfg-limit" className="field-label">
                Result limit
              </label>
              <input
                id="cfg-limit"
                type="number"
                min={1}
                max={100}
                className="field-input tabular"
                value={resultLimit}
                onChange={(e) => setResultLimit(e.target.value)}
              />
            </div>

            <div className="field-group">
              <label htmlFor="cfg-workspace" className="field-label">
                Workspace directory
              </label>
              <input
                id="cfg-workspace"
                className="field-input"
                value={workspaceDir}
                onChange={(e) => setWorkspaceDir(e.target.value)}
              />
            </div>
          </div>

          <div className="inline-bar" style={{ marginTop: 6 }}>
            <button type="button" className="btn btn-primary" onClick={() => void handleSave()}>
              Save changes
            </button>
            <button type="button" className="btn" onClick={() => void handleRunDiagnostics()}>
              Refresh diagnostics
            </button>
            {feedback && <span className="feedback-line">{feedback}</span>}
          </div>
        </section>

        <hr className="section-divider" />

        <section className="section-block">
          <h2 className="section-title">Server provider status</h2>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            API credentials are read from server environment variables and never entered in the
            browser.
          </p>
          {diagnostics && (
            <div className="kv-list">
              {PROVIDERS.map((p) => (
                <div key={p} className="kv-row">
                  <span className="kv-key">{p}</span>
                  <span
                    className={`kv-val ${
                      p === 'mock' || diagnostics.provider_env_status[p] ? 'text-success' : 'muted'
                    }`}
                  >
                    {p === 'mock'
                      ? 'Built-in fallback'
                      : diagnostics.provider_env_status[p]
                        ? 'Configured'
                        : 'Not set'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {diagnostics && (
          <>
            <hr className="section-divider" />
            <section className="section-block">
              <h2 className="section-title">Diagnostics</h2>
              <div className="kv-list">
                <div className="kv-row">
                  <span className="kv-key">Health</span>
                  <span
                    className={`kv-val ${diagnostics.provider_healthy ? 'text-success' : 'text-warning'}`}
                  >
                    {diagnostics.provider_health_status}
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Details</span>
                  <span className="kv-val secondary">{diagnostics.provider_health_details}</span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Indexed documents</span>
                  <span className="kv-val">
                    {diagnostics.knowledge_stats.documents_count} docs ·{' '}
                    {diagnostics.knowledge_stats.chunks_count} chunks
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Retrieval cache</span>
                  <span className="kv-val">
                    {diagnostics.cache_stats.hits} hits · {diagnostics.cache_stats.misses} misses
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-key">Active plugins</span>
                  <span className="kv-val">
                    {diagnostics.plugins_stats.active} / {diagnostics.plugins_stats.total}
                  </span>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
