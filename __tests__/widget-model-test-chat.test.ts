/**
 * Agent screen test chat sends the model selected on screen, saved or not.
 *
 * Run: npx tsx --test __tests__/widget-model-test-chat.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { join } from "path";
import { widgetModelOptions, initialScreenModel } from "../lib/members/provider-row";
import { runProviderTestChat, NO_MODEL_SELECTED } from "../lib/members/provider-test-chat";
import { encryptKey } from "../lib/agent-runtime/crypto-keys";
import { resolveInferencePlan } from "../lib/agent-runtime/inference";

const FIXTURE = [
    { id: "fixture-model-a", name: "Fixture A" },
    { id: "fixture-model-b", name: "Fixture B" },
    { id: "fixture-model-c", name: "Fixture C" },
];
const FIXTURE_KEY = "fixture-key-not-a-secret";
const OLD_NAMES = [
    "Claude Sonnet 4",
    "Claude Opus 4",
    "Claude 3.5 Haiku",
    "Claude 3.5 Sonnet",
    "Claude 3 Haiku",
];

function rootFile(path: string): string {
    return readFileSync(join(__dirname, "..", path), "utf8");
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

describe("agent model test chat", () => {
    it("the dropdown is the stored list and not the five old names", () => {
        const options = widgetModelOptions(FIXTURE);
        assert.deepEqual(options.map((row) => row.id), FIXTURE.map((row) => row.id));
        for (const name of OLD_NAMES) {
            assert.equal(options.some((row) => row.label === name || row.id === name), false);
        }
        const editor = rootFile("components/members/widgets/WidgetEditor.tsx");
        for (const name of OLD_NAMES) assert.equal(editor.includes(name), false, name);
        assert.equal(editor.includes("widgetModelOptions("), true);
        assert.equal(editor.includes("until that model is saved"), false);
        assert.equal(/won't show|will not show/i.test(editor), false);
        const section = editor.slice(editor.indexOf("Test message"), editor.indexOf("Embedding Model"));
        assert.equal(section.includes("No model is selected."), true);
        assert.equal(section.includes("if (!selectedModel) return;"), true);
        assert.ok(section.indexOf("if (!selectedModel) return;") < section.indexOf("/api/members/widgets/test-chat"));
        assert.equal(section.includes("model: selectedModel"), true);
    });

    it("sends the unsaved selection, not a previously saved model id", async () => {
        const calls: { model?: string }[] = [];
        const fetchImpl: typeof fetch = async (_url, init) => {
            calls.push(JSON.parse(String(init?.body)));
            return jsonResponse({ content: [{ text: "pong" }] });
        };
        const outcome = await runProviderTestChat({
            model: "fixture-model-c",
            storedModels: FIXTURE,
            apiKey: FIXTURE_KEY,
            provider: "anthropic",
            message: "hello",
            fetchImpl,
        });
        assert.equal(outcome.status, 200);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].model, "fixture-model-c");
        if ("reply" in outcome.body) assert.equal(outcome.body.reply, "pong");
        assert.equal(JSON.stringify(outcome.body).includes(FIXTURE_KEY), false);
        const route = rootFile("app/api/members/widgets/test-chat/route.ts");
        assert.equal(route.includes("model: body.model"), true);
        assert.equal(route.includes("selected_model"), false);
    });

    it("does not call the provider when no model is selected", async () => {
        let calls = 0;
        const fetchImpl: typeof fetch = async () => {
            calls += 1;
            return jsonResponse({});
        };
        const outcome = await runProviderTestChat({
            model: "",
            storedModels: FIXTURE,
            apiKey: FIXTURE_KEY,
            provider: "anthropic",
            message: "hello",
            fetchImpl,
        });
        assert.equal(calls, 0);
        assert.equal(outcome.status, 400);
        assert.equal("error" in outcome.body && outcome.body.error, NO_MODEL_SELECTED);
    });

    it("returns the provider error and does not keep the key", async () => {
        const fetchImpl: typeof fetch = async () => jsonResponse(
            { error: { message: `bad ${FIXTURE_KEY}` } },
            401,
        );
        const outcome = await runProviderTestChat({
            model: "fixture-model-b",
            storedModels: FIXTURE,
            apiKey: FIXTURE_KEY,
            provider: "anthropic",
            message: "hello",
            fetchImpl,
        });
        assert.equal(outcome.status, 502);
        const error = "error" in outcome.body ? outcome.body.error : "";
        assert.equal(error.includes(FIXTURE_KEY), false);
        assert.equal(error.includes("[redacted]"), true);
        assert.equal(error.includes("401"), true);
    });

    it("Save keeps the agent model when that id is in the stored list", async () => {
        assert.equal(initialScreenModel("fixture-model-c", "fixture-model-a", FIXTURE), "fixture-model-c");
        const providerRow = {
            provider: "anthropic",
            api_key_encrypted: encryptKey(FIXTURE_KEY),
            base_url: null,
            is_active: true,
            is_valid: true,
            selected_model: "fixture-model-a",
            available_models: FIXTURE,
        };
        const supabase = {
            from(table: string) {
                const result = table === "user_ai_providers" ? { data: providerRow } : { data: [] };
                const api: any = {
                    select() { return api; },
                    eq() { return api; },
                    order() { return api; },
                    single() { return Promise.resolve(result); },
                    then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
                        return Promise.resolve(result).then(resolve, reject);
                    },
                };
                return api;
            },
        };
        const plan = await resolveInferencePlan({
            supabase: supabase as any,
            widget: {
                user_provider_id: "provider-1",
                config: { model: "fixture-model-c" },
                temperature: 0,
                max_tokens: 16,
            },
        });
        assert.equal(plan.model, "fixture-model-c");
    });
});
