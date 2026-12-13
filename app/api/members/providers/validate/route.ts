// Live key check. The model list is whatever that provider returns right now.

import { NextRequest, NextResponse } from "next/server";
import { fetchLiveProviderModels } from "@/lib/members/live-provider-models";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
    try {
        const body = await request.json();
        const { provider, api_key, base_url } = body;

        if (!provider || !api_key) {
            return NextResponse.json(
                { error: "provider and api_key are required" },
                { status: 400 },
            );
        }

        const result = await fetchLiveProviderModels({
            provider,
            apiKey: api_key,
            baseUrl: base_url,
            origin: request.nextUrl.origin,
        });
        return NextResponse.json(result);
    } catch (err: any) {
        console.error("[providers/validate] Error:", err?.message || "failed");
        return NextResponse.json(
            { valid: false, models: [], error: "Validation failed" },
            { status: 500 },
        );
    }
}
