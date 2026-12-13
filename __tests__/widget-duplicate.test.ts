import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { duplicateWidgetRow } from "../lib/members/widget-duplicate";

describe("duplicate widget", () => {
    it("copies the persona and issues a new key", () => {
        const row = duplicateWidgetRow({
            id: "old",
            user_id: "user-1",
            template_id: "vigil",
            name: "Stan-Lie",
            api_key: "wgt_old",
            secret_key: "wsk_old",
            config: { training_qa: [{ question: "q", answer: "a" }], model: "claude-opus-5-5" },
            user_provider_id: "provider-1",
            total_messages: 40,
            total_conversations: 3,
            total_tokens_used: 99,
            created_at: "then",
            agent_templates: { name: "Vigil" },
        }, { apiKey: "wgt_new", secretKey: "wsk_new" }, "Copy of Stan-Lie");

        assert.equal(row.name, "Copy of Stan-Lie");
        assert.equal(row.api_key, "wgt_new");
        assert.equal(row.secret_key, "wsk_new");
        assert.equal(row.user_id, "user-1");
        assert.equal(row.template_id, "vigil");
        assert.equal(row.user_provider_id, "provider-1");
        assert.deepEqual(row.config, { training_qa: [{ question: "q", answer: "a" }], model: "claude-opus-5-5" });
        assert.equal(row.total_messages, 0);
        assert.equal(row.id, undefined);
        assert.equal(row.agent_templates, undefined);
    });
});
