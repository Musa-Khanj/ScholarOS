import { useEffect, useState } from 'react';
import { ArrowUp, Check, Square } from 'lucide-react';
import { api } from '../api.ts';
import type { ResearchResultData, WorkflowStepRecord } from '../types.ts';

interface ResearchViewProps {
  initialResult: ResearchResultData | null;
  onRefreshInfo: () => void;
  onNotify: (message: string) => void;
}

const STAGES: WorkflowStepRecord['name'][] = ['planning', 'retrieval', 'analysis', 'synthesis'];

export function ResearchView({ initialResult, onRefreshInfo, onNotify }: ResearchViewProps) {
  const [query, setQuery] = useState(initialResult?.query ?? '');
  const [running, setRunning] = useState(false);
  const [activeStage, setActiveStage] = useState<WorkflowStepRecord['name'] | null>(null);
  const [completedStages, setCompletedStages] = useState<Set<WorkflowStepRecord['name']>>(
    new Set(),
  );
  const [result, setResult] = useState<ResearchResultData | null>(initialResult);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (initialResult) {
      setResult(initialResult);
      setQuery(initialResult.query);
      setErrorText(null);
      if (!initialResult.is_cancelled) {
        setCompletedStages(new Set(STAGES));
      } else {
        setCompletedStages(new Set());
      }
    }
  }, [initialResult]);

  async function handleRun() {
    const trimmed = query.trim();
    if (!trimmed || running) return;

    setRunning(true);
    setErrorText(null);
    setResult(null);
    setCompletedStages(new Set());
    setActiveStage('planning');

    try {
      const res = await api.streamResearch(trimmed, (stage) => {
        setActiveStage(stage);
        setCompletedStages((prev) => {
          const next = new Set(prev);
          const idx = STAGES.indexOf(stage);
          for (let i = 0; i < idx; i += 1) next.add(STAGES[i]);
          return next;
        });
      });

      setResult(res);
      setActiveStage(null);
      if (res.is_cancelled) {
        onNotify('Research cancelled');
      } else {
        setCompletedStages(new Set(STAGES));
      }
      onRefreshInfo();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Research execution failed';
      setActiveStage(null);
      setErrorText(msg);
      onNotify(msg);
    } finally {
      setRunning(false);
    }
  }

  async function handleCancel() {
    if (!running) return;
    try {
      await api.cancelResearch('User requested cancellation');
    } catch {
      // Ignore cancel race
    }
  }

  return (
    <div className="page-scroll">
      <div className="page-container narrow">
        <div className="page-heading-block">
          <div>
            <h1 className="page-title">Deep Research</h1>
            <p className="page-subtitle">
              Decompose a question, retrieve grounded passages, and synthesize a cited report.
            </p>
          </div>
        </div>

        <div className="composer-box">
          <textarea
            className="composer-textarea"
            rows={2}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleRun();
              }
            }}
            placeholder="Enter a research question or topic..."
            disabled={running}
          />
          <div className="composer-footer">
            <span className="muted" style={{ fontSize: 12.5 }}>
              4-stage workflow · planning, retrieval, analysis, synthesis
            </span>
            {running ? (
              <button
                type="button"
                className="send-circle-btn"
                title="Cancel research"
                aria-label="Cancel research"
                onClick={() => void handleCancel()}
              >
                <Square size={13} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className="send-circle-btn"
                title="Run research"
                aria-label="Run research"
                onClick={() => void handleRun()}
                disabled={!query.trim()}
              >
                <ArrowUp size={17} strokeWidth={2.3} />
              </button>
            )}
          </div>
        </div>

        {(running || result) && (
          <div className="stage-track" aria-label="Research progress">
            {STAGES.map((stage) => {
              const isActive = running && activeStage === stage;
              const isDone = completedStages.has(stage) && !result?.is_cancelled;
              const stepRecord = result?.steps.find((s) => s.name === stage);
              const cls = isActive
                ? 'stage-step active'
                : stepRecord?.status === 'cancelled'
                  ? 'stage-step cancelled'
                  : isDone
                    ? 'stage-step done'
                    : 'stage-step';
              return (
                <span key={stage} className={cls}>
                  {isDone && <Check size={14} />}
                  <span>{stage.charAt(0).toUpperCase() + stage.slice(1)}</span>
                  {stepRecord && (
                    <span className="muted tabular" style={{ fontSize: 12 }}>
                      {stepRecord.duration_ms.toFixed(1)} ms
                    </span>
                  )}
                </span>
              );
            })}
          </div>
        )}

        {errorText && <div className="text-danger">{errorText}</div>}

        {!running && !errorText && !result && (
          <div className="muted" style={{ paddingTop: 12 }}>
            Submit a topic above to run the multi-stage workflow. Past runs appear in the sidebar.
          </div>
        )}

        {running && !result && (
          <div className="secondary" style={{ paddingTop: 8 }}>
            Working on “{query}”...
          </div>
        )}

        {result && result.is_cancelled && (
          <div className="section-block">
            <h2 className="section-title text-warning">Research cancelled</h2>
            <p className="secondary" style={{ margin: 0 }}>
              {result.content}
            </p>
          </div>
        )}

        {result && !result.is_cancelled && (
          <article className="section-block">
            <div className="meta-line">
              <span>{result.provider}</span>
              <span aria-hidden="true">·</span>
              <span>{result.model}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular">{result.latency_ms.toFixed(1)} ms</span>
            </div>

            <div className="report-prose">{result.content}</div>

            {result.plan?.sub_questions.length > 0 && (
              <>
                <hr className="section-divider" />
                <div className="section-block">
                  <h2 className="section-title">Sub-questions explored</h2>
                  <div className="citation-list">
                    {result.plan.sub_questions.map((sq, idx) => (
                      <div key={sq}>
                        {idx + 1}. {sq}
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}

            {result.citations.length > 0 && (
              <>
                <hr className="section-divider" />
                <div className="section-block">
                  <h2 className="section-title">Sources</h2>
                  <div className="citation-list">
                    {result.citations.map((cite, idx) => (
                      <div key={`${cite.title}-${idx}`}>
                        {idx + 1}. {cite.title} — <span className="muted">{cite.source}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </article>
        )}
      </div>
    </div>
  );
}
