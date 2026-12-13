/**
 * Validate stores the live model ids before any second save.
 * An invalid key stores nothing. Delete removes the key and the stored models.
 * Selecting a model persists that id on the row.
 *
 * Run: npx tsx --test __tests__/provider-validate-store.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { join } from "path";
import { fetchLiveProviderModels } from "../lib/members/live-provider-models";
import { decryptKey, encryptKey } from "../lib/agent-runtime/crypto-keys";
import {
    applyStoredSelection,
    commitValidatedKey,
    deleteStoredProvider,
    modelRows,
} from "../lib/members/provider-row";

const FIXTURE = [
    { id: "fixture-model-a", name: "Fixture A" },
    { id: "fixture-model-b", name: "Fixture B" },
    { id: "fixture-model-c", name: "Fixture C" },
];
const FIXTURE_KEY = "fixture-key-not-a-secret";
const NOW = "2026-12-13T00:00:00.000Z";

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

function rootFile(path: string): string {
    return readFileSync(join(__dirname, "..", path), "utf8");
}

describe("validate stores models before a second save", () => {
    it("an invalid key does not store models", async () => {
        const fetchImpl: typeof fetch = async () => jsonResponse(
            { error: { message: `bad ${FIXTURE_KEY}` } },
            401,
        );
        const live = await fetchLiveProviderModels(
            { provider: "anthropic", apiKey: FIXTURE_KEY },
            { fetch: fetchImpl },
        );
        let inserts = 0;
        const outcome = await commitValidatedKey({
            userId: "user-1",
            provider: "anthropic",
            label: "Anthropic",
            apiKey: FIXTURE_KEY,
            baseUrl: null,
            live,
            now: NOW,
            encrypt: encryptKey,
            insert: async () => {
                inserts += 1;
                return { data: null, error: null };
            },
        });
        assert.equal(live.valid, false);
        assert.equal(outcome.status, 400);
        assert.equal(inserts, 0);
        assert.deepEqual(outcome.body.models, []);
        assert.equal(String(outcome.body.error || "").includes(FIXTURE_KEY), false);
    });

    it("a valid validate stores the returned ids and they render before a second save", async () => {
        const fetchImpl: typeof fetch = async () => jsonResponse({ data: FIXTURE, has_more: false });
        const live = await fetchLiveProviderModels(
            { provider: "anthropic", apiKey: FIXTURE_KEY },
            { fetch: fetchImpl },
        );
        let stored: any = null;
        const outcome = await commitValidatedKey({
            userId: "user-1",
            provider: "anthropic",
            label: "Anthropic",
            apiKey: FIXTURE_KEY,
            baseUrl: null,
            live,
            now: NOW,
            encrypt: encryptKey,
            insert: async (row) => {
                stored = { id: "row-1", ...row };
                return { data: stored, error: null };
            },
        });
        const ids = FIXTURE.map((model) => model.id);
        assert.equal(outcome.status, 201);
        assert.deepEqual(stored.available_models.map((model: { id: string }) => model.id), ids);
        assert.equal(stored.selected_model, null);
        assert.equal(decryptKey(stored.api_key_encrypted), FIXTURE_KEY);
        const provider = outcome.body.provider as { available_models: { id: string }[]; selected_model: string | null };
        assert.equal(provider.selected_model, null);
        assert.equal("api_key_encrypted" in (outcome.body.provider as object), false);
        assert.equal(JSON.stringify(outcome.body).includes(FIXTURE_KEY), false);
        const shown = modelRows(provider.available_models);
        assert.deepEqual(shown.map((row) => row.id), ids);
        assert.deepEqual(shown.map((row) => row.label), [
            "Fixture A (fixture-model-a)",
            "Fixture B (fixture-model-b)",
            "Fixture C (fixture-model-c)",
        ]);
    });

    it("Oraya validate stores the key and no invented model ids", async () => {
        const fetchImpl: typeof fetch = async () => jsonResponse({
            valid: true,
            models: [{ name: "oraya-spark" }, { name: "oraya-core" }],
        });
        const live = await fetchLiveProviderModels(
            { provider: "oraya", apiKey: FIXTURE_KEY, origin: "https://oraya.example" },
            { fetch: fetchImpl },
        );
        let stored: any = null;
        const outcome = await commitValidatedKey({
            userId: "user-1",
            provider: "oraya",
            label: "Oraya",
            apiKey: FIXTURE_KEY,
            baseUrl: null,
            live,
            now: NOW,
            encrypt: encryptKey,
            insert: async (row) => {
                stored = { id: "oraya-1", ...row };
                return { data: stored, error: null };
            },
        });
        assert.equal(outcome.status, 201);
        assert.deepEqual(stored.available_models, []);
        assert.equal(stored.selected_model, null);
        assert.equal(JSON.stringify(stored.available_models).includes("oraya-spark"), false);
        assert.deepEqual(modelRows(stored.available_models), []);
    });

    it("delete removes the key and the stored models", () => {
        const row = {
            id: "row-1",
            api_key_encrypted: "iv:cipher",
            available_models: FIXTURE,
            selected_model: "fixture-model-a",
        };
        const after = deleteStoredProvider([row], "row-1");
        assert.equal(after.removed?.id, "row-1");
        assert.equal(after.rows.length, 0);
        assert.equal(after.rows.some((left) => left.api_key_encrypted || left.available_models.length > 0), false);

        const route = rootFile("app/api/members/providers/route.ts");
        const del = route.slice(route.indexOf("export async function DELETE"));
        assert.equal(del.includes('.from("user_ai_providers")'), true);
        assert.equal(del.includes(".delete()"), true);
        assert.equal(del.includes("available_models"), false);
    });

    it("selecting a model persists on the row and leaves the stored list in place", () => {
        const row = { available_models: FIXTURE, selected_model: null as string | null };
        const saved = applyStoredSelection(row, "fixture-model-b");
        assert.equal(saved.ok, true);
        if (!saved.ok) return;
        assert.equal(saved.row.selected_model, "fixture-model-b");
        assert.deepEqual(saved.row.available_models.map((model) => model.id), FIXTURE.map((model) => model.id));
        assert.equal(row.selected_model, null);

        const rejected = applyStoredSelection(row, "not-in-the-stored-list");
        assert.equal(rejected.ok, false);
        assert.equal(row.selected_model, null);

        const route = rootFile("app/api/members/providers/route.ts");
        const selection = route.indexOf("updates.selected_model !== undefined && !updates.api_key");
        const liveFetch = route.indexOf("await fetchLiveProviderModels", selection);
        assert.ok(selection !== -1 && liveFetch !== -1 && selection < liveFetch);
        assert.equal(route.includes("applyStoredSelection"), true);

        const inference = rootFile("lib/agent-runtime/inference.ts");
        assert.equal(inference.includes("fetchLiveProviderModels"), false);
        assert.equal(inference.includes("selected_model"), true);
    });

    it("the providers screen has no save gate in front of the stored list", () => {
        const hub = rootFile("components/members/providers/ProviderHub.tsx");
        assert.equal(/Save Key|Refresh models|until the key is saved|will not show|won't show|not show until/i.test(hub), false);
        assert.equal(hub.includes("modelRows("), true);
        assert.equal(hub.includes("stored-model-list"), true);
        assert.equal(hub.includes("delete-provider-key"), true);
        assert.equal(hub.includes(">Delete</span>"), true);
        const ids = ["anthropic", "openai", "google", "mistral", "xai", "custom", "oraya"];
        let last = -1;
        for (const id of ids) {
            const at = hub.indexOf(`id: "${id}"`);
            assert.ok(at > last, id);
            last = at;
        }
        const validateRoute = rootFile("app/api/members/providers/validate/route.ts");
        const auth = validateRoute.indexOf("getUser(");
        const commit = validateRoute.indexOf("await commitValidatedKey");
        assert.ok(auth !== -1 && commit !== -1 && auth < commit);
    });
});
