// Validate stores a good key and the live model list on the provider row.
// An invalid key is not stored.

import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { encryptKey } from "@/lib/agent-runtime/crypto-keys";
import { fetchLiveProviderModels } from "@/lib/members/live-provider-models";
import { commitValidatedKey } from "@/lib/members/provider-row";

export const dynamic = "force-dynamic";

const PROVIDERS = ["openai", "anthropic", "google", "mistral", "xai", "custom", "oraya"];

export async function POST(request: NextRequest) {
    try {
        const supabase = await createServerSupabaseClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const body = await request.json();
        const { provider, api_key, base_url, label } = body;

        if (!provider || !api_key) {
            return NextResponse.json(
                { error: "provider and api_key are required" },
                { status: 400 },
            );
        }
        if (!PROVIDERS.includes(provider)) {
            return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
        }
        if (provider === "custom" && !base_url) {
            return NextResponse.json(
                { error: "base_url is required for custom providers" },
                { status: 400 },
            );
        }

        const live = await fetchLiveProviderModels({
            provider,
            apiKey: api_key,
            baseUrl: base_url,
            origin: request.nextUrl.origin,
        });

        const outcome = await commitValidatedKey({
            userId: user.id,
            provider,
            label: typeof label === "string" && label.trim() ? label.trim() : provider,
            apiKey: api_key,
            baseUrl: base_url || null,
            live,
            now: new Date().toISOString(),
            encrypt: encryptKey,
            insert: async (row) => {
                const { data, error } = await (supabase as any)
                    .from("user_ai_providers")
                    .insert(row)
                    .select("*")
                    .single();
                return { data, error: error ? { message: error.message } : null };
            },
        });

        return NextResponse.json(outcome.body, { status: outcome.status });
    } catch (err: any) {
        console.error("[providers/validate] Error:", err?.message || "failed");
        return NextResponse.json(
            { valid: false, models: [], error: "Validation failed" },
            { status: 500 },
        );
    }
}
