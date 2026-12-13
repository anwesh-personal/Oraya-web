// ============================================================================
// agent-runtime / compose-prompt — the single authoritative prompt builder.
// ============================================================================
// Extracts the (previously duplicated) system-prompt composition from the two
// embed chat routes into ONE function, and FIXES the long-standing quality bug:
// the widget used only the BARE `agent_templates.core_prompt` at runtime, losing
// the template's prompt-stack / examples / rules / manual-KB that desktop
// clients receive. We now seed the base prompt from the COMPILED template
// (the same `get_user_accessible_agents` RPC + migration 046 source desktop
// uses), then layer the widget's own overrides on top — identical layering to
// before, just with a correct base.
//
// RAG grounded context + recalled memory are appended as clearly-delimited
// blocks when present; when absent the prompt is byte-identical to the legacy
// composition (modulo the compiled-base fix), preserving backward compatibility.
// ============================================================================

import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatMessage, RagResult } from "./types";

export type SyncedBrainRuntimeConfig = {
    promptStack: Array<{ content: string; priority: number; is_active: boolean }>;
    // The widget's existing few-shot semantics are full-list injection. This is
    // intentionally distinct from desktop's relevance-selected training path.
    training: Array<{ role: "user" | "assistant"; content: string; sequence: number }>;
};

/** Fetch canonical opt-in agent configuration without copying it into widgets. */
export async function getSyncedBrainRuntimeConfig(params: {
    supabase: SupabaseClient; userId: string; agentId: string | null | undefined;
}): Promise<SyncedBrainRuntimeConfig | null> {
    const { supabase, userId, agentId } = params;
    if (!agentId) return null;
    const { data: brain } = await (supabase as any).from("agent_brains")
        .select("agent_id").eq("agent_id", agentId).eq("user_id", userId).eq("synced_brain", true).maybeSingle();
    if (!brain) return null;
    const [{ data: stack }, { data: exchanges }] = await Promise.all([
        (supabase as any).from("agent_prompt_stack").select("content,position,is_active")
            .eq("agent_id", agentId).eq("user_id", userId).eq("tombstone", false).order("position"),
        (supabase as any).from("agent_training_exchanges").select("role,content,turn_index")
            .eq("agent_id", agentId).eq("user_id", userId).eq("tombstone", false).order("conversation_id").order("turn_index"),
    ]);
    return {
        promptStack: (stack || []).map((row: any) => ({ content: row.content, priority: row.position, is_active: row.is_active })),
        training: (exchanges || []).filter((row: any) => row.role === "user" || row.role === "assistant")
            .map((row: any) => ({ role: row.role, content: row.content, sequence: row.turn_index })),
    };
}

/**
 * Resolves the COMPILED core prompt for a widget's template using the same RPC
 * (`get_user_accessible_agents`) + compilation (migration 046) as desktop.
 * Falls back to the bare `core_prompt` if the template isn't found in the
 * deployer's accessible set or the RPC is unavailable — so no widget can break.
 */
export async function getCompiledCorePrompt(params: {
    supabase: SupabaseClient;
    userId: string;
    templateId: string | null | undefined;
    fallbackCorePrompt: string;
}): Promise<string> {
    const { supabase, userId, templateId, fallbackCorePrompt } = params;
    if (!templateId) return fallbackCorePrompt;

    try {
        const { data, error } = await supabase.rpc("get_user_accessible_agents" as any, {
            p_user_id: userId,
        });
        if (error || !Array.isArray(data)) return fallbackCorePrompt;
        const row = (data as any[]).find((r) => r.template_id === templateId);
        const compiled = row?.template_core_prompt;
        return typeof compiled === "string" && compiled.trim().length > 0
            ? compiled
            : fallbackCorePrompt;
    } catch {
        return fallbackCorePrompt;
    }
}

export interface TemplateFacultyInstall {
    corePrompt: string;
    memories: Array<{ category: string; content: string }>;
    promptStack: Array<{ content: string; priority: number; is_active?: boolean }>;
    rules: Array<{ content: string; severity?: string; is_active?: boolean; rule?: string }>;
    training: Array<{ user_input: string; expected_output: string; is_active?: boolean }>;
    manualKnowledge: Array<{ name: string; content: string; is_active?: boolean }>;
}

export interface DeploymentAnswerPair {
    question: string;
    answer: string;
    status?: string;
}

export interface ComposeInput {
    widget: any;
    /** Compiled base prompt. When templateInstall is set, its core prompt is the base. */
    compiledCorePrompt: string;
    history: ChatMessage[];
    userMessage: string;
    /** Grounded RAG result for this turn (optional). */
    rag?: RagResult | null;
    /** Recalled visitor memory rendered as a prompt block (optional). */
    memoryContext?: string | null;
    /** Live template faculties for this URL install. */
    templateInstall?: TemplateFacultyInstall | null;
    /** Approved answers for this deployment only. Pending pairs are ignored. */
    approvedQa?: DeploymentAnswerPair[] | null;
    /**
     * Desktop brain sync. Ignored. A URL install does not merge post-install
     * desktop memories, prompt rows, or training exchanges.
     */
    syncedBrain?: SyncedBrainRuntimeConfig | null;
}

function norm(value: string): string {
    return value.replace(/\s+/g, " ").trim();
}

function takeNew(seen: Set<string>, text: string): string | null {
    const key = norm(text);
    if (!key || seen.has(key)) return null;
    seen.add(key);
    return text.trim();
}

export interface ComposeResult {
    messages: ChatMessage[];
    systemPrompt: string;
}

/**
 * Builds the full messages array (system + few-shot + history + user turn) for
 * one inference. Pure: no I/O. Mirrors the legacy layering exactly.
 */
export function composeAgentPrompt(input: ComposeInput): ComposeResult {
    const { widget, compiledCorePrompt, history, userMessage, rag, memoryContext, templateInstall, approvedQa } = input;
    const cfg: Record<string, any> = widget.config || {};
    const seen = new Set<string>();

    const templateCore = templateInstall?.corePrompt?.trim() || "";
    let systemPrompt = templateInstall
        ? templateCore
        : (cfg.core_prompt_override || widget.system_prompt_override || compiledCorePrompt || "");
    if (systemPrompt.trim()) seen.add(norm(systemPrompt));

    if (templateInstall) {
        const extras = [cfg.core_prompt_override, widget.system_prompt_override];
        for (const extra of extras) {
            if (typeof extra !== "string") continue;
            const fresh = takeNew(seen, extra);
            if (fresh) systemPrompt += "\n\n" + fresh;
        }
    }

    // Personality override (config JSONB)
    if (cfg.personality_override) {
        const po = cfg.personality_override;
        const parts: string[] = [];
        if (po.personality) parts.push(`Personality: ${po.personality}`);
        if (po.style) parts.push(`Communication style: ${po.style}`);
        if (po.tone) parts.push(`Tone: ${po.tone}`);
        if (parts.length) systemPrompt += "\n\n--- Personality ---\n" + parts.join("\n");
    }

    // Tone settings (config JSONB)
    if (cfg.tone) {
        const t = cfg.tone;
        const parts: string[] = [];
        if (t.formality !== undefined) parts.push(`Formality level: ${t.formality}/100`);
        if (t.verbosity !== undefined) parts.push(`Verbosity level: ${t.verbosity}/100`);
        if (t.emoji_usage) parts.push(`Emoji usage: ${t.emoji_usage}`);
        if (t.response_style) parts.push(`Response style: ${t.response_style}`);
        if (parts.length) systemPrompt += "\n\n--- Tone Settings ---\n" + parts.join("\n");
    }

    const templateStack = (templateInstall?.promptStack || [])
        .filter((item) => item.is_active !== false)
        .slice()
        .sort((a, b) => (a.priority || 0) - (b.priority || 0));
    const widgetStack = (cfg.prompt_stack?.length > 0 ? cfg.prompt_stack : widget.prompt_stack) || [];
    const stackParts: string[] = [];
    for (const item of [
        ...templateStack,
        ...[...widgetStack]
            .filter((item: any) => item.is_active !== false)
            .sort((a: any, b: any) => (a.priority || 0) - (b.priority || 0)),
    ]) {
        const fresh = takeNew(seen, item.content || "");
        if (fresh) stackParts.push(fresh);
    }
    if (stackParts.length) systemPrompt += "\n\n" + stackParts.join("\n\n");

    const knowledgeParts: string[] = [];
    const templateManual = (templateInstall?.manualKnowledge || []).filter((item) => item.is_active !== false);
    const widgetKnowledge = Array.isArray(widget.knowledge_base) ? widget.knowledge_base : [];
    for (const item of [
        ...templateManual.map((item) => ({ name: item.name, content: item.content })),
        ...widgetKnowledge
            .filter((item: any) => item.is_active !== false)
            .map((item: any) => ({ name: item.name, content: item.content })),
    ]) {
        const fresh = takeNew(seen, item.content || "");
        if (fresh) knowledgeParts.push(`## ${item.name || "Knowledge"}\n${fresh}`);
    }
    if (knowledgeParts.length) systemPrompt += "\n\n--- Knowledge Base ---\n" + knowledgeParts.join("\n\n");

    if (typeof cfg.raw_context === "string" && cfg.raw_context.trim()) {
        const fresh = takeNew(seen, cfg.raw_context);
        if (fresh) systemPrompt += "\n\n--- Additional Context ---\n" + fresh;
    }

    const templateRules = (templateInstall?.rules || []).filter((rule) => rule.is_active !== false);
    const widgetRules = (cfg.rules?.length > 0 ? cfg.rules : widget.rules) || [];
    const ruleLines: string[] = [];
    for (const rule of [...templateRules, ...widgetRules.filter((rule: any) => rule.is_active !== false)]) {
        const fresh = takeNew(seen, rule.content || rule.rule || "");
        if (!fresh) continue;
        ruleLines.push(`- [${rule.severity || "standard"}] ${fresh}`);
    }
    if (ruleLines.length) systemPrompt += "\n\n--- Behavioral Rules ---\n" + ruleLines.join("\n");

    const memoryLines: string[] = [];
    for (const memory of templateInstall?.memories || []) {
        if (memory.category !== "knowledge" && memory.category !== "skill") continue;
        const fresh = takeNew(seen, memory.content || "");
        if (fresh) memoryLines.push(`[${memory.category}] ${fresh}`);
    }
    if (memoryLines.length) systemPrompt += "\n\n--- Factory memories ---\n" + memoryLines.join("\n");

    // ── Recalled memory (appended before RAG so the model treats KB as primary) ──
    if (memoryContext && memoryContext.trim()) {
        systemPrompt += "\n\n--- Remembered Context (about this user) ---\n" + memoryContext.trim();
    }

    // ── RAG grounded context + citation instruction ──
    if (rag && rag.status === "grounded" && rag.chunks.length > 0) {
        const grounded = rag.chunks
            .map((c, i) => `[${i + 1}] ${c.source_title}\n${c.content}`)
            .join("\n\n");
        systemPrompt +=
            "\n\n--- Retrieved Knowledge ---\n" +
            "Use the following sources to ground your answer. Cite them inline as [1], [2], etc. " +
            "If the sources do not contain the answer, say so honestly rather than inventing facts.\n\n" +
            grounded;
    }

    // Build messages array
    const messages: ChatMessage[] = [{ role: "system", content: systemPrompt }];

    const pairSeen = new Set<string>();
    const pushPair = (question: string, answer: string) => {
        const key = `${norm(question)}\n${norm(answer)}`;
        if (!norm(question) || !norm(answer) || pairSeen.has(key)) return;
        pairSeen.add(key);
        messages.push({ role: "user", content: question.trim() });
        messages.push({ role: "assistant", content: answer.trim() });
    };

    for (const example of (templateInstall?.training || []).filter((item) => item.is_active !== false)) {
        pushPair(example.user_input, example.expected_output);
    }

    const widgetTraining = cfg.training_qa?.length > 0
        ? cfg.training_qa.map((qa: any) => ({
            user_input: qa.question,
            expected_output: qa.answer,
            is_active: qa.is_active,
        }))
        : (widget.training_data || []);
    for (const example of widgetTraining.filter((item: any) => item.is_active !== false)) {
        pushPair(example.user_input || "", example.expected_output || "");
    }

    for (const pair of approvedQa || []) {
        if (pair.status && pair.status !== "approved") continue;
        pushPair(pair.question || "", pair.answer || "");
    }

    // Conversation history (capped to max_history turns)
    messages.push(...history.slice(-(widget.max_history * 2)));

    // Current user message
    messages.push({ role: "user", content: userMessage.trim() });

    return { messages, systemPrompt };
}
