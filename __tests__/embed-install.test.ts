/**
 * URL install: template faculties in the embed prompt, deployment-scoped
 * knowledge, and no desktop brain.
 *
 * Run: npx tsx --test __tests__/embed-install.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { join } from "path";
import { composeAgentPrompt } from "../lib/agent-runtime/compose-prompt";
import { prepareEmbedTurn } from "../lib/agent-runtime/embed-turn";
import { TemplateMissingError, resolveRetrievalSettings, selectInstallMemories } from "../lib/agent-runtime/template-install";
import { chunkText, ingestKbSource, retrieveContext, EMBEDDING_MODEL_MISSING } from "../lib/agent-runtime/rag";
import { draftQaCandidates } from "../lib/agent-runtime/draft-qa";

const ROOT = join(__dirname, "..");
const DESKTOP_TABLES = new Set([
    "agent_memories",
    "agent_brains",
    "agent_prompt_stack",
    "agent_training_exchanges",
]);

function fakeDb(tables: Record<string, any[]>) {
    const calls: string[] = [];
    const rpcArgs: any[] = [];
    function from(table: string) {
        if (DESKTOP_TABLES.has(table)) {
            throw new Error(`desktop table read: ${table}`);
        }
        calls.push(table);
        if (!tables[table]) tables[table] = [];
        let rows = tables[table].slice();
        const api: any = {
            select() { return api; },
            eq(col: string, val: unknown) {
                rows = rows.filter((row) => row[col] === val);
                return api;
            },
            is(col: string, val: unknown) {
                rows = rows.filter((row) => (val === null ? row[col] == null : row[col] === val));
                return api;
            },
            in(col: string, vals: unknown[]) {
                rows = rows.filter((row) => vals.includes(row[col]));
                return api;
            },
            order() { return api; },
            maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
            insert(payload: any) {
                const list = Array.isArray(payload) ? payload : [payload];
                const stored = list.map((row: any, index: number) => ({
                    id: row.id || `${table}-${tables[table].length + index + 1}`,
                    ...row,
                }));
                tables[table].push(...stored);
                const result = { data: stored, error: null };
                const inserted: any = {
                    select() { return inserted; },
                    single: async () => ({ data: stored[0], error: null }),
                    then(resolve: any, reject: any) { return Promise.resolve(result).then(resolve, reject); },
                };
                return inserted;
            },
            update(patch: any) {
                return {
                    eq(col: string, val: unknown) {
                        for (const row of tables[table]) {
                            if (row[col] === val) Object.assign(row, patch);
                        }
                        return Promise.resolve({ error: null });
                    },
                };
            },
            delete() {
                return {
                    eq(col: string, val: unknown) {
                        tables[table] = tables[table].filter((row) => row[col] !== val);
                        return Promise.resolve({ error: null });
                    },
                };
            },
            then(resolve: any, reject: any) {
                return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
            },
        };
        return api;
    }
    return {
        from,
        calls,
        rpcArgs,
        rpc: async (_name: string, args: any) => {
            rpcArgs.push(args);
            const chunks = (tables.kb_chunks || []).filter((chunk) => chunk.deployment_id === args.p_deployment_id);
            return {
                data: chunks.map((chunk) => ({
                    chunk_id: chunk.id,
                    source_id: chunk.source_id,
                    content: chunk.content,
                    source_title: chunk.source_title,
                    source_url: chunk.source_url ?? null,
                    score: 1,
                })),
                error: null,
            };
        },
    };
}

function installTables() {
    return {
        agent_templates: [{ id: "tpl-1", core_prompt: "CORE_PROMPT" }],
        agent_template_memories: [
            { template_id: "tpl-1", category: "skill", content: "FACTORY_SKILL", is_active: true, version_removed: null, sort_order: 1 },
            { template_id: "tpl-1", category: "knowledge", content: "FACTORY_KNOWLEDGE", is_active: true, version_removed: null, sort_order: 2 },
            { template_id: "tpl-1", category: "desktop", content: "TEMPLATE_DESKTOP_CATEGORY", is_active: true, version_removed: null, sort_order: 3 },
            { template_id: "tpl-1", category: "skill", content: "REMOVED_MEMORY", is_active: true, version_removed: 2, sort_order: 4 },
        ],
        agent_template_prompts: [
            { template_id: "tpl-1", content: "STACK_LINE", priority: 1, is_active: true },
        ],
        agent_template_rules: [
            { template_id: "tpl-1", content: "RULE_LINE", severity: "important", is_active: true, sort_order: 1 },
        ],
        agent_template_examples: [
            { template_id: "tpl-1", user_input: "Already asked?", expected_output: "Template answer", is_active: true, sort_order: 1 },
        ],
        agent_template_knowledge_bases: [
            {
                template_id: "tpl-1",
                name: "Manual",
                kb_type: "manual",
                content: "MANUAL_KB",
                is_active: true,
                chunk_size: 40,
                chunk_overlap: 8,
                max_chunks_per_query: 3,
            },
        ],
        deployment_qa_pairs: [
            { user_id: "user-1", deployment_id: "dep-a", question: "Approved?", answer: "APPROVED_ANSWER", status: "approved" },
            { user_id: "user-1", deployment_id: "dep-a", question: "Pending?", answer: "PENDING_ANSWER", status: "pending" },
            { user_id: "user-1", deployment_id: "dep-b", question: "Other?", answer: "OTHER_DEPLOYMENT_ANSWER", status: "approved" },
        ],
        agent_memories: [
            { content: "DESKTOP_ONLY_MEMORY" },
        ],
        kb_sources: [],
        kb_chunks: [],
    };
}

const widgetA = {
    id: "dep-a",
    user_id: "user-1",
    template_id: "tpl-1",
    max_history: 4,
    config: {
        synced_agent_id: "desktop-agent",
        prompt_stack: [{ content: "STACK_LINE", priority: 1, is_active: true }],
        rules: [{ rule: "RULE_LINE", severity: "important", is_active: true }],
        training_qa: [{ question: "Already asked?", answer: "Template answer" }],
    },
};

function blobOf(messages: Array<{ content: string }>): string {
    return messages.map((message) => message.content).join("\n");
}

describe("url install prompt", () => {
    it("includes template faculties and this deployment's approved answers only", async () => {
        const db = fakeDb(installTables());
        const first = await prepareEmbedTurn({
            supabase: db as any,
            widget: widgetA,
            history: [],
            userMessage: "hello",
            gateway: null,
        });
        const second = await prepareEmbedTurn({
            supabase: db as any,
            widget: widgetA,
            history: [],
            userMessage: "hello",
            gateway: null,
        });
        const blob = blobOf(first.messages);
        assert.equal(blob.includes("FACTORY_SKILL"), true);
        assert.equal(blob.includes("FACTORY_KNOWLEDGE"), true);
        assert.equal(blob.includes("CORE_PROMPT"), true);
        assert.equal(blob.includes("STACK_LINE"), true);
        assert.equal(blob.split("STACK_LINE").length - 1, 1);
        assert.equal(blob.includes("RULE_LINE"), true);
        assert.equal(blob.split("RULE_LINE").length - 1, 1);
        assert.equal(blob.includes("MANUAL_KB"), true);
        assert.equal(blob.includes("Template answer"), true);
        assert.equal(blob.split("Template answer").length - 1, 1);
        assert.equal(blob.includes("APPROVED_ANSWER"), true);
        assert.equal(blob.includes("PENDING_ANSWER"), false);
        assert.equal(blob.includes("OTHER_DEPLOYMENT_ANSWER"), false);
        assert.equal(blob.includes("DESKTOP_ONLY_MEMORY"), false);
        assert.equal(blob.includes("TEMPLATE_DESKTOP_CATEGORY"), false);
        assert.equal(blob.includes("REMOVED_MEMORY"), false);
        assert.equal(db.calls.includes("agent_memories"), false);
        assert.deepEqual(first.messages, second.messages);

        const widgetB = { ...widgetA, id: "dep-b" };
        const other = await prepareEmbedTurn({
            supabase: db as any,
            widget: widgetB,
            history: [],
            userMessage: "hello",
            gateway: null,
        });
        const otherBlob = blobOf(other.messages);
        assert.equal(otherBlob.includes("OTHER_DEPLOYMENT_ANSWER"), true);
        assert.equal(otherBlob.includes("APPROVED_ANSWER"), false);
    });

    it("does not merge a desktop brain passed into compose", () => {
        const result = composeAgentPrompt({
            widget: { max_history: 2, config: {} },
            compiledCorePrompt: "CORE_PROMPT",
            history: [],
            userMessage: "hello",
            templateInstall: {
                corePrompt: "CORE_PROMPT",
                memories: [{ category: "skill", content: "FACTORY_SKILL" }, { category: "desktop", content: "DESKTOP_ONLY_MEMORY" }],
                promptStack: [],
                rules: [],
                training: [],
                manualKnowledge: [],
            },
            syncedBrain: {
                promptStack: [{ content: "DESKTOP_STACK", priority: 1, is_active: true }],
                training: [{ role: "user", content: "DESKTOP_ONLY_MEMORY", sequence: 0 }],
            },
            approvedQa: [
                { question: "Pending?", answer: "PENDING_ANSWER", status: "pending" },
                { question: "Approved?", answer: "APPROVED_ANSWER", status: "approved" },
            ],
        });
        const blob = blobOf(result.messages);
        assert.equal(blob.includes("FACTORY_SKILL"), true);
        assert.equal(blob.includes("DESKTOP_ONLY_MEMORY"), false);
        assert.equal(blob.includes("DESKTOP_STACK"), false);
        assert.equal(blob.includes("PENDING_ANSWER"), false);
        assert.equal(blob.includes("APPROVED_ANSWER"), true);
    });

    it("fails loud when the installed template row is missing", async () => {
        const db = fakeDb({ agent_templates: [], agent_memories: [{ content: "DESKTOP_ONLY_MEMORY" }] });
        await assert.rejects(
            () => prepareEmbedTurn({
                supabase: db as any,
                widget: { id: "dep-a", user_id: "user-1", template_id: "missing", max_history: 2, config: {} },
                history: [],
                userMessage: "hello",
                gateway: null,
            }),
            (err: unknown) => err instanceof TemplateMissingError,
        );
        assert.equal(db.calls.includes("agent_memories"), false);
    });

    it("blocking and stream both use the shared turn and neither reads a desktop brain", () => {
        const blocking = readFileSync(join(ROOT, "app/api/embed/chat/route.ts"), "utf8");
        const stream = readFileSync(join(ROOT, "app/api/embed/chat/stream/route.ts"), "utf8");
        assert.equal(blocking.includes("prepareEmbedTurn("), true);
        assert.equal(stream.includes("prepareEmbedTurn("), true);
        for (const source of [blocking, stream]) {
            assert.equal(source.includes("getSyncedBrainRuntimeConfig"), false);
            assert.equal(source.includes("agent_memories"), false);
            assert.equal(source.includes("synced_agent_id"), false);
        }
    });
});

describe("deployment knowledge", () => {
    it("drops non-install memory categories", () => {
        const selected = selectInstallMemories([
            { category: "skill", content: "FACTORY_SKILL" },
            { category: "desktop", content: "DESKTOP_ONLY_MEMORY" },
        ]);
        assert.deepEqual(selected, [{ category: "skill", content: "FACTORY_SKILL" }]);
    });

    it("refuses disagreeing chunk settings instead of inventing them", () => {
        const resolved = resolveRetrievalSettings([
            { is_active: true, chunk_size: 40, chunk_overlap: 8, max_chunks_per_query: 3 },
            { is_active: true, chunk_size: 80, chunk_overlap: 8, max_chunks_per_query: 3 },
        ]);
        assert.equal("error" in resolved, true);
    });

    it("chunks with the supplied settings", () => {
        const parts = chunkText("abcdefghijklmnopqrstuvwxyz012345", { chunkSize: 10, chunkOverlap: 2 });
        assert.ok(parts.length > 1);
        assert.ok(parts.every((part) => part.length <= 10));
    });

    it("does not call the provider when the embedding model is missing", async () => {
        const tables = { kb_sources: [] as any[], kb_chunks: [] as any[] };
        const db = fakeDb(tables);
        let calls = 0;
        const result = await ingestKbSource({
            supabase: db as any,
            gateway: null,
            userId: "user-1",
            deploymentId: "dep-a",
            sourceType: "manual",
            title: "Notes",
            content: "Some source text",
            embedBatch: async () => {
                calls += 1;
                throw new Error("provider called");
            },
        });
        assert.equal(calls, 0);
        assert.equal(result.status, "blocked");
        assert.equal(result.error, EMBEDDING_MODEL_MISSING);
        assert.equal(tables.kb_sources[0].indexing_status, "blocked");
        assert.equal(tables.kb_sources[0].embedding_model, null);
        assert.equal(tables.kb_sources[0].deployment_id, "dep-a");
    });

    it("does not call the provider when chunk settings are missing", async () => {
        const db = fakeDb({ kb_sources: [], kb_chunks: [] });
        let calls = 0;
        const result = await ingestKbSource({
            supabase: db as any,
            gateway: { baseUrl: "https://gateway.example", orakKey: "test", embeddingModel: "chosen-by-deployment" },
            userId: "user-1",
            deploymentId: "dep-a",
            sourceType: "manual",
            title: "Notes",
            content: "Some source text",
            chunkSize: null,
            chunkOverlap: null,
            embedBatch: async () => {
                calls += 1;
                return [];
            },
        });
        assert.equal(calls, 0);
        assert.equal(result.status, "blocked");
        assert.match(result.error || "", /chunk settings/i);
    });

    it("does not retrieve a failed or blocked source and does not embed", async () => {
        const db = fakeDb({
            kb_sources: [
                { id: "src-fail", user_id: "user-1", deployment_id: "dep-a", is_active: true, indexing_status: "failed" },
                { id: "src-block", user_id: "user-1", deployment_id: "dep-a", is_active: true, indexing_status: "blocked" },
            ],
            kb_chunks: [
                { id: "c-fail", source_id: "src-fail", deployment_id: "dep-a", content: "FAILED_SOURCE", source_title: "Fail" },
            ],
        });
        let calls = 0;
        const result = await retrieveContext({
            supabase: db as any,
            gateway: { baseUrl: "https://gateway.example", orakKey: "test", embeddingModel: "chosen-by-deployment" },
            userId: "user-1",
            deploymentId: "dep-a",
            query: "question",
            topK: 3,
            embedQuery: async () => {
                calls += 1;
                return [0.1];
            },
        });
        assert.equal(calls, 0);
        assert.equal(result.chunks.length, 0);
        assert.equal(result.status, "off");
    });

    it("does not return another deployment's chunks", async () => {
        const db = fakeDb({
            kb_sources: [
                { id: "src-a", user_id: "user-1", deployment_id: "dep-a", is_active: true, indexing_status: "ready" },
                { id: "src-b", user_id: "user-1", deployment_id: "dep-b", is_active: true, indexing_status: "ready" },
                { id: "src-fail", user_id: "user-1", deployment_id: "dep-b", is_active: true, indexing_status: "failed" },
            ],
            kb_chunks: [
                { id: "c-a", source_id: "src-a", deployment_id: "dep-a", content: "SOURCE_A", source_title: "A" },
                { id: "c-b", source_id: "src-b", deployment_id: "dep-b", content: "SOURCE_B", source_title: "B" },
                { id: "c-fail", source_id: "src-fail", deployment_id: "dep-b", content: "FAILED_SOURCE", source_title: "Fail" },
            ],
        });
        let calls = 0;
        const result = await retrieveContext({
            supabase: db as any,
            gateway: { baseUrl: "https://gateway.example", orakKey: "test", embeddingModel: "chosen-by-deployment" },
            userId: "user-1",
            deploymentId: "dep-b",
            query: "question",
            topK: 3,
            embedQuery: async () => {
                calls += 1;
                return [0.2];
            },
        });
        assert.equal(calls, 1);
        assert.equal(db.rpcArgs[0].p_deployment_id, "dep-b");
        assert.equal(db.rpcArgs[0].p_agent_id, null);
        assert.equal(db.rpcArgs[0].p_match_count, 3);
        const text = result.chunks.map((chunk) => chunk.content).join("\n");
        assert.equal(text.includes("SOURCE_B"), true);
        assert.equal(text.includes("SOURCE_A"), false);
        assert.equal(text.includes("FAILED_SOURCE"), false);
    });

    it("drafts a pending answer from a heading and not from a model", () => {
        const pairs = draftQaCandidates("# Where is the dock?\nThe dock is on the north pier.\n");
        assert.equal(pairs.length, 1);
        assert.equal(pairs[0].question, "Where is the dock?");
        assert.match(pairs[0].answer, /north pier/);
    });
});
