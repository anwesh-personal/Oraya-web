// Embedder for one deployment's knowledge sync.
// Chat stays on the widget's chat provider. Embeddings use a separate key.
// The desktop embedder (Orakhos embedding.rs) is the working path:
// POST https://myoraya.space/api/v1/embeddings with model orakhos-embed.
// The SaaS helper appends /v1/embeddings, so the base is https://myoraya.space/api.
// The key is that customer's active ORAK key. It is not a shared platform secret.

import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveWidgetGateway, type GatewayConfig } from "../agent-runtime/gateway";

export const SOVEREIGN_EMBED_BASE = "https://myoraya.space/api";
export const SOVEREIGN_EMBED_MODEL = "orakhos-embed";

export function isEmbedderModel(model: string): boolean {
    const name = model.toLowerCase();
    return name.includes("embed") || name.startsWith("qwen3-embedding");
}

export async function resolveDeploymentEmbedder(supabase: SupabaseClient, widget: {
    user_id?: string;
    user_provider_id?: string | null;
    config?: Record<string, unknown> | null;
}): Promise<GatewayConfig | null> {
    const widgetGateway = await resolveWidgetGateway({ supabase, widget });
    if (widgetGateway && isEmbedderModel(widgetGateway.embeddingModel)) return widgetGateway;

    const userId = widget.user_id;
    if (!userId) return null;
    const { data } = await supabase
        .from("api_keys")
        .select("api_key")
        .eq("user_id", userId)
        .eq("is_active", true)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();
    const key = typeof data?.api_key === "string" ? data.api_key.trim() : "";
    if (!key) return null;
    return {
        baseUrl: SOVEREIGN_EMBED_BASE,
        orakKey: key,
        embeddingModel: SOVEREIGN_EMBED_MODEL,
    };
}
