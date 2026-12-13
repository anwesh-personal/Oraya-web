/**
 * Live provider models: a fixture list is what the member can save,
 * a rejected key does not produce a save, and a widget sends the saved model id.
 *
 * Run: npx tsx --test __tests__/live-provider-models.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import { readFileSync } from "fs";
import { join } from "path";
import {
    ANTHROPIC_API_VERSION,
    ANTHROPIC_MODELS_URL,
    fetchLiveProviderModels,
    providerSaveDecision,
} from "../lib/members/live-provider-models";
import { resolveInferencePlan, InferenceError } from "../lib/agent-runtime/inference";
import { buildUpstreamRequest, parseBlockingResponse } from "../lib/agent-runtime/providers";

const FIXTURE = [
    { id: "fixture-model-a", name: "Fixture A" },
    { id: "fixture-model-b", name: "Fixture B" },
    { id: "fixture-model-c", name: "Fixture C" },
];

const BANNED = [
    "claude-sonnet-4-20250514",
    "claude-opus-4-20250514",
    "claude-3-5-haiku-20241022",
    "claude-3-5-sonnet-20241022",
    "claude-3-haiku-20240307",
];

const FIXTURE_KEY = "fixture-key-not-a-secret";

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

function listFetch(payload: unknown) {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
        const headers = Object.fromEntries(new Headers(init?.headers).entries());
        calls.push({ url: String(input), headers });
        return jsonResponse(payload);
    };
    return { fetchImpl, calls };
}

describe("live provider model lists", () => {
    const cases: { provider: string; baseUrl?: string; host: string; body: unknown }[] = [
        { provider: "openai", host: "api.openai.com", body: { data: FIXTURE } },
        { provider: "anthropic", host: "api.anthropic.com", body: { data: FIXTURE, has_more: false } },
        {
            provider: "google",
            host: "generativelanguage.googleapis.com",
            body: {
                models: FIXTURE.map((model) => ({ name: `models/${model.id}`, displayName: model.name })),
            },
        },
        { provider: "mistral", host: "api.mistral.ai", body: { data: FIXTURE } },
        { provider: "xai", host: "api.x.ai", body: { data: FIXTURE } },
        { provider: "custom", baseUrl: "https://gateway.example/v1", host: "gateway.example", body: { data: FIXTURE } },
    ];

    for (const item of cases) {
        it(`${item.provider} returns the 3 fixture models and not a baked-in list`, async () => {
            const { fetchImpl, calls } = listFetch(item.body);
            const result = await fetchLiveProviderModels(
                { provider: item.provider, apiKey: FIXTURE_KEY, baseUrl: item.baseUrl },
                { fetch: fetchImpl },
            );
            assert.equal(result.valid, true);
            assert.deepEqual(result.models.map((model) => model.id), FIXTURE.map((model) => model.id));
            for (const banned of BANNED) {
                assert.equal(result.models.some((model) => model.id === banned), false);
            }
            assert.equal(new URL(calls[0].url).host, item.host);
            if (item.provider === "anthropic") {
                assert.equal(calls[0].url.startsWith(ANTHROPIC_MODELS_URL), true);
                assert.equal(calls[0].headers["anthropic-version"], ANTHROPIC_API_VERSION);
            }
            const decision = providerSaveDecision(result, "fixture-model-b");
            assert.equal(decision.save, true);
            if (decision.save) {
                assert.equal(decision.selectedModel, "fixture-model-b");
                assert.equal(decision.models.length, 3);
            }
        });
    }

    it("an invalid key does not save", async () => {
        const { fetchImpl } = listFetch({ error: { message: `bad ${FIXTURE_KEY}` } });
        const fetchImpl401: typeof fetch = async (input, init) => {
            await fetchImpl(input, init);
            return jsonResponse({ error: { message: `bad ${FIXTURE_KEY}` } }, 401);
        };
        const result = await fetchLiveProviderModels(
            { provider: "anthropic", apiKey: FIXTURE_KEY },
            { fetch: fetchImpl401 },
        );
        assert.equal(result.valid, false);
        assert.deepEqual(result.models, []);
        assert.equal(result.error?.includes(FIXTURE_KEY), false);
        assert.equal(result.error?.includes("[redacted]"), true);
        const decision = providerSaveDecision(result, "fixture-model-a");
        assert.equal(decision.save, false);
    });

    it("Oraya key check does not invent model ids", async () => {
        const fetchImpl: typeof fetch = async () => jsonResponse({
            valid: true,
            models: [
                { name: "oraya-spark" },
                { name: "oraya-core" },
                { name: "oraya-rune" },
            ],
        });
        const result = await fetchLiveProviderModels(
            { provider: "oraya", apiKey: FIXTURE_KEY, origin: "https://oraya.example" },
            { fetch: fetchImpl },
        );
        assert.equal(result.valid, true);
        assert.equal(result.no_model_list, true);
        assert.deepEqual(result.models, []);
        const invented = providerSaveDecision(result, "oraya-spark");
        assert.equal(invented.save, false);
        const keyOnly = providerSaveDecision(result, "");
        assert.equal(keyOnly.save, true);
        if (keyOnly.save) assert.equal(keyOnly.selectedModel, null);
    });

    it("members provider files do not contain the old Anthropic ids", () => {
        const root = join(__dirname, "..");
        const files = [
            "lib/members/live-provider-models.ts",
            "app/api/members/providers/validate/route.ts",
            "app/api/members/providers/route.ts",
            "components/members/providers/ProviderHub.tsx",
            "components/members/widgets/WidgetEditor.tsx",
        ];
        for (const file of files) {
            const text = readFileSync(join(root, file), "utf8");
            for (const banned of BANNED) {
                assert.equal(text.includes(banned), false, `${file} still lists ${banned}`);
            }
        }
        const route = readFileSync(join(root, "app/api/members/providers/route.ts"), "utf8");
        const gate = route.indexOf("if (!decision.save)");
        const insert = route.indexOf(".insert(");
        assert.ok(gate !== -1 && insert !== -1 && gate < insert);
    });
});

function encryptFixture(text: string): string {
    const secret = process.env.AI_PROVIDER_ENCRYPTION_KEY
        || process.env.NEXTAUTH_SECRET
        || "oraya-default-key-change-in-production-32c";
    const key = crypto.createHash("sha256").update(secret).digest();
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
    const data = cipher.update(text, "utf8", "hex") + cipher.final("hex");
    return `${iv.toString("hex")}:${data}`;
}

function fakeSupabase(providerRow: Record<string, unknown> | null) {
    return {
        from(table: string) {
            let result = table === "user_ai_providers"
                ? { data: providerRow }
                : { data: [] };
            const api: any = {
                select() { return api; },
                eq() { return api; },
                neq() { result = { data: [] }; return api; },
                order() { return api; },
                single() { return Promise.resolve(result); },
                then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
                    return Promise.resolve(result).then(resolve, reject);
                },
            };
            return api;
        },
    };
}

describe("widget uses the saved model", () => {
    it("sends the provider selected model, not a deployment model id", async () => {
        const supabase = fakeSupabase({
            provider: "anthropic",
            api_key_encrypted: encryptFixture(FIXTURE_KEY),
            base_url: null,
            is_active: true,
            is_valid: true,
            selected_model: "fixture-model-b",
        });
        const plan = await resolveInferencePlan({
            supabase: supabase as any,
            widget: {
                user_provider_id: "provider-1",
                config: { model: BANNED[4] },
                model_override: BANNED[0],
                temperature: 0.2,
                max_tokens: 64,
            },
        });
        assert.equal(plan.model, "fixture-model-b");
        const req = buildUpstreamRequest({
            provider: plan.candidates[0].provider,
            apiKey: FIXTURE_KEY,
            model: plan.model,
            messages: [{ role: "user", content: "hi", ts: 1 }],
            temperature: plan.temperature,
            maxTokens: plan.maxTokens,
            stream: false,
        });
        assert.equal(req.body.model, "fixture-model-b");
        assert.equal(req.body.temperature, undefined);
        assert.deepEqual(req.body.messages, [{ role: "user", content: "hi" }]);
        assert.equal(JSON.stringify(req.body).includes("\"ts\""), false);
        assert.equal(req.url, "https://api.anthropic.com/v1/messages");
        assert.equal(req.headers["anthropic-version"], ANTHROPIC_API_VERSION);
        const parsed = parseBlockingResponse("anthropic", {
            content: [
                { type: "thinking", thinking: "skip" },
                { type: "text", text: "Correctness, Security, Performance, Maintainability, Style" },
            ],
            usage: { input_tokens: 3, output_tokens: 4 },
        });
        assert.equal(parsed.content, "Correctness, Security, Performance, Maintainability, Style");
    });

    it("refuses when the provider has no saved model", async () => {
        const supabase = fakeSupabase({
            provider: "openai",
            api_key_encrypted: encryptFixture(FIXTURE_KEY),
            base_url: null,
            is_active: true,
            is_valid: true,
            selected_model: null,
        });
        await assert.rejects(
            () => resolveInferencePlan({
                supabase: supabase as any,
                widget: {
                    user_provider_id: "provider-1",
                    config: { model: "fixture-model-a" },
                    temperature: 0,
                    max_tokens: 16,
                },
            }),
            (err: unknown) => err instanceof InferenceError && err.code === "no_model_configured",
        );
    });
});
