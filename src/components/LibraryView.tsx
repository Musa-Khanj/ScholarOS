import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { FilePlus2, RefreshCw, Search, Trash2, Upload } from 'lucide-react';
import { api } from '../api.ts';
import type {
  KnowledgeChunk,
  KnowledgeDocument,
  RetrievalResultItem,
  RetrievalStrategy,
} from '../types.ts';

interface LibraryViewProps {
  onRefreshInfo: () => void;
  onNotify: (message: string) => void;
}

export function LibraryView({ onRefreshInfo, onNotify }: LibraryViewProps) {
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<KnowledgeDocument | null>(null);
  const [selectedChunks, setSelectedChunks] = useState<KnowledgeChunk[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [strategy, setStrategy] = useState<RetrievalStrategy>('hybrid');
  const [results, setResults] = useState<RetrievalResultItem[]>([]);
  const [searchMeta, setSearchMeta] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<'preview' | 'search'>('preview');
  const [showAddModal, setShowAddModal] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newCollection, setNewCollection] = useState('default');
  const [newContent, setNewContent] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function loadDocuments() {
    try {
      const res = await api.listDocuments();
      setDocuments(res.documents);
      if (selectedId && !res.documents.some((d) => d.id === selectedId)) {
        setSelectedId(null);
        setSelectedDoc(null);
        setSelectedChunks([]);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load library');
    }
  }

  useEffect(() => {
    void loadDocuments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSelectDoc(docId: string) {
    setSelectedId(docId);
    setRightTab('preview');
    try {
      const found = await api.getDocument(docId);
      setSelectedDoc(found.document);
      setSelectedChunks(found.chunks);
    } catch {
      setSelectedDoc(null);
      setSelectedChunks([]);
    }
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const ext = file.name.split('.').pop()?.toLowerCase() || 'txt';
      const added = await api.addDocument({
        title: file.name,
        content: text,
        source: file.name,
        collection: 'default',
        format: ext,
      });
      onNotify(`Imported "${file.name}"`);
      await loadDocuments();
      await handleSelectDoc(added.document.id);
      onRefreshInfo();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Import failed');
    } finally {
      e.target.value = '';
    }
  }

  async function handleAddTextSubmit() {
    if (!newContent.trim()) return;
    try {
      const added = await api.addDocument({
        title: newTitle.trim() || 'Untitled Note',
        content: newContent.trim(),
        collection: newCollection.trim() || 'default',
        format: 'txt',
      });
      setShowAddModal(false);
      setNewTitle('');
      setNewContent('');
      setNewCollection('default');
      onNotify(`Added "${added.document.title}"`);
      await loadDocuments();
      await handleSelectDoc(added.document.id);
      onRefreshInfo();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to add document');
    }
  }

  async function handleRemove() {
    if (!selectedId) return;
    try {
      await api.removeDocument(selectedId);
      setSelectedId(null);
      setSelectedDoc(null);
      setSelectedChunks([]);
      onNotify('Document removed');
      await loadDocuments();
      onRefreshInfo();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Remove failed');
    }
  }

  async function handleReindex() {
    try {
      const res = await api.reindexKnowledge();
      onNotify(`Reindexed ${res.chunks_indexed} chunks`);
      await loadDocuments();
      if (selectedId) await handleSelectDoc(selectedId);
      onRefreshInfo();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Reindex failed');
    }
  }

  async function handleSearch() {
    const q = searchQuery.trim();
    if (!q) {
      setResults([]);
      setSearchMeta(null);
      return;
    }
    try {
      const res = await api.searchKnowledge(q, strategy);
      setResults(res.results);
      setSearchMeta(
        `${res.results.length} results · ${res.strategy} · ${res.latency_ms.toFixed(2)} ms · ${res.cache.hits} cache hits`,
      );
      setRightTab('search');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Search failed');
    }
  }

  return (
    <div className="page-scroll">
      <div className="page-container wide">
        <div className="page-heading-block">
          <div>
            <h1 className="page-title">Knowledge Library</h1>
            <p className="page-subtitle">
              Upload documents, inspect indexed chunks, and run hybrid retrieval queries.
            </p>
          </div>
          <div className="inline-bar">
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.markdown,.json,.csv"
              style={{ display: 'none' }}
              onChange={(e) => void handleFileChange(e)}
            />
            <button type="button" className="btn" onClick={() => fileInputRef.current?.click()}>
              <Upload size={14} />
              <span>Import file</span>
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setShowAddModal(true)}>
              <FilePlus2 size={14} />
              <span>Add text</span>
            </button>
          </div>
        </div>

        <div className="inline-bar">
          <input
            type="text"
            className="field-input grow"
            aria-label="Search knowledge library"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleSearch();
            }}
            placeholder="Search indexed chunks..."
          />
          <div className="segmented" role="group" aria-label="Retrieval mode">
            {(['hybrid', 'keyword', 'semantic'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className={`segmented-btn${strategy === mode ? ' active' : ''}`}
                onClick={() => setStrategy(mode)}
              >
                {mode.charAt(0).toUpperCase() + mode.slice(1)}
              </button>
            ))}
          </div>
          <button type="button" className="btn" onClick={() => void handleSearch()}>
            <Search size={14} />
            <span>Search</span>
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void handleReindex()}>
            <RefreshCw size={14} />
            <span>Reindex</span>
          </button>
        </div>

        <div className="library-grid">
          <section className="section-block">
            <div className="inline-bar" style={{ justifyContent: 'space-between' }}>
              <h2 className="section-title">Documents ({documents.length})</h2>
              {selectedId && (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void handleRemove()}
                >
                  <Trash2 size={14} />
                  <span>Remove</span>
                </button>
              )}
            </div>

            <div className="clean-table-wrap">
              <table className="clean-table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Collection</th>
                    <th className="num">Chunks</th>
                  </tr>
                </thead>
                <tbody>
                  {documents.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="muted" style={{ cursor: 'default' }}>
                        No documents yet. Import a text, Markdown, or JSON file to begin.
                      </td>
                    </tr>
                  ) : (
                    documents.map((doc) => (
                      <tr
                        key={doc.id}
                        className={selectedId === doc.id ? 'selected' : ''}
                        onClick={() => void handleSelectDoc(doc.id)}
                      >
                        <td>{doc.title}</td>
                        <td className="secondary">{doc.collection}</td>
                        <td className="num">{doc.chunks_count}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="section-block">
            <div className="inline-bar" style={{ justifyContent: 'space-between' }}>
              <div className="segmented" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'preview'}
                  className={`segmented-btn${rightTab === 'preview' ? ' active' : ''}`}
                  onClick={() => setRightTab('preview')}
                >
                  Preview
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rightTab === 'search'}
                  className={`segmented-btn${rightTab === 'search' ? ' active' : ''}`}
                  onClick={() => setRightTab('search')}
                >
                  Search results
                </button>
              </div>
            </div>

            {rightTab === 'preview' ? (
              !selectedDoc ? (
                <div className="muted" style={{ paddingTop: 12 }}>
                  Select a document to inspect its chunks and metadata.
                </div>
              ) : (
                <div>
                  <h3 className="section-title" style={{ marginBottom: 4 }}>
                    {selectedDoc.title}
                  </h3>
                  <div className="meta-line" style={{ marginBottom: 12 }}>
                    <span>{selectedDoc.collection}</span>
                    <span aria-hidden="true">·</span>
                    <span>{selectedDoc.format}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular">{selectedChunks.length} chunks</span>
                  </div>
                  {selectedChunks.map((chunk) => (
                    <div key={chunk.id} className="chunk-block">
                      <div className="muted tabular" style={{ fontSize: 12, marginBottom: 4 }}>
                        Chunk {chunk.index + 1} · {chunk.token_count} tokens
                      </div>
                      <div>{chunk.content}</div>
                    </div>
                  ))}
                </div>
              )
            ) : (
              <div>
                {searchMeta && (
                  <div className="meta-line" style={{ marginBottom: 10 }}>
                    {searchMeta}
                  </div>
                )}
                {results.length === 0 ? (
                  <div className="muted" style={{ paddingTop: 12 }}>
                    Run a search above to see ranked chunks.
                  </div>
                ) : (
                  results.map((res, idx) => (
                    <div key={`${res.id}-${idx}`} className="result-row">
                      <div className="result-row-title">
                        {idx + 1}. {res.title}
                      </div>
                      <div className="meta-line" style={{ marginBottom: 6 }}>
                        <span className="tabular">Score {res.score.toFixed(4)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{res.source}</span>
                        <span aria-hidden="true">·</span>
                        <span>{res.metadata.provenance?.streams.join(' + ') || strategy}</span>
                      </div>
                      <div className="secondary" style={{ fontSize: 13.5, lineHeight: 1.6 }}>
                        {res.content}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {showAddModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-doc-title"
          onClick={() => setShowAddModal(false)}
        >
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()}>
            <h2 id="add-doc-title" className="modal-title">
              Add document
            </h2>
            <div className="field-group">
              <label htmlFor="doc-title" className="field-label">
                Title
              </label>
              <input
                id="doc-title"
                className="field-input"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="Notes title"
              />
            </div>
            <div className="field-group">
              <label htmlFor="doc-collection" className="field-label">
                Collection
              </label>
              <input
                id="doc-collection"
                className="field-input"
                value={newCollection}
                onChange={(e) => setNewCollection(e.target.value)}
              />
            </div>
            <div className="field-group">
              <label htmlFor="doc-content" className="field-label">
                Content
              </label>
              <textarea
                id="doc-content"
                className="field-textarea"
                rows={7}
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                placeholder="Paste text or Markdown to index..."
              />
            </div>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setShowAddModal(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!newContent.trim()}
                onClick={() => void handleAddTextSubmit()}
              >
                Add &amp; index
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
