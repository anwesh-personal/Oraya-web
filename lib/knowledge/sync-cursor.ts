// Per-deployment checksum cursor. The caller hands in a file snapshot.
// This module decides which paths changed and calls the existing ingest.
// It does not open a git remote and it does not talk to the embed route.

import type { SupabaseClient } from "@supabase/supabase-js";
import { ingestKbSource, type IngestResult } from "../agent-runtime/rag";
import { contentChecksum } from "../agent-runtime/source-text";
import type { GatewayConfig } from "../agent-runtime/gateway";

export const SYNC_FILE_LIMIT = 400;
export const SYNC_CONTENT_LIMIT = 400_000;

export type SyncMode = "snapshot" | "delta";

export type SyncFile = {
    path: string;
    checksum?: string;
    content?: string;
    title?: string;
};

export type IndexedFile = {
    path: string;
    checksum: string;
    sourceId: string;
};

export type SyncPlan = {
    changed: Array<SyncFile & { checksum: string; sourceId: string | null }>;
    unchanged: string[];
    removed: IndexedFile[];
};

export type SyncCursorFiles = Record<string, { checksum: string; sourceId: string }>;

export type FileSyncResult = {
    path: string;
    action: "ingested" | "unchanged" | "removed" | "refused";
    status?: IngestResult["status"];
    error?: string;
};

const CHECKSUM = /^[a-f0-9]{64}$/i;

export function normalizeSyncPath(value: string): string {
    const path = value.replace(/\\/g, "/").trim();
    if (!path || path.includes("\0")) throw new Error("A file path is empty.");
    if (path.startsWith("/") || /^[a-zA-Z]:/.test(path)) throw new Error("A file path must be relative.");
    const parts = path.split("/");
    if (parts.some((part) => !part || part === "." || part === "..")) {
        throw new Error("A file path cannot climb out of the tree.");
    }
    return parts.join("/");
}

export function publicSyncTitle(path: string, title?: string): string {
    if (title && !title.includes("/") && !title.includes("\\") && !title.includes("..")) {
        const trimmed = title.trim();
        if (trimmed) return trimmed;
    }
    const parts = path.split("/");
    return parts[parts.length - 1] || path;
}

function resolvedChecksum(file: SyncFile): { checksum: string } | { error: string } {
    if (file.content != null) {
        if (file.content.length > SYNC_CONTENT_LIMIT) {
            return { error: "The file is too large to index in one pass." };
        }
        const actual = contentChecksum(file.content);
        if (file.checksum && file.checksum.toLowerCase() !== actual) {
            return { error: "The checksum does not match the file contents." };
        }
        return { checksum: actual };
    }
    if (file.checksum && CHECKSUM.test(file.checksum)) return { checksum: file.checksum.toLowerCase() };
    return { error: "A changed file needs its contents." };
}

export function planKnowledgeSync(
    indexed: IndexedFile[],
    incoming: SyncFile[],
    mode: SyncMode,
    options?: { allowEmpty?: boolean },
): SyncPlan | { error: string } {
    if (incoming.length > SYNC_FILE_LIMIT) return { error: `A sync accepts ${SYNC_FILE_LIMIT} files at a time.` };
    if (mode === "snapshot" && incoming.length === 0 && indexed.length > 0 && !options?.allowEmpty) {
        return { error: "An empty snapshot would drop every indexed file. Send allowEmpty to do that on purpose." };
    }

    const seen = new Set<string>();
    const changed: SyncPlan["changed"] = [];
    const unchanged: string[] = [];
    const byPath = new Map(indexed.map((file) => [file.path, file]));

    for (const file of incoming) {
        let path: string;
        try {
            path = normalizeSyncPath(file.path);
        } catch (err: any) {
            return { error: err?.message || "A file path is invalid." };
        }
        if (seen.has(path)) return { error: "Two files share the same path." };
        seen.add(path);
        const checksum = resolvedChecksum({ ...file, path });
        if ("error" in checksum) {
            const prior = byPath.get(path);
            if (prior && file.checksum && prior.checksum === file.checksum.toLowerCase()) {
                unchanged.push(path);
                continue;
            }
            return { error: `${path}: ${checksum.error}` };
        }
        const prior = byPath.get(path);
        if (prior && prior.checksum === checksum.checksum) {
            unchanged.push(path);
            continue;
        }
        if (file.content == null) return { error: `${path}: A changed file needs its contents.` };
        changed.push({ path, checksum: checksum.checksum, content: file.content, title: file.title, sourceId: prior?.sourceId ?? null });
    }

    const removed = mode === "snapshot"
        ? indexed.filter((file) => !seen.has(file.path))
        : [];
    return { changed, unchanged, removed };
}

export function cursorFilesFromRows(value: unknown): SyncCursorFiles {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const files: SyncCursorFiles = {};
    for (const [path, entry] of Object.entries(value as Record<string, any>)) {
        try {
            const normal = normalizeSyncPath(path);
            const checksum = typeof entry?.checksum === "string" ? entry.checksum.toLowerCase() : "";
            const sourceId = typeof entry?.sourceId === "string" ? entry.sourceId : "";
            if (!CHECKSUM.test(checksum) || !sourceId) continue;
            files[normal] = { checksum, sourceId };
        } catch {
            continue;
        }
    }
    return files;
}

export async function runKnowledgeSync(input: {
    supabase: SupabaseClient;
    userId: string;
    deploymentId: string;
    headSha: string | null;
    files: SyncFile[];
    mode: SyncMode;
    allowEmpty?: boolean;
    indexed: IndexedFile[];
    gateway: GatewayConfig | null;
    chunkSize: number | null;
    chunkOverlap: number | null;
    settingsError: string | null;
    /** Existing source rows to update in place. Not treated as already indexed. */
    sourceIds?: Record<string, string>;
}): Promise<{ error: string } | { headSha: string | null; files: SyncCursorFiles; results: FileSyncResult[] }> {
    const plan = planKnowledgeSync(input.indexed, input.files, input.mode, { allowEmpty: input.allowEmpty });
    if ("error" in plan) return plan;

    const next: SyncCursorFiles = {};
    for (const path of plan.unchanged) {
        const prior = input.indexed.find((file) => file.path === path);
        if (prior) next[path] = { checksum: prior.checksum, sourceId: prior.sourceId };
    }

    const results: FileSyncResult[] = plan.unchanged.map((path) => ({ path, action: "unchanged" }));

    for (const file of plan.changed) {
        try {
            const ingested = await ingestKbSource({
                supabase: input.supabase,
                gateway: input.gateway,
                userId: input.userId,
                deploymentId: input.deploymentId,
                sourceId: file.sourceId ?? input.sourceIds?.[file.path] ?? null,
                sourceType: "document",
                title: publicSyncTitle(file.path, file.title),
                content: file.content || "",
                sourceUrl: null,
                filePath: file.path,
                mimeType: "text/plain",
                metadata: { sync: "cursor" },
                chunkSize: input.chunkSize,
                chunkOverlap: input.chunkOverlap,
                settingsError: input.settingsError,
            });
            if (ingested.status === "ready") {
                next[file.path] = { checksum: file.checksum, sourceId: ingested.sourceId };
            }
            results.push({
                path: file.path,
                action: "ingested",
                status: ingested.status,
                error: ingested.error,
            });
        } catch (err: any) {
            results.push({ path: file.path, action: "refused", error: err?.message || "Ingest failed." });
        }
    }

    for (const file of plan.removed) {
        const { error } = await input.supabase.from("kb_sources").delete().eq("id", file.sourceId);
        if (error) {
            results.push({ path: file.path, action: "refused", error: error.message });
            next[file.path] = { checksum: file.checksum, sourceId: file.sourceId };
            continue;
        }
        results.push({ path: file.path, action: "removed" });
    }

    return { headSha: input.headSha, files: next, results };
}
