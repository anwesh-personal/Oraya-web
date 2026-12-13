// Live provider key check and model list.
// Every members-screen provider calls the vendor's current API.
// Nothing in this file is a catalogue of model ids.

export interface LiveModel {
    id: string;
    name: string;
}

export interface LiveProviderResult {
    valid: boolean;
    models: LiveModel[];
    error?: string;
    no_model_list?: boolean;
    note?: string;
}

export type ProviderSaveDecision =
    | { save: false; error: string }
    | { save: true; models: LiveModel[]; selectedModel: string | null };

export const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models";
export const ANTHROPIC_API_VERSION = "2026-10-21";

export const ORAYA_NO_MODEL_LIST =
    "Oraya does not publish a model list. The key can be saved after it is checked, but there is no model to select. No model ids were added.";

const OPENAI_MODELS_URL = "https://api.openai.com/v1/models";
const GOOGLE_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const MISTRAL_MODELS_URL = "https://api.mistral.ai/v1/models";
const XAI_MODELS_URL = "https://api.x.ai/v1/models";

type FetchLike = typeof fetch;

export function redactSecrets(text: string, secrets: string[]): string {
    let out = text || "";
    for (const secret of secrets) {
        if (secret && secret.length >= 4) out = out.split(secret).join("[redacted]");
    }
    return out.slice(0, 500);
}

export function providerSaveDecision(
    result: LiveProviderResult,
    selectedModel: unknown,
): ProviderSaveDecision {
    if (!result.valid) {
        return { save: false, error: result.error || "The provider rejected this key." };
    }
    const picked = typeof selectedModel === "string" ? selectedModel.trim() : "";
    if (result.no_model_list) {
        if (picked) {
            return {
                save: false,
                error: result.note || "This provider has no model list. Refusing to store a model id.",
            };
        }
        return { save: true, models: [], selectedModel: null };
    }
    if (result.models.length === 0) {
        return { save: false, error: "The provider returned no models." };
    }
    if (!picked || !result.models.some((model) => model.id === picked)) {
        return { save: false, error: "Select a model from the provider's live list." };
    }
    return { save: true, models: result.models, selectedModel: picked };
}

export function openAIModelsUrl(baseUrl: string): string {
    const trimmed = baseUrl.trim().replace(/\/+$/, "");
    if (trimmed.endsWith("/models")) return trimmed;
    if (trimmed.endsWith("/v1")) return `${trimmed}/models`;
    return `${trimmed}/v1/models`;
}

function uniqueModels(rows: LiveModel[]): LiveModel[] {
    const seen = new Set<string>();
    const out: LiveModel[] = [];
    for (const row of rows) {
        const id = row.id.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, name: row.name.trim() || id });
    }
    return out;
}

async function providerError(res: Response, secrets: string[]): Promise<string> {
    const text = await res.text();
    let message = text;
    try {
        const body = JSON.parse(text);
        const nested = body?.error?.message || body?.error || body?.message;
        if (typeof nested === "string" && nested.trim()) message = nested;
    } catch {
        /* provider sent a non-JSON body */
    }
    return redactSecrets(`HTTP ${res.status}: ${message}`, secrets);
}

async function getJson(res: Response): Promise<any> {
    return res.json();
}

function mapDataModels(data: any): LiveModel[] {
    const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    return uniqueModels(rows.map((row: any) => {
        const raw = String(row?.id || row?.name || "").trim();
        const id = raw.replace(/^models\//, "");
        const name = String(row?.display_name || row?.displayName || row?.name || id).replace(/^models\//, "");
        return { id, name: name || id };
    }));
}

async function listBearerModels(
    url: string,
    apiKey: string,
    fetchImpl: FetchLike,
    paginate?: (data: any, collected: LiveModel[]) => string | null,
): Promise<LiveProviderResult> {
    const collected: LiveModel[] = [];
    let nextUrl: string | null = url;
    for (let page = 0; page < 20 && nextUrl; page++) {
        const res = await fetchImpl(nextUrl, {
            headers: { Authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) {
            if (res.status === 404) {
                return {
                    valid: false,
                    models: [],
                    no_model_list: true,
                    error: "This endpoint has no model-list API. The key was not stored, and no model ids were invented.",
                };
            }
            return { valid: false, models: [], error: await providerError(res, [apiKey]) };
        }
        const data = await getJson(res);
        collected.push(...mapDataModels(data));
        nextUrl = paginate ? paginate(data, collected) : null;
    }
    return { valid: true, models: uniqueModels(collected) };
}

async function listAnthropic(apiKey: string, fetchImpl: FetchLike): Promise<LiveProviderResult> {
    const collected: LiveModel[] = [];
    let afterId = "";
    for (let page = 0; page < 20; page++) {
        const url = new URL(ANTHROPIC_MODELS_URL);
        url.searchParams.set("limit", "1000");
        if (afterId) url.searchParams.set("after_id", afterId);
        const res = await fetchImpl(url.toString(), {
            headers: {
                "anthropic-version": ANTHROPIC_API_VERSION,
                Authorization: `Bearer ${apiKey}`,
                "x-api-key": apiKey,
            },
            signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) return { valid: false, models: [], error: await providerError(res, [apiKey]) };
        const data = await getJson(res);
        collected.push(...mapDataModels(data));
        if (!data?.has_more || !data?.last_id || data.last_id === afterId) break;
        afterId = String(data.last_id);
    }
    return { valid: true, models: uniqueModels(collected) };
}

async function listGoogle(apiKey: string, fetchImpl: FetchLike): Promise<LiveProviderResult> {
    const collected: LiveModel[] = [];
    let pageToken = "";
    for (let page = 0; page < 20; page++) {
        const url = new URL(GOOGLE_MODELS_URL);
        url.searchParams.set("key", apiKey);
        url.searchParams.set("pageSize", "1000");
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(20000) });
        if (!res.ok) return { valid: false, models: [], error: await providerError(res, [apiKey]) };
        const data = await getJson(res);
        const rows = Array.isArray(data?.models) ? data.models : [];
        collected.push(...uniqueModels(rows.map((row: any) => {
            const id = String(row?.name || "").replace(/^models\//, "").trim();
            const name = String(row?.displayName || id).trim();
            return { id, name: name || id };
        })));
        if (!data?.nextPageToken || data.nextPageToken === pageToken) break;
        pageToken = String(data.nextPageToken);
    }
    return { valid: true, models: uniqueModels(collected) };
}

async function listOraya(
    apiKey: string,
    origin: string | undefined,
    fetchImpl: FetchLike,
): Promise<LiveProviderResult> {
    if (!origin) {
        return { valid: false, models: [], error: "Oraya key check needs the app origin." };
    }
    const res = await fetchImpl(`${origin.replace(/\/+$/, "")}/api/v1/keys/validate`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(20000),
    });
    let data: any = {};
    try {
        data = await res.json();
    } catch {
        data = {};
    }
    if (!res.ok || data?.valid !== true) {
        const message = typeof data?.error === "string" ? data.error : `HTTP ${res.status}`;
        return { valid: false, models: [], error: redactSecrets(message, [apiKey]) };
    }
    return {
        valid: true,
        models: [],
        no_model_list: true,
        note: ORAYA_NO_MODEL_LIST,
    };
}

export async function fetchLiveProviderModels(
    input: { provider: string; apiKey: string; baseUrl?: string | null; origin?: string },
    deps?: { fetch?: FetchLike },
): Promise<LiveProviderResult> {
    const fetchImpl = deps?.fetch || fetch;
    const apiKey = input.apiKey?.trim() || "";
    const provider = input.provider;
    const baseUrl = input.baseUrl?.trim() || "";
    if (!apiKey) return { valid: false, models: [], error: "api_key is required" };

    try {
        switch (provider) {
            case "openai":
                return await listBearerModels(OPENAI_MODELS_URL, apiKey, fetchImpl);
            case "anthropic":
                return await listAnthropic(apiKey, fetchImpl);
            case "google":
                return await listGoogle(apiKey, fetchImpl);
            case "mistral":
                return await listBearerModels(MISTRAL_MODELS_URL, apiKey, fetchImpl);
            case "xai":
                return await listBearerModels(XAI_MODELS_URL, apiKey, fetchImpl);
            case "custom":
                if (!baseUrl) return { valid: false, models: [], error: "base_url is required for custom providers" };
                return await listBearerModels(openAIModelsUrl(baseUrl), apiKey, fetchImpl);
            case "oraya":
                if (baseUrl) return await listBearerModels(openAIModelsUrl(baseUrl), apiKey, fetchImpl);
                return await listOraya(apiKey, input.origin, fetchImpl);
            default:
                return { valid: false, models: [], error: `Unsupported provider: ${provider}` };
        }
    } catch (err: any) {
        return {
            valid: false,
            models: [],
            error: redactSecrets(err?.message || "Provider request failed", [apiKey]),
        };
    }
}
