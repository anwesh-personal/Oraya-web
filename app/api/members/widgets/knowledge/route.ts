// ============================================================================
// Widget Knowledge Base API
// Sources belong to one deployment. Text, URL, or file text is chunked with
// the installed template's chunk settings and embedded with that deployment's
// embedding model. Missing model: blocked, no provider call.
// ============================================================================

import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import {
    EMBEDDING_DIM,
    ingestKbSource,
    resolveWidgetGateway,
    loadTemplateInstall,
    TemplateMissingError,
    draftQaCandidates,
    contentChecksum,
    textFromUrl,
    type KbSourceType,
} from "@/lib/agent-runtime";

export const dynamic = "force-dynamic";

function serviceClient() {
    return createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.SUPABASE_SERVICE_ROLE_KEY!,
    );
}

async function assertDeploymentOwnership(
    authed: Awaited<ReturnType<typeof createServerSupabaseClient>>,
    userId: string,
    deploymentId: string | null,
): Promise<boolean> {
    if (!deploymentId) return false;
    const { data } = await (authed as any)
        .from("widget_deployments")
        .select("id")
        .eq("id", deploymentId)
        .eq("user_id", userId)
        .maybeSingle();
    return !!data;
}

const VALID_SOURCE_TYPES: KbSourceType[] = ["document", "url", "manual"];

function normQuestion(value: string): string {
    return value.replace(/\s+/g, " ").trim().toLowerCase();
}

async function replacePendingAnswers(svc: ReturnType<typeof serviceClient>, input: {
    userId: string;
    deploymentId: string;
    sourceId: string;
    content: string;
}) {
    const { data: existing } = await (svc as any)
        .from("deployment_qa_pairs")
        .select("question, status")
        .eq("deployment_id", input.deploymentId)
        .eq("source_id", input.sourceId);
    const approved = new Set(
        (existing || [])
            .filter((row: any) => row.status === "approved")
            .map((row: any) => normQuestion(String(row.question || ""))),
    );
    await (svc as any)
        .from("deployment_qa_pairs")
        .delete()
        .eq("deployment_id", input.deploymentId)
        .eq("source_id", input.sourceId)
        .eq("status", "pending");
    const drafts = draftQaCandidates(input.content)
        .filter((pair) => !approved.has(normQuestion(pair.question)))
        .map((pair) => ({
            user_id: input.userId,
            deployment_id: input.deploymentId,
            source_id: input.sourceId,
            question: pair.question,
            answer: pair.answer,
            status: "pending",
        }));
    if (drafts.length === 0) return;
    const { error } = await (svc as any).from("deployment_qa_pairs").insert(drafts);
    if (error) throw new Error(error.message);
}

export async function GET(request: NextRequest) {
    try {
        const authed = await createServerSupabaseClient();
        const { data: { user }, error: authError } = await authed.auth.getUser();
        if (authError || !user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const deploymentId = new URL(request.url).searchParams.get("deployment_id");
        if (!deploymentId) {
            return NextResponse.json({ error: "deployment_id is required" }, { status: 400 });
        }
        const owns = await assertDeploymentOwnership(authed, user.id, deploymentId);
        if (!owns) {
            return NextResponse.json({ error: "Deployment not found or not owned by you" }, { status: 403 });
        }

        const [sourcesRes, qaRes] = await Promise.all([
            (authed as any)
                .from("kb_sources")
                .select("id, deployment_id, source_type, title, source_url, indexing_status, indexing_error, total_chunks, last_indexed_at, is_active, checksum, created_at")
                .eq("user_id", user.id)
                .eq("deployment_id", deploymentId)
                .order("created_at", { ascending: false }),
            (authed as any)
                .from("deployment_qa_pairs")
                .select("id, deployment_id, source_id, question, answer, status, created_at")
                .eq("user_id", user.id)
                .eq("deployment_id", deploymentId)
                .order("created_at", { ascending: true }),
        ]);
        if (sourcesRes.error) return NextResponse.json({ error: sourcesRes.error.message }, { status: 500 });
        if (qaRes.error) return NextResponse.json({ error: qaRes.error.message }, { status: 500 });
        return NextResponse.json({ sources: sourcesRes.data ?? [], qa: qaRes.data ?? [] });
    } catch (err: any) {
        console.error("[widgets/knowledge/GET] Unexpected:", err);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

export async function POST(request: NextRequest) {
    try {
        const authed = await createServerSupabaseClient();
        const { data: { user }, error: authError } = await authed.auth.getUser();
        if (authError || !user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const body = await request.json();
        const deploymentId = body?.deployment_id;
        if (!deploymentId || typeof deploymentId !== "string") {
            return NextResponse.json({ error: "deployment_id is required" }, { status: 400 });
        }
        const owns = await assertDeploymentOwnership(authed, user.id, deploymentId);
        if (!owns) {
            return NextResponse.json({ error: "Deployment not found or not owned by you" }, { status: 403 });
        }

        const svc = serviceClient();
        const { data: widget } = await svc
            .from("widget_deployments")
            .select("id, user_id, template_id, user_provider_id, config")
            .eq("id", deploymentId)
            .eq("user_id", user.id)
            .maybeSingle();
        if (!widget) {
            return NextResponse.json({ error: "Deployment not found or not owned by you" }, { status: 403 });
        }

        let install;
        try {
            install = await loadTemplateInstall(svc as any, widget.template_id);
        } catch (err: any) {
            if (err instanceof TemplateMissingError) {
                return NextResponse.json({ error: err.message }, { status: 409 });
            }
            throw err;
        }

        const sourceId = typeof body.source_id === "string" ? body.source_id : null;
        let existing: any = null;
        if (sourceId) {
            const { data } = await (svc as any)
                .from("kb_sources")
                .select("id, deployment_id, user_id, source_type, title, source_url, checksum, indexing_status")
                .eq("id", sourceId)
                .eq("deployment_id", deploymentId)
                .eq("user_id", user.id)
                .maybeSingle();
            if (!data) return NextResponse.json({ error: "Source not found on this deployment" }, { status: 404 });
            existing = data;
        }

        const sourceType = (body.source_type || existing?.source_type) as KbSourceType;
        if (!sourceType || !VALID_SOURCE_TYPES.includes(sourceType)) {
            return NextResponse.json(
                { error: `source_type must be one of: ${VALID_SOURCE_TYPES.join(", ")}` },
                { status: 400 },
            );
        }
        const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : existing?.title;
        if (!title) return NextResponse.json({ error: "title is required" }, { status: 400 });

        let content = typeof body.content === "string" ? body.content : "";
        const sourceUrl = typeof body.source_url === "string" ? body.source_url : existing?.source_url;
        if (sourceType === "url") {
            if (!sourceUrl) return NextResponse.json({ error: "source_url is required" }, { status: 400 });
            if (!content.trim()) {
                try {
                    content = await textFromUrl(sourceUrl);
                } catch (err: any) {
                    const message = err?.message || "URL could not be read";
                    const failedRow = {
                        user_id: user.id,
                        deployment_id: deploymentId,
                        source_type: sourceType,
                        title,
                        source_url: sourceUrl,
                        checksum: contentChecksum(sourceUrl),
                        embedding_model: null,
                        embedding_dim: EMBEDDING_DIM,
                        indexing_status: "failed",
                        indexing_error: message,
                        total_chunks: 0,
                        is_active: true,
                        metadata: {},
                    };
                    let failedId = sourceId;
                    if (sourceId) {
                        await (svc as any).from("kb_chunks").delete().eq("source_id", sourceId);
                        const { error } = await (svc as any).from("kb_sources").update(failedRow).eq("id", sourceId);
                        if (error) throw new Error(error.message);
                    } else {
                        const { data, error } = await (svc as any).from("kb_sources").insert(failedRow).select("id").single();
                        if (error || !data) throw new Error(error?.message || "Failed to record the source");
                        failedId = data.id;
                    }
                    return NextResponse.json({
                        source_id: failedId,
                        chunk_count: 0,
                        indexing_status: "failed",
                        error: message,
                    });
                }
            }
        }
        if (!content || content.trim().length === 0) {
            return NextResponse.json({ error: "content is required" }, { status: 400 });
        }

        const checksum = contentChecksum(content);
        if (
            existing &&
            existing.checksum === checksum &&
            (existing.indexing_status === "ready" || existing.indexing_status === "indexed")
        ) {
            return NextResponse.json({
                source_id: existing.id,
                chunk_count: null,
                indexing_status: existing.indexing_status === "indexed" ? "ready" : existing.indexing_status,
            });
        }

        const gateway = await resolveWidgetGateway({ supabase: svc as any, widget });
        const result = await ingestKbSource({
            supabase: svc as any,
            gateway,
            userId: user.id,
            deploymentId,
            sourceId,
            sourceType,
            title,
            content,
            sourceUrl: sourceType === "url" ? sourceUrl : null,
            filePath: typeof body.file_name === "string" ? body.file_name : null,
            mimeType: typeof body.mime_type === "string" ? body.mime_type : null,
            chunkSize: install.retrieval?.chunkSize ?? null,
            chunkOverlap: install.retrieval?.chunkOverlap ?? null,
            settingsError: install.retrievalError,
        });

        if (result.status === "ready") {
            await replacePendingAnswers(svc, {
                userId: user.id,
                deploymentId,
                sourceId: result.sourceId,
                content,
            });
        }

        return NextResponse.json({
            source_id: result.sourceId,
            chunk_count: result.chunkCount,
            indexing_status: result.status,
            error: result.error ?? null,
        });
    } catch (err: any) {
        console.error("[widgets/knowledge/POST] Unexpected:", err);
        return NextResponse.json({ error: err?.message || "Internal server error" }, { status: 500 });
    }
}

export async function PATCH(request: NextRequest) {
    try {
        const authed = await createServerSupabaseClient();
        const { data: { user }, error: authError } = await authed.auth.getUser();
        if (authError || !user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const body = await request.json();
        const deploymentId = body?.deployment_id;
        const qaId = body?.qa_id;
        const status = body?.status;
        if (!deploymentId || !qaId) {
            return NextResponse.json({ error: "deployment_id and qa_id are required" }, { status: 400 });
        }
        if (status !== "approved" && status !== "rejected") {
            return NextResponse.json({ error: "status must be approved or rejected" }, { status: 400 });
        }
        const owns = await assertDeploymentOwnership(authed, user.id, deploymentId);
        if (!owns) return NextResponse.json({ error: "Deployment not found or not owned by you" }, { status: 403 });

        const svc = serviceClient();
        const { data, error } = await (svc as any)
            .from("deployment_qa_pairs")
            .update({ status })
            .eq("id", qaId)
            .eq("deployment_id", deploymentId)
            .eq("user_id", user.id)
            .select("id, status, deployment_id")
            .maybeSingle();
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        if (!data) return NextResponse.json({ error: "Answer not found on this deployment" }, { status: 404 });
        return NextResponse.json({ qa: data });
    } catch (err: any) {
        console.error("[widgets/knowledge/PATCH] Unexpected:", err);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

export async function DELETE(request: NextRequest) {
    try {
        const authed = await createServerSupabaseClient();
        const { data: { user }, error: authError } = await authed.auth.getUser();
        if (authError || !user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const url = new URL(request.url);
        const deploymentId = url.searchParams.get("deployment_id");
        const sourceId = url.searchParams.get("source_id");
        if (!deploymentId || !sourceId) {
            return NextResponse.json({ error: "deployment_id and source_id are required" }, { status: 400 });
        }
        const owns = await assertDeploymentOwnership(authed, user.id, deploymentId);
        if (!owns) return NextResponse.json({ error: "Deployment not found or not owned by you" }, { status: 403 });

        const svc = serviceClient();
        const { error } = await (svc as any)
            .from("kb_sources")
            .delete()
            .eq("id", sourceId)
            .eq("deployment_id", deploymentId)
            .eq("user_id", user.id);
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ deleted: sourceId });
    } catch (err: any) {
        console.error("[widgets/knowledge/DELETE] Unexpected:", err);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}
