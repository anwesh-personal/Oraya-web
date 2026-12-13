// One test message from the agent screen.
// The model id is whatever is selected on that screen, saved or not.
// No model means no provider call.

import { buildUpstreamRequest, parseBlockingResponse } from "@/lib/agent-runtime/providers";
import { redactSecrets } from "@/lib/members/live-provider-models";
import { modelsOnScreen } from "@/lib/members/provider-row";
import type { LiveModel } from "@/lib/members/live-provider-models";

export const NO_MODEL_SELECTED = "No model is selected.";

type FetchLike = typeof fetch;

export type TestChatOutcome = {
    status: number;
    body: { error: string } | { reply: string; model: string };
};

function providerFailure(status: number, text: string, secrets: string[]): string {
    let message = text;
    try {
        const body = JSON.parse(text);
        const nested = body?.error?.message || body?.error || body?.message;
        if (typeof nested === "string" && nested.trim()) message = nested;
    } catch {
        /* provider sent a non-JSON body */
    }
    return redactSecrets(`HTTP ${status}: ${message}`, secrets);
}

export async function runProviderTestChat(args: {
    model: unknown;
    storedModels: LiveModel[] | null | undefined;
    apiKey: string;
    provider: string;
    baseUrl?: string | null;
    message: string;
    fetchImpl?: FetchLike;
}): Promise<TestChatOutcome> {
    const model = typeof args.model === "string" ? args.model.trim() : "";
    const stored = modelsOnScreen({ available_models: args.storedModels });
    if (!model) {
        return { status: 400, body: { error: NO_MODEL_SELECTED } };
    }
    if (!stored.some((row) => row.id === model)) {
        return { status: 400, body: { error: "That model is not in the stored list." } };
    }
    const message = args.message.trim();
    if (!message) {
        return { status: 400, body: { error: "Type a message." } };
    }

    const fetchImpl = args.fetchImpl || fetch;
    let req;
    try {
        req = buildUpstreamRequest({
            provider: args.provider,
            apiKey: args.apiKey,
            model,
            messages: [{ role: "user", content: message }],
            temperature: 0,
            maxTokens: 256,
            stream: false,
            baseUrl: args.baseUrl || undefined,
        });
    } catch (err: any) {
        return {
            status: 400,
            body: { error: redactSecrets(err?.message || "Could not build the provider request", [args.apiKey]) },
        };
    }

    const res = await fetchImpl(req.url, {
        method: "POST",
        headers: req.headers,
        body: JSON.stringify(req.body),
    });
    if (!res.ok) {
        const text = await res.text();
        return { status: 502, body: { error: providerFailure(res.status, text, [args.apiKey]) } };
    }

    let data: any = {};
    try {
        data = await res.json();
    } catch {
        data = {};
    }
    const parsed = parseBlockingResponse(args.provider, data);
    if (!parsed.content) {
        return { status: 502, body: { error: "The provider returned an empty reply." } };
    }
    return { status: 200, body: { reply: parsed.content, model } };
}
