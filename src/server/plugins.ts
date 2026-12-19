import type { PluginInfo } from './types.ts';

/**
 * Port of scholaros/plugins/builtin/system_metrics.py and PluginManager lifecycle.
 */
export class PluginRegistry {
  private readonly plugins = new Map<string, PluginInfo>();

  constructor() {
    this.registerBuiltins();
  }

  private registerBuiltins(): void {
    const systemMetrics: PluginInfo = {
      id: 'system_metrics',
      name: 'System Metrics',
      version: '1.0.0',
      author: 'ScholarOS Core Team',
      description: 'Monitors and reports ScholarOS runtime metrics.',
      license: 'Apache-2.0',
      scholaros: '>=1.0.0',
      state: 'ACTIVE',
      permissions: ['container'],
      capabilities: ['telemetry', 'runtime_metrics'],
      sandbox: 'DefaultSandbox Enforced',
    };
    this.plugins.set(systemMetrics.id, systemMetrics);
  }

  listPlugins(): PluginInfo[] {
    return Array.from(this.plugins.values());
  }

  getPlugin(id: string): PluginInfo | null {
    return this.plugins.get(id) ?? null;
  }

  enablePlugin(id: string): PluginInfo | null {
    const plugin = this.plugins.get(id);
    if (!plugin) return null;
    plugin.state = 'ACTIVE';
    return plugin;
  }

  disablePlugin(id: string): PluginInfo | null {
    const plugin = this.plugins.get(id);
    if (!plugin) return null;
    plugin.state = 'DISABLED';
    return plugin;
  }

  discoverPlugins(): PluginInfo[] {
    // Re-verify builtin manifests are registered
    if (!this.plugins.has('system_metrics')) {
      this.registerBuiltins();
    }
    return this.listPlugins();
  }

  getOverview(): { total: number; active: number; status: string } {
    const all = this.listPlugins();
    const active = all.filter((p) => p.state === 'ACTIVE').length;
    return {
      total: all.length,
      active,
      status: 'Connected',
    };
  }
}
