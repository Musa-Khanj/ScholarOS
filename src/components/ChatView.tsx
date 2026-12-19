import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { ArrowUp, BookOpen, Paperclip, Square, Telescope } from 'lucide-react';
import { api } from '../api.ts';
import type { ChatMessage, ProviderName, WorkflowStepRecord } from '../types.ts';

interface ChatViewProps {
  activeProvider: ProviderName;
  activeModel: string;
  documentsCount: number;
  onRefreshInfo: () => void;
  onNotify: (message: string) => void;
}

const SUGGESTIONS = [
  'Summarize the key concepts in my indexed documents',
  'Compare hybrid RRF retrieval vs keyword-only search',
  'Outline a literature review plan on quantum error correction',
];

export function ChatView({
  activeProvider,
  activeModel,
  documentsCount,
  onRefreshInfo,
  onNotify,
}: ChatViewProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [deepResearchMode, setDeepResearchMode] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [activeStage, setActiveStage] = useState<WorkflowStepRecord['name'] | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    api
      .getChatHistory()
      .then((res) => setMessages(res.messages))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, generating, activeStage]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  async function handleFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const ext = file.name.split('.').pop()?.toLowerCase() || 'txt';
      await api.addDocument({
        title: file.name,
        content: text,
        source: file.name,
        collection: 'default',
        format: ext,
      });
      onRefreshInfo();
      onNotify(`Added "${file.name}" to your Library`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'File import failed');
    } finally {
      e.target.value = '';
    }
  }

  async function submitPrompt(rawPrompt?: string) {
    const prompt = (rawPrompt ?? input).trim();
    if (!prompt || generating) return;

    setInput('');
    setGenerating(true);
    setActiveStage(deepResearchMode ? 'planning' : null);

    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`,
      sender: 'You',
      content: prompt,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMessage]);

    try {
      if (deepResearchMode) {
        const res = await api.streamResearch(prompt, (stage) => {
          setActiveStage(stage);
        });
        const citations = res.citations.map((c) => `${c.title} (${c.source})`);
        const assistantMessage: ChatMessage = {
          id: res.id,
          sender: 'ScholarOS',
          content: res.is_cancelled ? res.content : res.content,
          citations,
          model: res.model,
          provider: res.provider,
          timestamp: res.created_at,
        };
        setMessages((prev) => [...prev, assistantMessage]);
        onRefreshInfo();
      } else {
        const { message } = await api.sendChat(prompt);
        setMessages((prev) => [...prev, message]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'System',
          content: msg,
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setGenerating(false);
      setActiveStage(null);
    }
  }

  async function handleStop() {
    if (!generating || !deepResearchMode) return;
    try {
      await api.cancelResearch('Cancelled from chat');
    } catch {
      // Ignore cancel race
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitPrompt();
    }
  }

  const composerBox = (
    <div className="composer-container">
      <div className="composer-box">
        <textarea
          ref={textareaRef}
          className="composer-textarea"
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            deepResearchMode
              ? 'Describe a research topic to plan, retrieve, and synthesize...'
              : 'Ask anything or query your Library...'
          }
          disabled={generating}
        />
        <div className="composer-footer">
          <div className="composer-tools-left">
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.markdown,.json,.csv"
              style={{ display: 'none' }}
              onChange={(e) => void handleFileUpload(e)}
            />
            <button
              type="button"
              className="composer-chip-btn"
              onClick={() => fileInputRef.current?.click()}
              title="Import document to Knowledge Library"
            >
              <Paperclip size={14} />
              <span>Attach</span>
            </button>
            <button
              type="button"
              className={`composer-chip-btn${deepResearchMode ? ' active' : ''}`}
              onClick={() => setDeepResearchMode((prev) => !prev)}
            >
              <Telescope size={14} />
              <span>Deep Research</span>
            </button>
          </div>
          <div className="composer-tools-right">
            {generating && deepResearchMode ? (
              <button
                type="button"
                className="send-circle-btn"
                title="Stop research"
                aria-label="Stop research"
                onClick={() => void handleStop()}
              >
                <Square size={13} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className="send-circle-btn"
                title="Send message"
                aria-label="Send message"
                onClick={() => void submitPrompt()}
                disabled={generating || !input.trim()}
              >
                <ArrowUp size={17} strokeWidth={2.3} />
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="composer-caption">
        {activeProvider} · {activeModel} · {documentsCount}{' '}
        {documentsCount === 1 ? 'document' : 'documents'} in Library
      </div>
    </div>
  );

  return (
    <div className="chat-shell">
      {messages.length === 0 ? (
        <div className="chat-empty-state">
          <h1 className="chat-greeting">What are you researching today?</h1>
          {composerBox}
          <div className="suggestion-row">
            {SUGGESTIONS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="suggestion-btn"
                onClick={() => void submitPrompt(prompt)}
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="chat-thread">
            <div className="chat-thread-inner">
              {messages.map((msg) => {
                if (msg.sender === 'You') {
                  return (
                    <div key={msg.id} className="msg-user">
                      {msg.content}
                    </div>
                  );
                }

                return (
                  <div key={msg.id} className="msg-assistant">
                    <div className="msg-avatar" aria-hidden="true">
                      <BookOpen size={14} />
                    </div>
                    <div className={`msg-body${msg.sender === 'System' ? ' is-error' : ''}`}>
                      <div>{msg.content}</div>
                      {msg.citations && msg.citations.length > 0 && (
                        <div className="msg-sources">
                          <span>Sources:</span>
                          {msg.citations.map((cite, idx) => (
                            <span key={`${cite}-${idx}`}>
                              {idx > 0 ? '· ' : ''}
                              {cite}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {generating && (
                <div className="msg-assistant">
                  <div className="msg-avatar" aria-hidden="true">
                    <BookOpen size={14} />
                  </div>
                  <div className="msg-thinking">
                    {activeStage
                      ? `Researching — ${activeStage.charAt(0).toUpperCase() + activeStage.slice(1)}...`
                      : 'Thinking...'}
                  </div>
                </div>
              )}

              <div ref={threadEndRef} />
            </div>
          </div>

          <div className="composer-dock">{composerBox}</div>
        </>
      )}
    </div>
  );
}
