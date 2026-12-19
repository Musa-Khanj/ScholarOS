import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  Info,
  MessageSquare,
  Moon,
  PanelLeft,
  PanelLeftClose,
  Plus,
  Puzzle,
  Settings,
  Sun,
  Telescope,
} from 'lucide-react';
import { api } from './api.ts';
import { AboutModal } from './components/AboutModal.tsx';
import { ChatView } from './components/ChatView.tsx';
import { LibraryView } from './components/LibraryView.tsx';
import { PluginsView } from './components/PluginsView.tsx';
import { ResearchView } from './components/ResearchView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import type {
  ProviderName,
  ResearchResultData,
  SystemInfoResponse,
  WorkspaceViewId,
} from './types.ts';

const NAV_ITEMS: Array<{ id: WorkspaceViewId; label: string; icon: typeof MessageSquare }> = [
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'research', label: 'Research', icon: Telescope },
  { id: 'library', label: 'Library', icon: BookOpen },
  { id: 'plugins', label: 'Plugins', icon: Puzzle },
];

const PROVIDERS: ProviderName[] = ['ollama', 'openai', 'anthropic', 'google', 'openrouter', 'mock'];

export function App() {
  const [activeView, setActiveView] = useState<WorkspaceViewId>('chat');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [info, setInfo] = useState<SystemInfoResponse | null>(null);
  const [recentResearch, setRecentResearch] = useState<ResearchResultData[]>([]);
  const [selectedResearch, setSelectedResearch] = useState<ResearchResultData | null>(null);
  const [chatResetKey, setChatResetKey] = useState(0);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => {
      setNotice((curr) => (curr === message ? null : curr));
    }, 3200);
  }, []);

  const refreshInfo = useCallback(async () => {
    try {
      const [sys, recent] = await Promise.all([api.getInfo(), api.getRecentResearch()]);
      setInfo(sys);
      setRecentResearch(recent.items);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Unable to reach ScholarOS server');
    }
  }, [showNotice]);

  useEffect(() => {
    void refreshInfo();
  }, [refreshInfo]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (window.innerWidth <= 860) {
      setSidebarOpen(false);
    }
  }, []);

  async function handleNewChat() {
    try {
      await api.clearChat();
      setChatResetKey((k) => k + 1);
      setActiveView('chat');
      if (window.innerWidth <= 860) setSidebarOpen(false);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Failed to start new chat');
    }
  }

  async function handleSwitchProvider(next: ProviderName) {
    try {
      await api.switchProvider(next);
      await refreshInfo();
      showNotice(`Switched provider to ${next}`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Could not switch provider');
    }
  }

  function handleNavigate(view: WorkspaceViewId) {
    setActiveView(view);
    if (window.innerWidth <= 860) setSidebarOpen(false);
  }

  function handleOpenRecentResearch(item: ResearchResultData) {
    setSelectedResearch(item);
    setActiveView('research');
    if (window.innerWidth <= 860) setSidebarOpen(false);
  }

  const activeProvider = info?.active_provider ?? 'ollama';
  const activeModel = info?.active_model ?? 'qwen2.5:1.5b';

  const viewTitleMap: Record<WorkspaceViewId, string> = {
    chat: 'Chat',
    research: 'Research',
    library: 'Library',
    plugins: 'Plugins',
    settings: 'Settings',
  };

  return (
    <div className="app-shell">
      {sidebarOpen && (
        <div
          className="sidebar-backdrop"
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {sidebarOpen && (
        <aside className="sidebar" aria-label="Workspace Sidebar">
          <div className="sidebar-top">
            <span className="brand-mark">ScholarOS</span>
            <button
              type="button"
              className="icon-btn"
              title="Close sidebar"
              aria-label="Close sidebar"
              onClick={() => setSidebarOpen(false)}
            >
              <PanelLeftClose size={18} />
            </button>
          </div>

          <button type="button" className="new-chat-btn" onClick={() => void handleNewChat()}>
            <Plus size={16} />
            <span>New chat</span>
          </button>

          <nav className="sidebar-nav" aria-label="Primary Navigation">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className={`nav-item${activeView === id ? ' active' : ''}`}
                onClick={() => handleNavigate(id)}
              >
                <Icon size={16} />
                <span>{label}</span>
              </button>
            ))}
          </nav>

          <div className="sidebar-section">
            <div className="sidebar-section-label">Recent research</div>
            <div className="sidebar-history-list">
              {recentResearch.length === 0 ? (
                <div className="muted" style={{ padding: '4px 10px', fontSize: 12.5 }}>
                  No research runs yet
                </div>
              ) : (
                recentResearch.slice(0, 10).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="history-item"
                    title={item.query}
                    onClick={() => handleOpenRecentResearch(item)}
                  >
                    {item.query}
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="sidebar-footer">
            <button
              type="button"
              className="nav-item"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
              <span>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
            </button>
            <button
              type="button"
              className={`nav-item${activeView === 'settings' ? ' active' : ''}`}
              onClick={() => handleNavigate('settings')}
            >
              <Settings size={16} />
              <span>Settings</span>
            </button>
            <button type="button" className="nav-item" onClick={() => setAboutOpen(true)}>
              <Info size={16} />
              <span>About</span>
            </button>
          </div>
        </aside>
      )}

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            {!sidebarOpen && (
              <button
                type="button"
                className="icon-btn"
                title="Open sidebar"
                aria-label="Open sidebar"
                onClick={() => setSidebarOpen(true)}
              >
                <PanelLeft size={18} />
              </button>
            )}
            {activeView === 'chat' ? (
              <div className="model-select-wrap">
                <select
                  aria-label="Active AI provider"
                  className="model-native-select"
                  value={activeProvider}
                  onChange={(e) => void handleSwitchProvider(e.target.value as ProviderName)}
                >
                  {PROVIDERS.map((p) => (
                    <option key={p} value={p}>
                      ScholarOS · {p}
                    </option>
                  ))}
                </select>
                <ChevronDown size={15} className="model-select-chevron" />
              </div>
            ) : (
              <span className="topbar-title">{viewTitleMap[activeView]}</span>
            )}
          </div>

          <div className="topbar-right">
            {activeView === 'chat' && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void handleNewChat()}
              >
                <Plus size={15} />
                <span>New chat</span>
              </button>
            )}
          </div>
        </header>

        <main className="workspace-area">
          {activeView === 'chat' && (
            <ChatView
              key={chatResetKey}
              activeProvider={activeProvider}
              activeModel={activeModel}
              documentsCount={info?.knowledge_overview.documents_count ?? 0}
              onRefreshInfo={() => void refreshInfo()}
              onNotify={showNotice}
            />
          )}
          {activeView === 'research' && (
            <ResearchView
              initialResult={selectedResearch}
              onRefreshInfo={() => void refreshInfo()}
              onNotify={showNotice}
            />
          )}
          {activeView === 'library' && (
            <LibraryView onRefreshInfo={() => void refreshInfo()} onNotify={showNotice} />
          )}
          {activeView === 'plugins' && (
            <PluginsView onRefreshInfo={() => void refreshInfo()} onNotify={showNotice} />
          )}
          {activeView === 'settings' && (
            <SettingsView onRefreshInfo={() => void refreshInfo()} onNotify={showNotice} />
          )}
        </main>
      </div>

      {notice && (
        <div className="toast-notice" role="status">
          {notice}
        </div>
      )}

      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </div>
  );
}
