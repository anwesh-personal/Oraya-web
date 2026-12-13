// The faculties a URL install receives from its agent template.
// Read at answer time. A desktop brain is not part of this install.

import type { SupabaseClient } from "@supabase/supabase-js";

export class TemplateMissingError extends Error {
    constructor() {
        super("Installed template is missing");
        this.name = "TemplateMissingError";
    }
}

export interface RetrievalSettings {
    chunkSize: number;
    chunkOverlap: number;
    topK: number;
}

export interface TemplateInstall {
    templateId: string;
    corePrompt: string;
    memories: Array<{ category: "knowledge" | "skill"; content: string }>;
    promptStack: Array<{ content: string; priority: number; is_active: boolean }>;
    rules: Array<{ content: string; severity: string; is_active: boolean }>;
    training: Array<{ user_input: string; expected_output: string; is_active: boolean }>;
    manualKnowledge: Array<{ name: string; content: string; is_active: boolean }>;
    retrieval: RetrievalSettings | null;
    retrievalError: string | null;
}

export interface ApprovedAnswer {
    question: string;
    answer: string;
    status: "approved";
    deploymentId: string;
}

const INSTALL_MEMORY_CATEGORIES = new Set(["knowledge", "skill"]);

type KnowledgeRow = {
    name?: string | null;
    content?: string | null;
    kb_type?: string | null;
    is_active?: boolean | null;
    chunk_size?: number | null;
    chunk_overlap?: number | null;
    max_chunks_per_query?: number | null;
};

export function selectInstallMemories(rows: Array<{ category?: string | null; content?: string | null }>): TemplateInstall["memories"] {
    return rows
        .filter((row) => INSTALL_MEMORY_CATEGORIES.has(String(row.category || "")) && typeof row.content === "string" && row.content.trim())
        .map((row) => ({
            category: row.category as "knowledge" | "skill",
            content: String(row.content).trim(),
        }));
}

export function resolveRetrievalSettings(rows: KnowledgeRow[]): RetrievalSettings | { error: string } {
    const active = rows.filter((row) => row.is_active !== false);
    if (active.length === 0) return { error: "Installed template has no chunk settings" };

    const usable = active.filter((row) =>
        Number.isInteger(row.chunk_size) &&
        Number.isInteger(row.chunk_overlap) &&
        Number.isInteger(row.max_chunks_per_query)
    );
    if (usable.length !== active.length) return { error: "Installed template chunk settings are missing" };

    const first = usable[0];
    const agrees = usable.every((row) =>
        row.chunk_size === first.chunk_size &&
        row.chunk_overlap === first.chunk_overlap &&
        row.max_chunks_per_query === first.max_chunks_per_query
    );
    if (!agrees) return { error: "Installed template chunk settings disagree" };

    const chunkSize = first.chunk_size as number;
    const chunkOverlap = first.chunk_overlap as number;
    const topK = first.max_chunks_per_query as number;
    if (chunkSize < 1 || chunkOverlap < 0 || chunkOverlap >= chunkSize || topK < 1) {
        return { error: "Installed template chunk settings are missing" };
    }
    return { chunkSize, chunkOverlap, topK };
}

async function readRows(query: PromiseLike<{ data: any; error: { message: string } | null }>, label: string): Promise<any[]> {
    const { data, error } = await query;
    if (error) throw new Error(`${label}: ${error.message}`);
    return data ?? [];
}

export async function loadTemplateInstall(supabase: SupabaseClient, templateId: string | null | undefined): Promise<TemplateInstall> {
    if (!templateId) throw new TemplateMissingError();

    const { data: template, error } = await (supabase as any)
        .from("agent_templates")
        .select("id, core_prompt")
        .eq("id", templateId)
        .maybeSingle();
    if (error) throw new Error(`Installed template could not be read: ${error.message}`);
    if (!template) throw new TemplateMissingError();

    const [memories, prompts, rules, examples, knowledge] = await Promise.all([
        readRows(
            (supabase as any).from("agent_template_memories")
                .select("category, content, sort_order")
                .eq("template_id", templateId)
                .eq("is_active", true)
                .is("version_removed", null)
                .in("category", ["knowledge", "skill"])
                .order("sort_order"),
            "Factory memories",
        ),
        readRows(
            (supabase as any).from("agent_template_prompts")
                .select("content, priority, is_active")
                .eq("template_id", templateId)
                .eq("is_active", true)
                .order("priority"),
            "Prompt stack",
        ),
        readRows(
            (supabase as any).from("agent_template_rules")
                .select("content, severity, is_active, sort_order")
                .eq("template_id", templateId)
                .eq("is_active", true)
                .order("sort_order"),
            "Rules",
        ),
        readRows(
            (supabase as any).from("agent_template_examples")
                .select("user_input, expected_output, is_active, sort_order")
                .eq("template_id", templateId)
                .eq("is_active", true)
                .order("sort_order"),
            "Training examples",
        ),
        readRows(
            (supabase as any).from("agent_template_knowledge_bases")
                .select("name, content, kb_type, is_active, chunk_size, chunk_overlap, max_chunks_per_query")
                .eq("template_id", templateId)
                .eq("is_active", true),
            "Template knowledge",
        ),
    ]);

    const retrieval = resolveRetrievalSettings(knowledge);
    return {
        templateId,
        corePrompt: typeof template.core_prompt === "string" ? template.core_prompt : "",
        memories: selectInstallMemories(memories),
        promptStack: prompts
            .filter((row) => typeof row.content === "string" && row.content.trim())
            .map((row) => ({ content: row.content, priority: row.priority ?? 0, is_active: row.is_active !== false })),
        rules: rules
            .filter((row) => typeof row.content === "string" && row.content.trim())
            .map((row) => ({ content: row.content, severity: row.severity || "important", is_active: row.is_active !== false })),
        training: examples
            .filter((row) => row.user_input && row.expected_output)
            .map((row) => ({ user_input: row.user_input, expected_output: row.expected_output, is_active: row.is_active !== false })),
        manualKnowledge: knowledge
            .filter((row) => row.kb_type === "manual" && typeof row.content === "string" && row.content.trim())
            .map((row) => ({ name: row.name || "Knowledge", content: row.content, is_active: row.is_active !== false })),
        retrieval: "error" in retrieval ? null : retrieval,
        retrievalError: "error" in retrieval ? retrieval.error : null,
    };
}

export async function loadApprovedDeploymentQa(
    supabase: SupabaseClient,
    userId: string,
    deploymentId: string,
): Promise<ApprovedAnswer[]> {
    const rows = await readRows(
        (supabase as any).from("deployment_qa_pairs")
            .select("question, answer, status, deployment_id")
            .eq("user_id", userId)
            .eq("deployment_id", deploymentId)
            .eq("status", "approved"),
        "Approved answers",
    );
    return rows
        .filter((row) => row.status === "approved" && row.deployment_id === deploymentId && row.question && row.answer)
        .map((row) => ({
            question: String(row.question),
            answer: String(row.answer),
            status: "approved" as const,
            deploymentId,
        }));
}
