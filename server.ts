import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { validateConfigUpdate, type ConfigUpdatePayload } from './src/server/config.ts';
import { ScholarOSRuntime } from './src/server/runtime.ts';
import type { ProviderName, RetrievalStrategy } from './src/server/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProd = process.env.NODE_ENV === 'production';
const portFlagIdx = process.argv.indexOf('--port');
const cliPort =
  portFlagIdx !== -1 && process.argv[portFlagIdx + 1]
    ? Number(process.argv[portFlagIdx + 1])
    : NaN;
const PORT =
  !Number.isNaN(cliPort) && cliPort > 0
    ? cliPort
    : isProd
      ? Number(process.env.PORT || 3000)
      : 3000;
const HOST = '0.0.0.0';

async function startServer(): Promise<void> {
  const app = express();
  const runtime = new ScholarOSRuntime();

  app.use(express.json({ limit: '10mb' }));

  // System & Diagnostics
  app.get('/api/info', async (_req, res) => {
    const info = await runtime.getSystemInfo();
    res.json(info);
  });

  app.get('/api/diagnostics', async (_req, res) => {
    const diag = await runtime.getDiagnostics();
    res.json(diag);
  });

  // Configuration
  app.get('/api/config', (_req, res) => {
    res.json(runtime.config);
  });

  app.post('/api/config/validate', (req, res) => {
    const updates = (req.body ?? {}) as ConfigUpdatePayload;
    res.json(validateConfigUpdate(updates));
  });

  app.put('/api/config', (req, res) => {
    const updates = (req.body ?? {}) as ConfigUpdatePayload;
    const outcome = runtime.updateConfig(updates);
    if (!outcome.valid) {
      res.status(400).json(outcome);
      return;
    }
    res.json(outcome);
  });

  app.post('/api/config/provider', (req, res) => {
    const provider = req.body?.provider as ProviderName;
    const outcome = runtime.setProvider(provider);
    if (!outcome.valid) {
      res.status(400).json(outcome);
      return;
    }
    res.json(outcome);
  });

  // Chat
  app.get('/api/chat/history', (_req, res) => {
    res.json({ messages: runtime.getChatHistory() });
  });

  app.post('/api/chat', async (req, res) => {
    const prompt = String(req.body?.prompt ?? '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Prompt cannot be empty.' });
      return;
    }
    try {
      const outcome = await runtime.chat(prompt);
      res.json(outcome);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Chat execution failed.' });
    }
  });

  app.post('/api/chat/clear', (_req, res) => {
    runtime.clearChat();
    res.json({ ok: true });
  });

  // Research Workflow (with SSE stage streaming and cancellation)
  app.get('/api/research/recent', (_req, res) => {
    res.json({ items: runtime.getRecentResearch() });
  });

  app.post('/api/research', async (req, res) => {
    const query = String(req.body?.query ?? '').trim();
    const strategy = req.body?.strategy as RetrievalStrategy | undefined;
    if (!query) {
      res.status(400).json({ error: 'Research query cannot be empty.' });
      return;
    }
    try {
      const result = await runtime.runResearch(query, strategy);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Research execution failed.' });
    }
  });

  app.post('/api/research/stream', async (req, res) => {
    const query = String(req.body?.query ?? '').trim();
    const strategy = req.body?.strategy as RetrievalStrategy | undefined;
    if (!query) {
      res.status(400).json({ error: 'Research query cannot be empty.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      const result = await runtime.runResearch(query, strategy, (stage) => {
        sendEvent('stage', { stage });
      });
      sendEvent('done', result);
    } catch (err) {
      sendEvent('error', { error: err instanceof Error ? err.message : 'Research failed.' });
    } finally {
      res.end();
    }
  });

  app.post('/api/research/cancel', (req, res) => {
    const reason = String(req.body?.reason ?? 'User requested cancellation');
    const cancelled = runtime.cancelActiveResearch(reason);
    res.json({ cancelled });
  });

  // Knowledge Library & Hybrid RAG
  app.get('/api/knowledge/documents', (_req, res) => {
    res.json({
      documents: runtime.knowledge.listDocuments(),
      overview: runtime.knowledge.getOverview(),
    });
  });

  app.get('/api/knowledge/documents/:id', (req, res) => {
    const found = runtime.knowledge.getDocument(req.params.id);
    if (!found) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    res.json(found);
  });

  app.post('/api/knowledge/documents', (req, res) => {
    const title = String(req.body?.title ?? '').trim();
    const content = String(req.body?.content ?? '').trim();
    const source = req.body?.source ? String(req.body.source) : undefined;
    const collection = req.body?.collection ? String(req.body.collection) : 'default';
    const format = req.body?.format ? String(req.body.format) : 'txt';
    if (!content) {
      res.status(400).json({ error: 'Document content cannot be empty.' });
      return;
    }
    const added = runtime.knowledge.addDocument({
      title: title || 'Untitled Document',
      content,
      source,
      collection,
      format,
      chunkSize: runtime.config.knowledge.chunk_size,
      chunkOverlap: runtime.config.knowledge.chunk_overlap,
    });
    res.status(201).json(added);
  });

  app.delete('/api/knowledge/documents/:id', (req, res) => {
    const removed = runtime.knowledge.removeDocument(req.params.id);
    if (!removed) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    res.json({ removed: true });
  });

  app.post('/api/knowledge/reindex', (_req, res) => {
    const chunks = runtime.knowledge.reindexAll(
      runtime.config.knowledge.chunk_size,
      runtime.config.knowledge.chunk_overlap,
    );
    res.json({ chunks_indexed: chunks, overview: runtime.knowledge.getOverview() });
  });

  app.post('/api/knowledge/search', (req, res) => {
    const query = String(req.body?.query ?? '').trim();
    const strategy = (req.body?.strategy as RetrievalStrategy) || runtime.config.rag.default_strategy;
    const limit = Number(req.body?.limit ?? runtime.config.rag.default_limit);
    if (!query) {
      res.json({ results: [], strategy });
      return;
    }
    const start = performance.now();
    const results = runtime.knowledge.search({
      query,
      strategy,
      limit,
      minScore: runtime.config.rag.default_min_score,
      rrfK: runtime.config.retrieval.rrf_k,
      keywordWeight: runtime.config.retrieval.keyword_weight,
      semanticWeight: runtime.config.retrieval.semantic_weight,
    });
    const latencyMs = Number((performance.now() - start).toFixed(2));
    res.json({
      results,
      strategy,
      latency_ms: latencyMs,
      cache: runtime.knowledge.getCacheStats(),
    });
  });

  // Plugins
  app.get('/api/plugins', (_req, res) => {
    res.json({
      plugins: runtime.plugins.listPlugins(),
      overview: runtime.plugins.getOverview(),
    });
  });

  app.get('/api/plugins/:id', (req, res) => {
    const plugin = runtime.plugins.getPlugin(req.params.id);
    if (!plugin) {
      res.status(404).json({ error: 'Plugin not found.' });
      return;
    }
    res.json(plugin);
  });

  app.post('/api/plugins/:id/enable', (req, res) => {
    const plugin = runtime.plugins.enablePlugin(req.params.id);
    if (!plugin) {
      res.status(404).json({ error: 'Plugin not found.' });
      return;
    }
    res.json(plugin);
  });

  app.post('/api/plugins/:id/disable', (req, res) => {
    const plugin = runtime.plugins.disablePlugin(req.params.id);
    if (!plugin) {
      res.status(404).json({ error: 'Plugin not found.' });
      return;
    }
    res.json(plugin);
  });

  app.post('/api/plugins/discover', (_req, res) => {
    const plugins = runtime.plugins.discoverPlugins();
    res.json({ plugins, count: plugins.length });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, host: HOST, port: PORT },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`ScholarOS web server running at http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ScholarOS server:', err);
  process.exit(1);
});
