// Server trigger for one deployment's knowledge cursor.
// A GitHub webhook is not attached. A timer or an operator POSTs a snapshot.
// The embed chat route does not call this.

import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { loadTemplateInstall, TemplateMissingError } from "@/lib/agent-runtime/template-install";
import { resolveDeploymentEmbedder } from "@/lib/knowledge/sync-embedder";
import {
    cursorFilesFromRows,
    runKnowledgeSync,
    type SyncFile,
    type SyncMode,
} from "@/lib/knowledge/sync-cursor";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SHA = /^[a-f0-9]{7,64}$/i;

function authorized(request: NextRequest): { ok: true } | { ok: false; status: number; error: string } {
    const expected = process.env.KNOWLEDGE_SYNC_SECRET;
    if (!expected) return { ok: false, status: 503, error: "KNOWLEDGE_SYNC_SECRET is not set." };
    const header = request.headers.get("authorization") || "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    const left = Buffer.from(token);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
        return { ok: false, status: 401, error: "The sync secret does not match." };
    }
    return { ok: true };
}

export async function POST(request: NextRequest) {
    const auth = authorized(request);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
        return NextResponse.json({ error: "The sync body must be JSON." }, { status: 400 });
    }
    const deploymentId = typeof body.deploymentId === "string" ? body.deploymentId.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(deploymentId)) {
        return NextResponse.json({ error: "deploymentId is missing." }, { status: 400 });
    }
    const mode: SyncMode = body.mode === "delta" ? "delta" : "snapshot";
    const headSha = typeof body.headSha === "string" && body.headSha.trim() ? body.headSha.trim() : null;
    if (headSha && !SHA.test(headSha)) {
        return NextResponse.json({ error: "headSha is not a commit id." }, { status: 400 });
    }
    if (!Array.isArray(body.files)) {
        return NextResponse.json({ error: "files must be a list." }, { status: 400 });
    }

    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return NextResponse.json({ error: "The database is not configured." }, { status: 503 });
    const supabase = createClient(url, key);

    const { data: widget, error: widgetError } = await supabase
        .from("widget_deployments")
        .select("id, user_id, template_id, user_provider_id, config")
        .eq("id", deploymentId)
        .maybeSingle();
    if (widgetError) return NextResponse.json({ error: widgetError.message }, { status: 500 });
    if (!widget) return NextResponse.json({ error: "That deployment was not found." }, { status: 404 });

    const { data: cursor, error: cursorError } = await supabase
        .from("kb_sync_cursors")
        .select("files")
        .eq("deployment_id", deploymentId)
        .maybeSingle();
    if (cursorError) return NextResponse.json({ error: cursorError.message }, { status: 500 });

    const indexed = Object.entries(cursorFilesFromRows(cursor?.files)).map(([path, file]) => ({
        path,
        checksum: file.checksum,
        sourceId: file.sourceId,
    }));
    const { data: existingSources } = await supabase
        .from("kb_sources")
        .select("id, file_path, indexing_status")
        .eq("deployment_id", deploymentId);
    const sourceIds: Record<string, string> = {};
    for (const row of existingSources || []) {
        if (!row.file_path || !row.id) continue;
        if (row.indexing_status === "ready" || row.indexing_status === "indexed") continue;
        if (indexed.some((file) => file.path === row.file_path)) continue;
        sourceIds[row.file_path] = row.id;
    }

    let chunkSize: number | null = null;
    let chunkOverlap: number | null = null;
    let settingsError: string | null = null;
    try {
        const install = await loadTemplateInstall(supabase, widget.template_id);
        if (install.retrieval) {
            chunkSize = install.retrieval.chunkSize;
            chunkOverlap = install.retrieval.chunkOverlap;
        } else {
            settingsError = install.retrievalError;
        }
    } catch (err: any) {
        settingsError = err instanceof TemplateMissingError ? err.message : (err?.message || "The template could not be read.");
    }

    const gateway = await resolveDeploymentEmbedder(supabase, widget);
    const ran = await runKnowledgeSync({
        supabase,
        userId: widget.user_id,
        deploymentId,
        headSha,
        files: body.files as SyncFile[],
        mode,
        allowEmpty: body.allowEmpty === true,
        indexed,
        sourceIds,
        gateway,
        chunkSize,
        chunkOverlap,
        settingsError,
    });
    if ("error" in ran) return NextResponse.json({ error: ran.error }, { status: 400 });

    const { error: saveError } = await supabase.from("kb_sync_cursors").upsert({
        deployment_id: deploymentId,
        user_id: widget.user_id,
        head_sha: ran.headSha,
        files: ran.files,
        updated_at: new Date().toISOString(),
    }, { onConflict: "deployment_id" });
    if (saveError) return NextResponse.json({ error: saveError.message }, { status: 500 });

    return NextResponse.json({
        deploymentId,
        headSha: ran.headSha,
        indexed: Object.keys(ran.files).length,
        results: ran.results,
    });
}
