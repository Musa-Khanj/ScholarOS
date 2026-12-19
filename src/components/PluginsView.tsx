import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../api.ts';
import type { PluginInfo } from '../types.ts';

interface PluginsViewProps {
  onRefreshInfo: () => void;
  onNotify: (message: string) => void;
}

export function PluginsView({ onRefreshInfo, onNotify }: PluginsViewProps) {
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  async function refreshPlugins() {
    try {
      const res = await api.listPlugins();
      setPlugins(res.plugins);
      if (res.plugins.length > 0 && (!selectedId || !res.plugins.some((p) => p.id === selectedId))) {
        setSelectedId(res.plugins[0].id);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load plugins');
    }
  }

  useEffect(() => {
    void refreshPlugins();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = plugins.find((p) => p.id === selectedId) ?? null;

  async function handleDiscover() {
    try {
      const res = await api.discoverPlugins();
      setPlugins(res.plugins);
      onNotify(`Found ${res.count} plugin(s)`);
      onRefreshInfo();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Discovery failed');
    }
  }

  async function handleToggle(plugin: PluginInfo) {
    try {
      if (plugin.state === 'ACTIVE') {
        await api.disablePlugin(plugin.id);
        onNotify(`Disabled ${plugin.name}`);
      } else {
        await api.enablePlugin(plugin.id);
        onNotify(`Enabled ${plugin.name}`);
      }
      await refreshPlugins();
      onRefreshInfo();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to toggle plugin');
    }
  }

  return (
    <div className="page-scroll">
      <div className="page-container narrow">
        <div className="page-heading-block">
          <div>
            <h1 className="page-title">Plugins</h1>
            <p className="page-subtitle">
              Manage sandboxed extensions and inspect declared permissions.
            </p>
          </div>
          <button type="button" className="btn" onClick={() => void handleDiscover()}>
            <RefreshCw size={14} />
            <span>Discover</span>
          </button>
        </div>

        <div className="clean-table-wrap">
          <table className="clean-table">
            <thead>
              <tr>
                <th>Plugin</th>
                <th>Version</th>
                <th>Status</th>
                <th className="num">Action</th>
              </tr>
            </thead>
            <tbody>
              {plugins.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted" style={{ cursor: 'default' }}>
                    No plugins registered.
                  </td>
                </tr>
              ) : (
                plugins.map((plugin) => (
                  <tr
                    key={plugin.id}
                    className={selectedId === plugin.id ? 'selected' : ''}
                    onClick={() => setSelectedId(plugin.id)}
                  >
                    <td>
                      <div style={{ fontWeight: 500 }}>{plugin.name}</div>
                      <div className="muted" style={{ fontSize: 12.5 }}>
                        {plugin.description}
                      </div>
                    </td>
                    <td className="tabular secondary">{plugin.version}</td>
                    <td className={plugin.state === 'ACTIVE' ? 'text-success' : 'muted'}>
                      {plugin.state === 'ACTIVE' ? 'Active' : 'Disabled'}
                    </td>
                    <td className="num">
                      <button
                        type="button"
                        className="btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggle(plugin);
                        }}
                      >
                        {plugin.state === 'ACTIVE' ? 'Disable' : 'Enable'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {selected && (
          <section className="section-block">
            <h2 className="section-title">{selected.name} details</h2>
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">Identifier</span>
                <span className="kv-val mono">{selected.id}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Author</span>
                <span className="kv-val">{selected.author}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">License</span>
                <span className="kv-val">{selected.license}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Permissions</span>
                <span className="kv-val">{selected.permissions.join(', ')}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Capabilities</span>
                <span className="kv-val">{selected.capabilities.join(', ')}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Sandbox</span>
                <span className="kv-val">{selected.sandbox}</span>
              </div>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
