const RESET = new Set([
    "id",
    "api_key",
    "secret_key",
    "created_at",
    "updated_at",
    "total_conversations",
    "total_messages",
    "total_tokens_used",
    "agent_templates",
]);

export function duplicateWidgetRow(
    source: Record<string, unknown>,
    keys: { apiKey: string; secretKey: string },
    name: string,
): Record<string, unknown> {
    const row: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(source)) {
        if (RESET.has(key)) continue;
        row[key] = value;
    }
    row.api_key = keys.apiKey;
    row.secret_key = keys.secretKey;
    row.name = name.trim();
    row.total_conversations = 0;
    row.total_messages = 0;
    row.total_tokens_used = 0;
    return row;
}
