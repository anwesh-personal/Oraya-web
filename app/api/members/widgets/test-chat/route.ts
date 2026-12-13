// Test chat from the agent screen. Uses the posted model id, not the saved one.

import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { decryptKey } from "@/lib/agent-runtime/crypto-keys";
import { runProviderTestChat } from "@/lib/members/provider-test-chat";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
    try {
        const supabase = await createServerSupabaseClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();
        if (authError || !user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }

        const body = await request.json();
        const providerId = body?.provider_id;
        if (!providerId) {
            return NextResponse.json({ error: "provider_id is required" }, { status: 400 });
        }

        const { data: row, error: rowError } = await (supabase as any)
            .from("user_ai_providers")
            .select("provider, api_key_encrypted, base_url, available_models")
            .eq("id", providerId)
            .eq("user_id", user.id)
            .single();
        if (rowError || !row) {
            return NextResponse.json({ error: "Provider not found" }, { status: 404 });
        }

        const apiKey = decryptKey(row.api_key_encrypted);
        if (!apiKey) {
            return NextResponse.json({ error: "Stored key could not be read" }, { status: 400 });
        }

        const outcome = await runProviderTestChat({
            model: body.model,
            storedModels: row.available_models,
            apiKey,
            provider: row.provider,
            baseUrl: row.base_url,
            message: typeof body.message === "string" ? body.message : "",
        });
        return NextResponse.json(outcome.body, { status: outcome.status });
    } catch (err: any) {
        console.error("[widgets/test-chat] failed");
        return NextResponse.json({ error: "Test failed" }, { status: 500 });
    }
}
