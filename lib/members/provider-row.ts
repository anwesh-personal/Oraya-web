// What Validate stores, what the screen shows, and what a model click persists.
// The live call's ids are the whole catalogue. Nothing here invents model ids.

import type { LiveModel, LiveProviderResult } from "@/lib/members/live-provider-models";

export interface ValidatedInsert {
    user_id: string;
    provider: string;
    label: string;
    api_key_encrypted: string;
    api_key_hint: string;
    base_url: string | null;
    is_valid: true;
    validated_at: string;
    validation_error: null;
    available_models: LiveModel[];
    selected_model: null;
    models_fetched_at: string;
    is_active: true;
}

export function keyHint(key: string): string {
    if (key.length <= 4) return "••••";
    return "•••" + key.slice(-4);
}

export function modelsFromValidate(
    result: LiveProviderResult,
): { store: false; error: string } | { store: true; models: LiveModel[] } {
    if (!result.valid) {
        return { store: false, error: result.error || "The provider rejected this key." };
    }
    if (result.no_model_list) {
        return { store: true, models: [] };
    }
    if (result.models.length === 0) {
        return { store: false, error: "The provider returned no models." };
    }
    return { store: true, models: result.models };
}

/** Stored models are on screen as soon as Validate writes the row. No second save. */
export function modelsOnScreen(row: { available_models?: LiveModel[] | null } | null | undefined): LiveModel[] {
    return Array.isArray(row?.available_models) ? row.available_models : [];
}

export function modelRows(models: LiveModel[] | null | undefined): { id: string; label: string }[] {
    return modelsOnScreen({ available_models: models }).map((model) => ({
        id: model.id,
        label: model.name && model.name !== model.id ? `${model.name} (${model.id})` : model.id,
    }));
}

/** Agent model menu. Stored rows only. Nothing is added from a catalogue. */
export function widgetModelOptions(stored: LiveModel[] | null | undefined) {
    return modelRows(stored);
}

/** What the agent screen shows before Save. An id must already be in the stored list. */
export function initialScreenModel(
    agentModel: unknown,
    providerSelected: unknown,
    stored: LiveModel[] | null | undefined,
): string {
    const ids = new Set(modelsOnScreen({ available_models: stored }).map((model) => model.id));
    const agent = typeof agentModel === "string" ? agentModel.trim() : "";
    if (agent && ids.has(agent)) return agent;
    const saved = typeof providerSelected === "string" ? providerSelected.trim() : "";
    if (saved && ids.has(saved)) return saved;
    return "";
}

export function buildValidatedInsert(input: {
    userId: string;
    provider: string;
    label: string;
    apiKeyEncrypted: string;
    apiKeyHint: string;
    baseUrl: string | null;
    models: LiveModel[];
    now: string;
}): ValidatedInsert {
    const label = input.label.trim() || input.provider;
    return {
        user_id: input.userId,
        provider: input.provider,
        label,
        api_key_encrypted: input.apiKeyEncrypted,
        api_key_hint: input.apiKeyHint,
        base_url: input.baseUrl,
        is_valid: true,
        validated_at: input.now,
        validation_error: null,
        available_models: input.models,
        selected_model: null,
        models_fetched_at: input.now,
        is_active: true,
    };
}

export function publicProviderRow<T extends { api_key_encrypted?: string; api_key_hint?: string | null }>(row: T) {
    const rest = { ...row };
    delete rest.api_key_encrypted;
    return { ...rest, api_key_display: row.api_key_hint || "" };
}

export async function commitValidatedKey(args: {
    userId: string;
    provider: string;
    label: string;
    apiKey: string;
    baseUrl: string | null;
    live: LiveProviderResult;
    now: string;
    encrypt: (plain: string) => string;
    insert: (row: ValidatedInsert) => Promise<{ data: any; error: { message: string } | null }>;
}): Promise<{ status: number; body: Record<string, unknown> }> {
    const decision = modelsFromValidate(args.live);
    if (!decision.store) {
        return {
            status: 400,
            body: { valid: false, models: [], error: decision.error },
        };
    }

    const insertRow = buildValidatedInsert({
        userId: args.userId,
        provider: args.provider,
        label: args.label,
        apiKeyEncrypted: args.encrypt(args.apiKey),
        apiKeyHint: keyHint(args.apiKey),
        baseUrl: args.baseUrl,
        models: decision.models,
        now: args.now,
    });
    const { data, error } = await args.insert(insertRow);
    if (error || !data) {
        return {
            status: 500,
            body: { valid: false, models: [], error: error?.message || "Could not store the provider" },
        };
    }

    return {
        status: 201,
        body: {
            valid: true,
            models: decision.models,
            no_model_list: args.live.no_model_list === true,
            note: args.live.note || null,
            provider: publicProviderRow(data),
        },
    };
}

export function applyStoredSelection<T extends { available_models?: LiveModel[] | null; selected_model?: string | null }>(
    row: T,
    picked: unknown,
): { ok: false; error: string } | { ok: true; row: T & { available_models: LiveModel[]; selected_model: string } } {
    const models = modelsOnScreen(row);
    const id = typeof picked === "string" ? picked.trim() : "";
    if (models.length === 0) {
        return { ok: false, error: "This provider has no stored model list." };
    }
    if (!id || !models.some((model) => model.id === id)) {
        return { ok: false, error: "Select a model from the stored list." };
    }
    return {
        ok: true,
        row: {
            ...row,
            available_models: models,
            selected_model: id,
        },
    };
}

/** Delete drops the row, so the key and the stored models go together. */
export function deleteStoredProvider<T extends { id: string }>(
    rows: T[],
    id: string,
): { rows: T[]; removed: T | null } {
    const removed = rows.find((row) => row.id === id) || null;
    return {
        rows: rows.filter((row) => row.id !== id),
        removed,
    };
}
