// ============================================================================
// agent-runtime / rag — Web RAG v2: ingestion + hybrid retrieval + citations.
// ============================================================================
// Ports the desktop RAG crown jewel onto pgvector (migration 053). Ingestion
// chunks a source, embeds each chunk via the sovereign gateway (1024d), and
// writes kb_sources + kb_chunks with denormalized citation metadata. Retrieval
// embeds the query and runs HYBRID retrieval (vector cosine + FTS, RRF-fused)
// via the `match_kb_chunks` RPC (migration 054), returning grounded chunks +
// deduped citations.
//
// The embedder is resolved PER WIDGET from that widget's provider config (see
// resolveWidgetGateway) and passed in explicitly — there is NO global env var
// and NO hardcoded embedder host/key/model anywhere in this path.
//
// FAIL-LOUD, NEVER-FAKE contract:
//   • No embedder configured        → RAG status 'off'   (behaves like no KB).
//   • KB exists but embedder/RPC fails at query time → 'degraded' (honest; the
//     answer proceeds WITHOUT grounding and the failure is surfaced/logged).
//   • KB exists, retrieval empty     → 'empty'.
//   • Retrieval returns rows          → 'grounded'.
//   • Ingestion NEVER writes a hash/fake vector; embedder failure marks the
//     source 'degraded' with the verbatim error.
// ============================================================================

import type { SupabaseClient } from "@supabase/supabase-js";
import type { RagResult, RetrievedChunk, Citation } from "./types";
import { embedText, embedTexts, toVectorLiteral, EMBEDDING_DIM } from "./embeddings";
import type { GatewayConfig } from "./gateway";
import { contentChecksum } from "./source-text";
import { logger } from "../logger";

// ─── Chunking ────────────────────────────────────────────────────────────────

export interface ChunkSettings {
    chunkSize: number;
    chunkOverlap: number;
}

/**
 * Paragraph-aware character chunker. Size and overlap come from the installed
 * template's knowledge settings. Missing or impossible settings throw.
 */
export function chunkText(text: string, settings: ChunkSettings): string[] {
    const size = settings.chunkSize;
    const overlap = settings.chunkOverlap;
    if (!Number.isInteger(size) || size < 1 || !Number.isInteger(overlap) || overlap < 0 || overlap >= size) {
        throw new Error("Chunk settings are missing");
    }

    const clean = text.replace(/\r\n/g, "\n").trim();
    if (!clean) return [];

    const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    const chunks: string[] = [];
    let buf = "";

    const flush = () => {
        const trimmed = buf.trim();
        if (trimmed) chunks.push(trimmed);
        buf = "";
    };

    for (const para of paragraphs) {
        if (para.length > size) {
            flush();
            let start = 0;
            while (start < para.length) {
                const end = Math.min(start + size, para.length);
                const piece = para.slice(start, end).trim();
                if (piece) chunks.push(piece);
                if (end >= para.length) break;
                const next = end - overlap;
                start = next > start ? next : end;
            }
            continue;
        }
        if (buf.length + para.length + 2 > size) {
            flush();
        }
        buf += (buf ? "\n\n" : "") + para;
    }
    flush();

    return chunks;
}

export const EMBEDDING_MODEL_MISSING = "The embedding model is missing";

export function isRetrievableSourceStatus(status: string | null | undefined): boolean {
    return status === "ready" || status === "indexed";
}

// ─── Ingestion ─────────────────────────────────────────────────────────────

export type KbSourceType = "document" | "url" | "sitemap" | "manual" | "structured";

export interface IngestInput {
    supabase: SupabaseClient;
    /** The widget's resolved embedder gateway (from resolveWidgetGateway). */
    gateway: GatewayConfig | null;
    userId: string;
    deploymentId?: string | null;
    sourceId?: string | null;
    sourceType: KbSourceType;
    title: string;
    content: string;
    sourceUrl?: string | null;
    filePath?: string | null;
    mimeType?: string | null;
    metadata?: Record<string, any>;
    chunkSize?: number | null;
    chunkOverlap?: number | null;
    /** Set when the installed template did not yield one retrieval setting. */
    settingsError?: string | null;
    embedBatch?: (texts: string[], gateway: GatewayConfig) => Promise<number[][]>;
}

export interface IngestResult {
    sourceId: string;
    chunkCount: number;
    status: "ready" | "failed" | "blocked";
    error?: string;
}

async function saveSource(
    supabase: SupabaseClient,
    sourceId: string | null | undefined,
    row: Record<string, unknown>,
): Promise<string> {
    if (sourceId) {
        const { error } = await supabase.from("kb_sources").update(row).eq("id", sourceId);
        if (error) throw new Error(`Failed to update kb_source: ${error.message}`);
        await supabase.from("kb_chunks").delete().eq("source_id", sourceId);
        return sourceId;
    }
    const { data, error } = await supabase.from("kb_sources").insert(row).select("id").single();
    if (error || !data) throw new Error(`Failed to create kb_source: ${error?.message || "unknown"}`);
    return data.id as string;
}

/**
 * Ingests one deployment source into kb_sources and kb_chunks.
 * No embedding model, or no template chunk settings: status blocked, no provider call.
 * Embedder failure: status failed, chunks removed, error stored on the row.
 */
export async function ingestKbSource(input: IngestInput): Promise<IngestResult> {
    const {
        supabase, gateway, userId, deploymentId, sourceId, sourceType, title, content,
        sourceUrl, filePath, mimeType, metadata, chunkSize, chunkOverlap, settingsError, embedBatch,
    } = input;

    const base = {
        user_id: userId,
        deployment_id: deploymentId ?? null,
        source_type: sourceType,
        title,
        source_url: sourceUrl ?? null,
        file_path: filePath ?? null,
        mime_type: mimeType ?? null,
        checksum: contentChecksum(content),
        embedding_dim: EMBEDDING_DIM,
        metadata: metadata ?? {},
        is_active: true,
    };

    if (!gateway) {
        const id = await saveSource(supabase, sourceId, {
            ...base,
            embedding_model: null,
            indexing_status: "blocked",
            indexing_error: EMBEDDING_MODEL_MISSING,
            total_chunks: 0,
        });
        return { sourceId: id, chunkCount: 0, status: "blocked", error: EMBEDDING_MODEL_MISSING };
    }

    const settingsMessage = settingsError
        || (!Number.isInteger(chunkSize) || !Number.isInteger(chunkOverlap) ? "Installed template has no chunk settings" : null);
    if (settingsMessage) {
        const id = await saveSource(supabase, sourceId, {
            ...base,
            embedding_model: gateway.embeddingModel,
            indexing_status: "blocked",
            indexing_error: settingsMessage,
            total_chunks: 0,
        });
        return { sourceId: id, chunkCount: 0, status: "blocked", error: settingsMessage };
    }

    let chunks: string[];
    try {
        chunks = chunkText(content, { chunkSize: chunkSize as number, chunkOverlap: chunkOverlap as number });
    } catch (err: any) {
        const message = err?.message || "Chunk settings are missing";
        const id = await saveSource(supabase, sourceId, {
            ...base,
            embedding_model: gateway.embeddingModel,
            indexing_status: "blocked",
            indexing_error: message,
            total_chunks: 0,
        });
        return { sourceId: id, chunkCount: 0, status: "blocked", error: message };
    }

    if (chunks.length === 0) {
        const id = await saveSource(supabase, sourceId, {
            ...base,
            embedding_model: gateway.embeddingModel,
            indexing_status: "failed",
            indexing_error: "Content produced zero chunks",
            total_chunks: 0,
        });
        return { sourceId: id, chunkCount: 0, status: "failed", error: "Content produced zero chunks" };
    }

    const id = await saveSource(supabase, sourceId, {
        ...base,
        embedding_model: gateway.embeddingModel,
        indexing_status: "indexing",
        indexing_error: null,
        total_chunks: 0,
    });

    const embed = embedBatch ?? embedTexts;
    try {
        const BATCH = 32;
        const embeddings: number[][] = [];
        for (let i = 0; i < chunks.length; i += BATCH) {
            const batch = chunks.slice(i, i + BATCH);
            embeddings.push(...await embed(batch, gateway));
        }

        const rows = chunks.map((chunk, i) => ({
            source_id: id,
            user_id: userId,
            deployment_id: deploymentId ?? null,
            chunk_index: i,
            content: chunk,
            token_count: Math.ceil(chunk.length / 4),
            embedding: toVectorLiteral(embeddings[i]),
            source_title: title,
            source_url: sourceUrl ?? null,
        }));

        const { error: chunkErr } = await supabase.from("kb_chunks").insert(rows);
        if (chunkErr) throw new Error(`Failed to insert kb_chunks: ${chunkErr.message}`);

        await supabase.from("kb_sources").update({
            indexing_status: "ready",
            total_chunks: chunks.length,
            last_indexed_at: new Date().toISOString(),
            indexing_error: null,
        }).eq("id", id);

        return { sourceId: id, chunkCount: chunks.length, status: "ready" };
    } catch (err: any) {
        const message = err?.message || "ingestion failed";
        await supabase.from("kb_chunks").delete().eq("source_id", id);
        await supabase.from("kb_sources").update({
            indexing_status: "failed",
            indexing_error: message,
            total_chunks: 0,
        }).eq("id", id);
        logger.error("[rag] ingestion failed", err, { sourceId: id, deploymentId });
        return { sourceId: id, chunkCount: 0, status: "failed", error: message };
    }
}

// ─── Retrieval ───────────────────────────────────────────────────────────────

export interface RetrieveInput {
    supabase: SupabaseClient;
    /** The widget's resolved embedder gateway (from resolveWidgetGateway). */
    gateway: GatewayConfig | null;
    userId: string;
    deploymentId: string;
    query: string;
    topK?: number | null;
    /** Test seam. Production uses the widget gateway embedder. */
    embedQuery?: (query: string, gateway: GatewayConfig) => Promise<number[]>;
}

const OFF: RagResult = { status: "off", chunks: [], citations: [] };

/**
 * Retrieves grounded context for a query via hybrid (vector + FTS, RRF) search.
 * Returns an honest RagResult; never throws to the caller (RAG must degrade, not
 * break the chat turn).
 */
export async function retrieveContext(input: RetrieveInput): Promise<RagResult> {
    const { supabase, gateway, userId, deploymentId, query, topK, embedQuery } = input;

    if (!gateway) return OFF;

    let readyIds: string[] = [];
    try {
        const { data, error } = await supabase
            .from("kb_sources")
            .select("id, indexing_status, is_active, deployment_id")
            .eq("user_id", userId)
            .eq("deployment_id", deploymentId)
            .eq("is_active", true)
            .in("indexing_status", ["ready", "indexed"]);
        if (error) {
            return { status: "degraded", chunks: [], citations: [], error: error.message };
        }
        readyIds = (data || [])
            .filter((row: any) => row.deployment_id === deploymentId && row.is_active !== false && isRetrievableSourceStatus(row.indexing_status))
            .map((row: any) => row.id);
        if (readyIds.length === 0) return OFF;
    } catch (err: any) {
        return { status: "degraded", chunks: [], citations: [], error: err?.message || "knowledge read failed" };
    }

    if (!Number.isInteger(topK) || (topK as number) < 1) {
        return {
            status: "degraded",
            chunks: [],
            citations: [],
            error: "Retrieval count is not configured on the installed template",
        };
    }

    let queryEmbedding: number[];
    try {
        queryEmbedding = await (embedQuery ?? embedText)(query, gateway);
    } catch (err: any) {
        logger.warn("[rag] query embed failed", { deploymentId, error: err?.message });
        return { status: "degraded", chunks: [], citations: [], error: err?.message || "embed failed" };
    }

    try {
        const { data, error } = await supabase.rpc("match_kb_chunks" as any, {
            p_user_id: userId,
            p_deployment_id: deploymentId,
            p_query_embedding: toVectorLiteral(queryEmbedding),
            p_query_text: query,
            p_match_count: topK,
            p_agent_id: null,
        });
        if (error) {
            logger.warn("[rag] match_kb_chunks failed", { deploymentId, error: error.message });
            return { status: "degraded", chunks: [], citations: [], error: error.message };
        }

        const ready = new Set(readyIds);
        const rows = ((data as any[]) || []).filter((row) => ready.has(row.source_id));
        if (rows.length === 0) return { status: "empty", chunks: [], citations: [] };

        const chunks: RetrievedChunk[] = rows.map((r) => ({
            chunk_id: r.chunk_id,
            source_id: r.source_id,
            content: r.content,
            source_title: r.source_title,
            source_url: r.source_url ?? null,
            score: typeof r.score === "number" ? r.score : 0,
        }));

        // Dedupe citations by source, preserving first-seen (best-ranked) order.
        const seen = new Set<string>();
        const citations: Citation[] = [];
        for (const c of chunks) {
            if (seen.has(c.source_id)) continue;
            seen.add(c.source_id);
            citations.push({ source_id: c.source_id, title: c.source_title, url: c.source_url });
        }

        return { status: "grounded", chunks, citations };
    } catch (err: any) {
        logger.warn("[rag] retrieval exception", { deploymentId, error: err?.message });
        return { status: "degraded", chunks: [], citations: [], error: err?.message || "retrieval failed" };
    }
}
