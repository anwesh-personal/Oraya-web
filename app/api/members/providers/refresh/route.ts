// Re-pull the model list for a saved provider. The key stays on the server.

import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { decryptKey } from "@/lib/agent-runtime/crypto-keys";
import { fetchLiveProviderModels } from "@/lib/members/live-provider-models";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
    try {
        const supabase = await createServerSupabaseClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const body = await request.json();
        const id = body?.id;
        if (!id) return NextResponse.json({ error: "Provider id is required" }, { status: 400 });

        const { data: row, error: rowError } = await (supabase as any)
            .from("user_ai_providers")
            .select("id, provider, api_key_encrypted, base_url, selected_model")
            .eq("id", id)
            .eq("user_id", user.id)
            .single();
        if (rowError || !row) {
            return NextResponse.json({ error: "Provider not found" }, { status: 404 });
        }

        const apiKey = decryptKey(row.api_key_encrypted);
        if (!apiKey) {
            return NextResponse.json({ error: "Stored key could not be read" }, { status: 400 });
        }

        const live = await fetchLiveProviderModels({
            provider: row.provider,
            apiKey,
            baseUrl: row.base_url,
            origin: request.nextUrl.origin,
        });
        if (!live.valid) {
            await (supabase as any)
                .from("user_ai_providers")
                .update({
                    is_valid: false,
                    validation_error: live.error || "The provider rejected this key.",
                })
                .eq("id", id)
                .eq("user_id", user.id);
            return NextResponse.json(
                { error: live.error || "The provider rejected this key." },
                { status: 400 },
            );
        }

        await (supabase as any)
            .from("user_ai_providers")
            .update({
                available_models: live.models,
                models_fetched_at: new Date().toISOString(),
                is_valid: true,
                validated_at: new Date().toISOString(),
                validation_error: null,
            })
            .eq("id", id)
            .eq("user_id", user.id);

        return NextResponse.json({
            models: live.models,
            no_model_list: live.no_model_list === true,
            note: live.note || null,
            selected_model: row.selected_model || null,
        });
    } catch (err: any) {
        console.error("[providers/refresh] Error:", err?.message || "failed");
        return NextResponse.json({ error: "Refresh failed" }, { status: 500 });
    }
}
