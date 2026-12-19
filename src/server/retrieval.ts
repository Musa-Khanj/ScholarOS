import { randomUUID } from 'node:crypto';
import type {
  KnowledgeChunk,
  KnowledgeDocument,
  RetrievalProvenance,
  RetrievalResultItem,
  RetrievalStrategy,
} from './types.ts';

export function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/\w+/g);
  return matches ?? [];
}

/**
 * Deterministic normalized embedding ported from ScholarOS MockProvider.embed
 * enhanced with token hashing so semantically overlapping texts have higher cosine similarity.
 */
export function computeDeterministicEmbedding(text: string, dimensions = 128): number[] {
  const vec = new Array<number>(dimensions).fill(0);
  const tokens = tokenize(text);

  if (tokens.length === 0) {
    const baseVal = Array.from(text).reduce((acc, c) => acc + c.charCodeAt(0), 0) % 1000;
    for (let i = 0; i < dimensions; i += 1) {
      vec[i] = Math.sin(baseVal + i);
    }
  } else {
    for (const token of tokens) {
      let hash = 2166136261;
      for (let i = 0; i < token.length; i += 1) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const idx = Math.abs(hash) % dimensions;
      vec[idx] += 1;
      // Bigram feature projection for smoother lexical-semantic overlap
      if (token.length >= 3) {
        const idx2 = Math.abs(hash >>> 8) % dimensions;
        vec[idx2] += 0.35;
      }
    }
  }

  const norm = Math.sqrt(vec.reduce((acc, x) => acc + x * x, 0)) || 1.0;
  return vec.map((x) => x / norm);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}

export function chunkText(
  documentId: string,
  content: string,
  chunkSize = 1000,
  chunkOverlap = 200,
  baseMetadata: Record<string, unknown> = {},
): KnowledgeChunk[] {
  const trimmed = content.trim();
  if (!trimmed) return [];

  const safeChunkSize = Math.max(100, chunkSize);
  const safeOverlap = Math.max(0, Math.min(chunkOverlap, Math.floor(safeChunkSize / 2)));
  const step = safeChunkSize - safeOverlap;

  const chunks: KnowledgeChunk[] = [];
  let start = 0;
  let index = 0;

  while (start < trimmed.length) {
    const end = Math.min(trimmed.length, start + safeChunkSize);
    const slice = trimmed.slice(start, end).trim();
    if (slice.length > 0) {
      chunks.push({
        id: `${documentId}-chunk-${index}`,
        document_id: documentId,
        index,
        content: slice,
        token_count: tokenize(slice).length,
        start_char: start,
        end_char: end,
        metadata: { ...baseMetadata, chunk_index: index },
      });
      index += 1;
    }
    if (end >= trimmed.length) break;
    start += step;
  }

  return chunks;
}

/**
 * Port of scholaros/retrieval/keyword.py KeywordRetriever.score_content
 */
export function scoreKeywordContent(terms: string[], content: string): number {
  if (terms.length === 0 || !content) return 0.0;

  const contentLower = content.toLowerCase();
  const contentTokens = tokenize(contentLower);
  if (contentTokens.length === 0) return 0.0;

  const tokenSet = new Set(contentTokens);
  const matchedTerms = terms.filter((t) => tokenSet.has(t));
  if (matchedTerms.length === 0) return 0.0;

  const coverage = matchedTerms.length / terms.length;
  const counts = new Map<string, number>();
  for (const tok of contentTokens) {
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }
  const tf = matchedTerms.reduce((sum, t) => sum + (counts.get(t) ?? 0), 0);
  const tfNorm = Math.min(1.0, tf / Math.max(1, contentTokens.length));

  const phrase = terms.join(' ');
  const phraseBonus = phrase.length > 0 && contentLower.includes(phrase) ? 0.2 : 0.0;

  const rawScore = coverage * 0.6 + tfNorm * 0.2 + phraseBonus;
  return Math.min(1.0, Math.max(0.0, rawScore));
}

function buildResultKey(res: RetrievalResultItem): string {
  if (res.chunk_id) return `chunk:${res.chunk_id}`;
  if (res.document_id) return `doc:${res.document_id}`;
  return `${res.collection}:${res.source}:${res.content.slice(0, 64)}`;
}

export function deduplicateResults(results: RetrievalResultItem[]): RetrievalResultItem[] {
  const bestByKey = new Map<string, RetrievalResultItem>();
  for (const res of results) {
    const key = buildResultKey(res);
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, res);
      continue;
    }

    const mergedStreams = new Set<string>([
      ...(existing.metadata.provenance?.streams ?? []),
      ...(res.metadata.provenance?.streams ?? []),
    ]);
    const mergedProv: RetrievalProvenance = {
      ...(existing.metadata.provenance ?? {}),
      ...(res.metadata.provenance ?? {}),
      streams: Array.from(mergedStreams).sort(),
    };
    const base = res.score >= existing.score ? res : existing;
    bestByKey.set(key, {
      ...base,
      score: Math.max(existing.score, res.score),
      raw_score: Math.max(existing.raw_score, res.raw_score),
      metadata: {
        ...existing.metadata,
        ...res.metadata,
        provenance: mergedProv,
      },
    });
  }

  return Array.from(bestByKey.values()).sort((a, b) => b.score - a.score);
}

export function minMaxNormalize(results: RetrievalResultItem[]): RetrievalResultItem[] {
  if (results.length === 0) return [];
  const scores = results.map((r) => r.score);
  const minVal = Math.min(...scores);
  const maxVal = Math.max(...scores);
  if (Math.abs(maxVal - minVal) < 1e-9) {
    return results.map((r) => ({ ...r, score: 1.0 }));
  }
  const range = maxVal - minVal;
  return results.map((r) => ({ ...r, score: (r.score - minVal) / range }));
}

/**
 * Port of scholaros/retrieval/scoring.py reciprocal_rank_fusion
 */
export function reciprocalRankFusion(
  rankedLists: RetrievalResultItem[][],
  k = 60,
  weights?: number[],
  streamNames?: string[],
): RetrievalResultItem[] {
  if (rankedLists.length === 0) return [];

  const normWeights =
    weights && weights.length === rankedLists.length
      ? weights
      : rankedLists.map(() => 1.0);
  const sNames =
    streamNames && streamNames.length === rankedLists.length
      ? streamNames
      : rankedLists.map((_, idx) => `stream_${idx}`);

  const rrfScores = new Map<string, number>();
  const itemMap = new Map<string, RetrievalResultItem>();
  const provenanceMap = new Map<string, RetrievalProvenance>();

  rankedLists.forEach((rankedList, listIdx) => {
    const w = normWeights[listIdx];
    const streamName = sNames[listIdx];

    rankedList.forEach((res, idx) => {
      const rank = idx + 1;
      const key = buildResultKey(res);
      const rrfTerm = w * (1.0 / (k + rank));
      rrfScores.set(key, (rrfScores.get(key) ?? 0) + rrfTerm);

      const prov = provenanceMap.get(key) ?? { streams: [] };
      if (!prov.streams.includes(streamName)) {
        prov.streams.push(streamName);
      }
      if (streamName === 'keyword') {
        prov.keyword_rank = rank;
        prov.keyword_raw_score = res.score;
      } else if (streamName === 'semantic') {
        prov.semantic_rank = rank;
        prov.semantic_raw_score = res.score;
      }
      provenanceMap.set(key, prov);

      const existing = itemMap.get(key);
      if (!existing || res.score > existing.score) {
        itemMap.set(key, res);
      }
    });
  });

  const fused: RetrievalResultItem[] = [];
  for (const [key, score] of rrfScores.entries()) {
    const baseItem = itemMap.get(key);
    const prov = provenanceMap.get(key);
    if (!baseItem || !prov) continue;
    prov.streams.sort();
    fused.push({
      ...baseItem,
      score: Number(score.toFixed(6)),
      metadata: {
        ...baseItem.metadata,
        provenance: prov,
      },
    });
  }

  return fused.sort((a, b) => b.score - a.score);
}

/**
 * Port of scholaros/retrieval/scoring.py blend_scores
 */
export function blendScores(
  listA: RetrievalResultItem[],
  listB: RetrievalResultItem[],
  weightA = 0.5,
  weightB = 0.5,
  nameA = 'keyword',
  nameB = 'semantic',
): RetrievalResultItem[] {
  const totalW = weightA + weightB;
  const wA = totalW > 0 ? weightA / totalW : 0.5;
  const wB = totalW > 0 ? weightB / totalW : 0.5;

  const normA = new Map(minMaxNormalize(listA).map((r) => [buildResultKey(r), r]));
  const normB = new Map(minMaxNormalize(listB).map((r) => [buildResultKey(r), r]));
  const allKeys = new Set([...normA.keys(), ...normB.keys()]);

  const blended: RetrievalResultItem[] = [];
  for (const key of allKeys) {
    const itemA = normA.get(key);
    const itemB = normB.get(key);
    const baseItem = itemA ?? itemB;
    if (!baseItem) continue;

    const scoreA = itemA?.score ?? 0;
    const scoreB = itemB?.score ?? 0;
    const finalScore = scoreA * wA + scoreB * wB;

    const streams: string[] = [];
    if (itemA) streams.push(nameA);
    if (itemB) streams.push(nameB);

    blended.push({
      ...baseItem,
      score: Number(finalScore.toFixed(4)),
      metadata: {
        ...(itemA?.metadata ?? {}),
        ...(itemB?.metadata ?? {}),
        provenance: {
          streams,
          keyword_score: itemA ? Number(scoreA.toFixed(4)) : null,
          semantic_score: itemB ? Number(scoreB.toFixed(4)) : null,
        },
      },
    });
  }

  return blended.sort((a, b) => b.score - a.score);
}

interface CacheEntry {
  results: RetrievalResultItem[];
  expiresAt: number;
}

export class KnowledgeStore {
  private readonly documents = new Map<string, KnowledgeDocument>();
  private readonly chunksByDoc = new Map<string, KnowledgeChunk[]>();
  private readonly vectorByChunk = new Map<string, number[]>();
  private readonly cache = new Map<string, CacheEntry>();
  private cacheHits = 0;
  private cacheMisses = 0;
  private readonly maxCacheEntries = 100;
  private readonly cacheTtlMs = 60_000;

  private invalidateCache(): void {
    this.cache.clear();
  }

  addDocument(params: {
    title: string;
    content: string;
    source?: string;
    collection?: string;
    format?: string;
    metadata?: Record<string, unknown>;
    chunkSize?: number;
    chunkOverlap?: number;
  }): { document: KnowledgeDocument; chunks: KnowledgeChunk[] } {
    const id = `doc-${randomUUID().slice(0, 8)}`;
    const collection = (params.collection || 'default').trim() || 'default';
    const format = (params.format || 'txt').toLowerCase();
    const title = params.title.trim() || `Document ${id}`;
    const source = params.source?.trim() || `${collection}/${title}`;
    const metadata = params.metadata ?? {};

    const chunks = chunkText(
      id,
      params.content,
      params.chunkSize ?? 1000,
      params.chunkOverlap ?? 200,
      { title, source, collection, ...metadata },
    );

    const doc: KnowledgeDocument = {
      id,
      title,
      content: params.content,
      source,
      collection,
      format,
      status: 'indexed',
      chunks_count: chunks.length,
      created_at: new Date().toISOString(),
      metadata,
    };

    this.documents.set(id, doc);
    this.chunksByDoc.set(id, chunks);
    for (const chunk of chunks) {
      this.vectorByChunk.set(chunk.id, computeDeterministicEmbedding(chunk.content));
    }
    this.invalidateCache();
    return { document: doc, chunks };
  }

  listDocuments(): KnowledgeDocument[] {
    return Array.from(this.documents.values());
  }

  getDocument(docId: string): { document: KnowledgeDocument; chunks: KnowledgeChunk[] } | null {
    const doc = this.documents.get(docId);
    if (!doc) return null;
    return {
      document: doc,
      chunks: this.chunksByDoc.get(docId) ?? [],
    };
  }

  removeDocument(docId: string): boolean {
    const chunks = this.chunksByDoc.get(docId) ?? [];
    for (const chunk of chunks) {
      this.vectorByChunk.delete(chunk.id);
    }
    this.chunksByDoc.delete(docId);
    const removed = this.documents.delete(docId);
    if (removed) {
      this.invalidateCache();
    }
    return removed;
  }

  reindexAll(chunkSize = 1000, chunkOverlap = 200): number {
    this.vectorByChunk.clear();
    let totalChunks = 0;

    for (const doc of this.documents.values()) {
      const chunks = chunkText(doc.id, doc.content, chunkSize, chunkOverlap, {
        title: doc.title,
        source: doc.source,
        collection: doc.collection,
        ...doc.metadata,
      });
      this.chunksByDoc.set(doc.id, chunks);
      doc.chunks_count = chunks.length;
      doc.status = 'indexed';
      for (const chunk of chunks) {
        this.vectorByChunk.set(chunk.id, computeDeterministicEmbedding(chunk.content));
      }
      totalChunks += chunks.length;
    }

    this.invalidateCache();
    return totalChunks;
  }

  getOverview(): {
    documents_count: number;
    chunks_count: number;
    collections: string[];
    status: string;
  } {
    const colls = new Set<string>();
    let totalChunks = 0;
    for (const doc of this.documents.values()) {
      colls.add(doc.collection);
      totalChunks += doc.chunks_count;
    }
    return {
      documents_count: this.documents.size,
      chunks_count: totalChunks,
      collections: Array.from(colls).sort(),
      status: 'Ready',
    };
  }

  getCacheStats(): { size: number; hits: number; misses: number } {
    return {
      size: this.cache.size,
      hits: this.cacheHits,
      misses: this.cacheMisses,
    };
  }

  search(params: {
    query: string;
    strategy?: RetrievalStrategy;
    limit?: number;
    minScore?: number;
    rrfK?: number;
    keywordWeight?: number;
    semanticWeight?: number;
  }): RetrievalResultItem[] {
    const queryText = params.query.trim();
    if (!queryText) return [];

    const strategy: RetrievalStrategy = params.strategy ?? 'hybrid';
    const limit = Math.max(1, params.limit ?? 10);
    const minScore = params.minScore ?? 0.0;
    const rrfK = params.rrfK ?? 60;
    const keywordWeight = params.keywordWeight ?? 0.5;
    const semanticWeight = params.semanticWeight ?? 0.5;

    const cacheKey = `${strategy}:${limit}:${minScore}:${queryText.toLowerCase()}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      this.cacheHits += 1;
      return cached.results;
    }
    this.cacheMisses += 1;

    const fetchLimit = Math.max(limit * 2, 20);
    const terms = tokenize(queryText);
    const queryVec = computeDeterministicEmbedding(queryText);

    const kwResults: RetrievalResultItem[] = [];
    const semResults: RetrievalResultItem[] = [];

    for (const doc of this.documents.values()) {
      const chunks = this.chunksByDoc.get(doc.id) ?? [];
      for (const chunk of chunks) {
        const kwScore = scoreKeywordContent(terms, chunk.content);
        if (kwScore > 0) {
          kwResults.push({
            id: chunk.id,
            document_id: doc.id,
            chunk_id: chunk.id,
            title: doc.title,
            source: doc.source,
            collection: doc.collection,
            content: chunk.content,
            score: Number(kwScore.toFixed(4)),
            raw_score: Number(kwScore.toFixed(4)),
            metadata: {
              chunk_index: chunk.index,
              provenance: { streams: ['keyword'] },
            },
          });
        }

        const vec = this.vectorByChunk.get(chunk.id);
        if (vec) {
          const semScore = cosineSimilarity(queryVec, vec);
          if (semScore > 0) {
            semResults.push({
              id: chunk.id,
              document_id: doc.id,
              chunk_id: chunk.id,
              title: doc.title,
              source: doc.source,
              collection: doc.collection,
              content: chunk.content,
              score: Number(semScore.toFixed(4)),
              raw_score: Number(semScore.toFixed(4)),
              metadata: {
                chunk_index: chunk.index,
                provenance: { streams: ['semantic'] },
              },
            });
          }
        }
      }
    }

    kwResults.sort((a, b) => b.score - a.score);
    semResults.sort((a, b) => b.score - a.score);

    const topKw = kwResults.slice(0, fetchLimit);
    const topSem = semResults.slice(0, fetchLimit);

    let finalResults: RetrievalResultItem[];
    if (strategy === 'keyword') {
      finalResults = deduplicateResults(topKw);
    } else if (strategy === 'semantic') {
      finalResults = deduplicateResults(topSem);
    } else {
      if (topKw.length === 0 && topSem.length === 0) {
        finalResults = [];
      } else if (topKw.length === 0) {
        finalResults = deduplicateResults(topSem);
      } else if (topSem.length === 0) {
        finalResults = deduplicateResults(topKw);
      } else {
        finalResults = reciprocalRankFusion(
          [topKw, topSem],
          rrfK,
          [keywordWeight, semanticWeight],
          ['keyword', 'semantic'],
        );
      }
    }

    if (minScore > 0) {
      finalResults = finalResults.filter((r) => r.score >= minScore);
    }

    const sliced = finalResults.slice(0, limit);

    if (this.cache.size >= this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(cacheKey, {
      results: sliced,
      expiresAt: Date.now() + this.cacheTtlMs,
    });

    return sliced;
  }
}
