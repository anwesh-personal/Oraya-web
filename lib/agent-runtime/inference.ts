// ============================================================================
// agent-runtime / inference — provider resolution + dispatch (blocking + stream)
// ============================================================================
// The single authoritative inference path for the web chatbot. Resolves an
// ORDERED list of credential candidates honouring the precedence:
//
//   BYOK (widget.user_provider_id) → managed keys
//
// The sovereign orchestrated gateway is NOT a separate global-env path. When a
// widget uses the sovereign gateway it configures it as its OWN provider (a
// BYOK `user_ai_providers` row with a base URL + ORAK key), so it resolves via
// the ordinary BYOK candidate below using that provider's OWN configured
// endpoint. There is NO global ORAYA_GATEWAY_* env var and NO hardcoded
// gateway host/key/model anywhere.
//
// Model resolution is CONFIG-DRIVEN ONLY. If no model can be resolved from the
// widget config → FAIL LOUD (422). We NEVER substitute an implicit default
// model (no "orchestrated", no gpt-*, no literal) — a silent model swap is
// deceptive. Provider failover (BYOK→managed) keeps the SAME resolved model and
// each provider uses its OWN configured endpoint.
// ============================================================================

import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatMessage, InferenceCandidate, InferencePlan, BlockingInferenceResult } from "./types";
import { decryptKey } from "./crypto-keys";
import { buildUpstreamRequest, parseBlockingResponse } from "./providers";

/**
 * Carries an HTTP status + machine-readable code so routes surface an honest,
 * structured error to the caller instead of silently degrading.
 */
export class InferenceError extends Error {
    status: number;
    code: string;
    constructor(status: number, message: string, code = "inference_error") {
        super(message);
        this.name = "InferenceError";
        this.status = status;
        this.code = code;
    }
}

/** Returns a trimmed non-empty string, or null. Used for model resolution. */
function nonEmpty(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

/** A backup key that does not answer in this time is skipped. The next key starts. */
const ATTEMPT_MS = 8000;

function attemptSignal(): AbortSignal {
    return AbortSignal.timeout(ATTEMPT_MS);
}

/**
 * Builds the ordered inference plan for a widget. Reads user_ai_providers +
 * managed_ai_keys with the service-role client (public runtime path).
 * Throws (loud) if the sovereign path is opted-in but unconfigured.
 */
export async function resolveInferencePlan(params: {
    supabase: SupabaseClient;
    widget: any;
}): Promise<InferencePlan> {
    const { supabase, widget } = params;
    const cfg: Record<string, any> = widget.config || {};
    const candidates: InferenceCandidate[] = [];

    // A widget bound to a provider uses the global key on that row.
    // If this agent has a saved model id and that id is in the stored list, send it.
    // Otherwise send the model saved on the provider row. Never substitute another id.
    let model: string | null = null;
    if (widget.user_provider_id) {
        const { data: up } = await supabase
            .from("user_ai_providers")
            .select("provider, api_key_encrypted, base_url, is_active, is_valid, selected_model, available_models")
            .eq("id", widget.user_provider_id)
            .single();
        const storedIds = Array.isArray(up?.available_models)
            ? up.available_models
                .map((row: any) => (typeof row?.id === "string" ? row.id.trim() : ""))
                .filter(Boolean)
            : [];
        const agentModel = nonEmpty(cfg.model);
        model = agentModel && storedIds.includes(agentModel)
            ? agentModel
            : nonEmpty(up?.selected_model);
        if (!model) {
            throw new InferenceError(
                422,
                "No AI model is saved on this provider. Select a model for the provider and save it. " +
                    "Refusing to substitute a default model.",
                "no_model_configured",
            );
        }
        if (up?.is_active && up?.is_valid && up?.api_key_encrypted) {
            const dk = decryptKey(up.api_key_encrypted);
            if (dk) {
                const providerName = up.provider === "custom" && up.base_url ? "custom" : up.provider;
                candidates.push({
                    source: "byok",
                    provider: providerName,
                    apiKey: dk,
                    baseUrl: up.base_url || undefined,
                });
            }
        }

        // The member's other keys for the same company, chosen key first.
        if (up?.provider && widget.user_id && model) {
            const { data: others } = await supabase
                .from("user_ai_providers")
                .select("id, provider, api_key_encrypted, base_url, is_active, is_valid, available_models")
                .eq("user_id", widget.user_id)
                .eq("provider", up.provider)
                .eq("is_active", true)
                .eq("is_valid", true)
                .neq("id", widget.user_provider_id);
            const list = Array.isArray(others) ? others : [];
            for (const row of list) {
                const ids = Array.isArray(row.available_models)
                    ? row.available_models
                        .map((item: any) => (typeof item?.id === "string" ? item.id.trim() : ""))
                        .filter(Boolean)
                    : [];
                if (ids.length > 0 && !ids.includes(model)) continue;
                if (!row.api_key_encrypted) continue;
                const dk = decryptKey(row.api_key_encrypted);
                if (!dk) continue;
                const providerName = row.provider === "custom" && row.base_url ? "custom" : row.provider;
                candidates.push({
                    source: "byok",
                    provider: providerName,
                    apiKey: dk,
                    baseUrl: row.base_url || undefined,
                });
            }
        }
    } else {
        model = nonEmpty(cfg.model) || nonEmpty(cfg.gateway_model) || nonEmpty(widget.model_override);
    }

    // Platform keys only when this widget has none of its own.
    if (candidates.length === 0) {
        const { data: slots } = await supabase
            .from("managed_ai_keys")
            .select("provider, api_key, priority")
            .eq("is_active", true)
            .order("priority", { ascending: true });
        if (slots) {
            for (const slot of slots) {
                candidates.push({ source: "managed", provider: slot.provider, apiKey: slot.api_key });
            }
        }
    }

    // ── Fail loud: no model could be resolved. Never substitute a default. ──
    if (!nonEmpty(model)) {
        throw new InferenceError(
            422,
            "No AI model is configured for this widget. Set the model in the widget's " +
                "AI Model settings (config.model), a per-deployment model_override, or enable " +
                "the sovereign gateway. Refusing to silently substitute a default model.",
            "no_model_configured",
        );
    }

    return {
        candidates,
        model: model as string,
        temperature: widget.temperature,
        maxTokens: widget.max_tokens,
    };
}

export const RETRY_NOTICE = "That key did not answer. Trying the next one.";

/** One provider attempt. A hang is cut off so the next key can start. */
export async function connectCandidate(
    plan: InferencePlan,
    candidate: InferenceCandidate,
    messages: ChatMessage[],
    stream: boolean,
): Promise<{ ok: true; response: Response } | { ok: false; detail: string }> {
    try {
        const req = buildUpstreamRequest({
            provider: candidate.provider,
            apiKey: candidate.apiKey,
            model: plan.model,
            messages,
            temperature: plan.temperature,
            maxTokens: plan.maxTokens,
            stream,
            baseUrl: candidate.baseUrl,
            endpointUrl: candidate.endpointUrl,
        });
        const res = await fetch(req.url, {
            method: "POST",
            headers: req.headers,
            body: JSON.stringify(req.body),
            signal: attemptSignal(),
        });
        if (!res.ok || (stream && !res.body)) {
            const errText = await res.text().catch(() => "Unknown error");
            return { ok: false, detail: `${res.status}: ${errText.slice(0, 180)}` };
        }
        return { ok: true, response: res };
    } catch (err: any) {
        const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
        return { ok: false, detail: timedOut ? "timed out" : (err?.message || "error") };
    }
}

/**
 * Blocking inference. Tries candidates in order until one returns content.
 * Throws InferenceError(503) when no candidate exists, InferenceError(502) when
 * every candidate failed.
 */
export async function callInferenceBlocking(
    plan: InferencePlan,
    messages: ChatMessage[],
): Promise<BlockingInferenceResult> {
    if (plan.candidates.length === 0) {
        throw new InferenceError(503, "No AI providers configured");
    }

    const failures: string[] = [];
    for (const c of plan.candidates) {
        const attempt = await connectCandidate(plan, c, messages, false);
        if (!attempt.ok) {
            failures.push(`${c.source}/${c.provider}: ${attempt.detail}`);
            continue;
        }
        const data = await attempt.response.json();
        const { content, totalTokens } = parseBlockingResponse(c.provider, data);
        if (content) {
            return {
                content,
                totalTokens,
                source: c.source,
                provider: c.provider,
                model: plan.model,
            };
        }
        failures.push(`${c.source}/${c.provider}: empty response`);
    }

    throw new InferenceError(502, `All AI providers failed: ${failures.join(" | ")}`);
}

export interface OpenStreamResult {
    response: Response;
    candidate: InferenceCandidate;
}

/**
 * Opens a streaming upstream for the first candidate that connects OK. Returns
 * the raw upstream Response (with a readable body) + the candidate used so the
 * caller can pick the right chunk parser. Throws InferenceError on exhaustion.
 */
export async function openInferenceStream(
    plan: InferencePlan,
    messages: ChatMessage[],
): Promise<OpenStreamResult> {
    if (plan.candidates.length === 0) {
        throw new InferenceError(503, "No AI provider available");
    }

    const failures: string[] = [];
    for (const c of plan.candidates) {
        const attempt = await connectCandidate(plan, c, messages, true);
        if (!attempt.ok) {
            failures.push(`${c.source}/${c.provider}: ${attempt.detail}`);
            continue;
        }
        return { response: attempt.response, candidate: c };
    }

    throw new InferenceError(502, `Provider error: ${failures.join(" | ")}`);
}
