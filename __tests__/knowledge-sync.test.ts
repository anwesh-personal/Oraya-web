/**
 * Checksum cursor: unchanged files are not ingested. Changed files are.
 * Run: npx tsx --test __tests__/knowledge-sync.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { planKnowledgeSync, runKnowledgeSync } from "../lib/knowledge/sync-cursor";
import { isEmbedderModel, SOVEREIGN_EMBED_MODEL } from "../lib/knowledge/sync-embedder";
import { KNOWLEDGE_SYNC_JOB } from "../lib/knowledge/sync-schedule";

function sha(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

function fakeDb() {
    const tables: Record<string, any[]> = { kb_sources: [], kb_chunks: [] };
    const calls: string[] = [];
    function from(table: string) {
        calls.push(table);
        if (!tables[table]) tables[table] = [];
        const api: any = {
            insert(payload: any) {
                const list = Array.isArray(payload) ? payload : [payload];
                const stored = list.map((row: any, index: number) => ({
                    id: row.id || `${table}-${tables[table].length + index + 1}`,
                    ...row,
                }));
                tables[table].push(...stored);
                const inserted: any = {
                    select() { return inserted; },
                    single: async () => ({ data: stored[0], error: null }),
                    then(resolve: any, reject: any) { return Promise.resolve({ error: null }).then(resolve, reject); },
                };
                return inserted;
            },
            update(patch: any) {
                return {
                    eq(col: string, val: unknown) {
                        for (const row of tables[table]) if (row[col] === val) Object.assign(row, patch);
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
        };
        return api;
    }
    return { from, tables, calls };
}

describe("embedder model", () => {
    it("treats the sovereign embedder as an embedder and a chat model as not one", () => {
        assert.equal(isEmbedderModel(SOVEREIGN_EMBED_MODEL), true);
        assert.equal(isEmbedderModel("Qwen3-Embedding-0.6B"), true);
        assert.equal(isEmbedderModel("claude-sonnet-5-5"), false);
    });
});

describe("planKnowledgeSync", () => {
    it("ingests only a changed checksum and keeps the rest", () => {
        const same = sha("same");
        const plan = planKnowledgeSync(
            [{ path: "notes/same.md", checksum: same, sourceId: "src-1" }],
            [
                { path: "notes/same.md", checksum: same },
                { path: "notes/next.md", content: "next text" },
            ],
            "snapshot",
        );
        assert.equal("error" in plan, false);
        if ("error" in plan) return;
        assert.deepEqual(plan.unchanged, ["notes/same.md"]);
        assert.equal(plan.changed.length, 1);
        assert.equal(plan.changed[0].path, "notes/next.md");
        assert.equal(plan.changed[0].checksum, sha("next text"));
        assert.deepEqual(plan.removed, []);
    });

    it("refuses an empty snapshot that would wipe the cursor", () => {
        const plan = planKnowledgeSync(
            [{ path: "notes/same.md", checksum: sha("same"), sourceId: "src-1" }],
            [],
            "snapshot",
        );
        assert.equal("error" in plan, true);
    });

    it("refuses a path that climbs out of the tree", () => {
        const plan = planKnowledgeSync([], [{ path: "../secret.md", content: "no" }], "snapshot");
        assert.equal("error" in plan, true);
    });
});

describe("runKnowledgeSync", () => {
    it("skips an unchanged file and does not mark a blocked file as indexed", async () => {
        const db = fakeDb();
        const same = sha("same");
        const ran = await runKnowledgeSync({
            supabase: db as any,
            userId: "user-1",
            deploymentId: "dep-1",
            headSha: "abc1234",
            mode: "snapshot",
            gateway: null,
            chunkSize: null,
            chunkOverlap: null,
            settingsError: null,
            indexed: [{ path: "notes/same.md", checksum: same, sourceId: "src-1" }],
            files: [
                { path: "notes/same.md", checksum: same },
                { path: "notes/next.md", content: "brand new" },
            ],
        });
        assert.equal("error" in ran, false);
        if ("error" in ran) return;
        assert.equal(ran.files["notes/same.md"].checksum, same);
        assert.equal(ran.files["notes/next.md"], undefined);
        assert.equal(ran.results.find((row) => row.path === "notes/next.md")?.status, "blocked");
        assert.equal(db.calls.includes("kb_sources"), true);
        assert.equal(ran.results.filter((row) => row.action === "ingested").length, 1);
    });

    it("drops a path that left the snapshot", async () => {
        const db = fakeDb();
        db.tables.kb_sources.push({ id: "src-old" });
        const ran = await runKnowledgeSync({
            supabase: db as any,
            userId: "user-1",
            deploymentId: "dep-1",
            headSha: null,
            mode: "snapshot",
            gateway: null,
            chunkSize: null,
            chunkOverlap: null,
            settingsError: null,
            indexed: [{ path: "notes/gone.md", checksum: sha("gone"), sourceId: "src-old" }],
            files: [{ path: "notes/stay.md", content: "stay" }],
        });
        assert.equal("error" in ran, false);
        if ("error" in ran) return;
        assert.equal(ran.files["notes/gone.md"], undefined);
        assert.equal(db.tables.kb_sources.find((row) => row.id === "src-old"), undefined);
        assert.equal(ran.results.some((row) => row.action === "removed" && row.path === "notes/gone.md"), true);
    });
});

describe("knowledge sync schedule", () => {
    it("fires at 09:30 Asia/Kolkata by POSTing the sync route", () => {
        assert.equal(KNOWLEDGE_SYNC_JOB.localTime, "09:30");
        assert.equal(KNOWLEDGE_SYNC_JOB.timezone, "Asia/Kolkata");
        assert.equal(KNOWLEDGE_SYNC_JOB.cron, "0 4 * * *");
        assert.equal(KNOWLEDGE_SYNC_JOB.method, "POST");
        assert.equal(KNOWLEDGE_SYNC_JOB.path, "/api/internal/knowledge/sync");
        assert.equal(KNOWLEDGE_SYNC_JOB.authorization, "Bearer KNOWLEDGE_SYNC_SECRET");
        const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
        assert.deepEqual(vercel.crons, [{
            path: KNOWLEDGE_SYNC_JOB.schedulePath,
            schedule: KNOWLEDGE_SYNC_JOB.cron,
        }]);
    });
});
