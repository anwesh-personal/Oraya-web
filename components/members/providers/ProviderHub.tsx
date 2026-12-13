"use client";

import { useEffect, useState, useCallback } from "react";
import {
    Trash2, Loader2, Shield, AlertTriangle, ChevronDown, ChevronUp,
    ExternalLink, Cpu, Power,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { UserAIProvider } from "@/app/dashboard/providers/page";
import { ORAYA_NO_MODEL_LIST } from "@/lib/members/live-provider-models";
import { modelRows } from "@/lib/members/provider-row";

interface ProviderCardMeta {
    id: string;
    name: string;
    logo: string;
    bgClass: string;
    colorClass: string;
    docsUrl: string;
    keyPlaceholder: string;
    description: string;
}

const PROVIDER_CARDS: ProviderCardMeta[] = [
    {
        id: "anthropic",
        name: "Anthropic",
        logo: "🧠",
        bgClass: "bg-orange-500/10",
        colorClass: "text-orange-400",
        docsUrl: "https://console.anthropic.com/settings/keys",
        keyPlaceholder: "sk-ant-...",
        description: "Validate stores the live model list from your Anthropic account.",
    },
    {
        id: "openai",
        name: "OpenAI",
        logo: "🤖",
        bgClass: "bg-emerald-500/10",
        colorClass: "text-emerald-400",
        docsUrl: "https://platform.openai.com/api-keys",
        keyPlaceholder: "sk-proj-...",
        description: "Validate stores the live model list from your OpenAI account.",
    },
    {
        id: "google",
        name: "Google AI",
        logo: "✨",
        bgClass: "bg-blue-500/10",
        colorClass: "text-blue-400",
        docsUrl: "https://aistudio.google.com/app/apikey",
        keyPlaceholder: "AIza...",
        description: "Validate stores the live model list from your Google AI account.",
    },
    {
        id: "mistral",
        name: "Mistral AI",
        logo: "🌀",
        bgClass: "bg-violet-500/10",
        colorClass: "text-violet-400",
        docsUrl: "https://console.mistral.ai/api-keys",
        keyPlaceholder: "...",
        description: "Validate stores the live model list from your Mistral account.",
    },
    {
        id: "xai",
        name: "xAI (Grok)",
        logo: "⚡",
        bgClass: "bg-sky-500/10",
        colorClass: "text-sky-400",
        docsUrl: "https://console.x.ai",
        keyPlaceholder: "xai-...",
        description: "Validate stores the live model list from your xAI account.",
    },
    {
        id: "custom",
        name: "Custom / OpenAI-Compatible",
        logo: "🔧",
        bgClass: "bg-purple-500/10",
        colorClass: "text-purple-400",
        docsUrl: "",
        keyPlaceholder: "Bearer token...",
        description: "Validate stores the live model list from your endpoint.",
    },
    {
        id: "oraya",
        name: "Oraya (ORAK Gateway)",
        logo: "🔥",
        bgClass: "bg-amber-500/10",
        colorClass: "text-amber-400",
        docsUrl: "https://myoraya.space/dashboard/api-keys",
        keyPlaceholder: "ORAK-...",
        description: "Validate checks the key. Oraya does not publish a model list.",
    },
];

function StoredModelList({
    providerId,
    models,
    selectedModel,
    onSaved,
}: {
    providerId: string;
    models: { id: string; name: string }[];
    selectedModel: string | null;
    onSaved: (id: string, model: string) => void;
}) {
    const rows = modelRows(models);
    const [pick, setPick] = useState(selectedModel || "");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        setPick(selectedModel || "");
    }, [selectedModel]);

    const choose = async (modelId: string) => {
        if (!modelId || saving) return;
        setPick(modelId);
        setSaving(true);
        setError("");
        try {
            const res = await fetch("/api/members/providers", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id: providerId, selected_model: modelId }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || "Could not save the model");
            onSaved(providerId, modelId);
        } catch (err: any) {
            setPick(selectedModel || "");
            setError(err.message || "Could not save the model");
        } finally {
            setSaving(false);
        }
    };

    if (rows.length === 0) return null;

    return (
        <div className="mt-3" data-testid="stored-model-list">
            <p className="text-xs font-medium text-[var(--surface-700)] mb-1.5">
                {rows.length} models stored
            </p>
            <div className="max-h-64 overflow-y-auto rounded-xl border border-[var(--surface-300)]">
                {rows.map((row) => {
                    const selected = pick === row.id;
                    return (
                        <button
                            key={row.id}
                            type="button"
                            onClick={() => choose(row.id)}
                            disabled={saving}
                            className={cn(
                                "w-full text-left px-3 py-2 text-xs font-mono border-b border-[var(--surface-200)] last:border-b-0 disabled:opacity-60",
                                selected
                                    ? "bg-[var(--primary)]/10 text-[var(--surface-900)]"
                                    : "text-[var(--surface-700)] hover:bg-[var(--surface-100)]"
                            )}
                        >
                            {row.label}{selected ? " Selected" : ""}
                        </button>
                    );
                })}
            </div>
            {error && <p className="text-xs text-red-400 mt-2">{error}</p>}
        </div>
    );
}

function ProviderCard({
    meta,
    existingKeys,
    onKeyAdded,
    onKeyDeleted,
    onKeyToggled,
    onModelSaved,
}: {
    meta: ProviderCardMeta;
    existingKeys: UserAIProvider[];
    onKeyAdded: (key: UserAIProvider) => void;
    onKeyDeleted: (id: string) => void;
    onKeyToggled: (id: string, active: boolean) => void;
    onModelSaved: (id: string, model: string) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    const [apiKey, setApiKey] = useState("");
    const [baseUrl, setBaseUrl] = useState("");
    const [validating, setValidating] = useState(false);
    const [validationError, setValidationError] = useState("");
    const [error, setError] = useState("");
    const [actionLoading, setActionLoading] = useState<string | null>(null);

    const hasKeys = existingKeys.length > 0;

    const validateKey = useCallback(async () => {
        if (!apiKey.trim()) return;
        if (meta.id === "custom" && !baseUrl.trim()) {
            setValidationError("Base URL is required for a custom provider.");
            return;
        }
        setValidating(true);
        setValidationError("");
        setError("");
        try {
            const res = await fetch("/api/members/providers/validate", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    provider: meta.id,
                    label: meta.name,
                    api_key: apiKey.trim(),
                    base_url: baseUrl.trim() || undefined,
                }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.valid || !data.provider) {
                setValidationError(data.error || "Invalid key");
                return;
            }
            const storedModels = Array.isArray(data.provider.available_models) && data.provider.available_models.length > 0
                ? data.provider.available_models
                : (data.models || []);
            setApiKey("");
            setBaseUrl("");
            onKeyAdded({ ...data.provider, available_models: storedModels });
        } catch (err: any) {
            setValidationError(err.message || "Validation failed");
        } finally {
            setValidating(false);
        }
    }, [apiKey, baseUrl, meta.id, meta.name, onKeyAdded]);

    const handleDelete = async (id: string) => {
        if (!confirm("Delete this API key and its stored models?")) return;
        setActionLoading(id);
        setError("");
        try {
            const res = await fetch(`/api/members/providers?id=${id}`, { method: "DELETE" });
            if (!res.ok) throw new Error("Delete failed");
            onKeyDeleted(id);
        } catch (err: any) {
            setError(err.message || "Delete failed");
        } finally {
            setActionLoading(null);
        }
    };

    const handleToggle = async (id: string, currentActive: boolean) => {
        setActionLoading(id);
        try {
            const res = await fetch("/api/members/providers", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id, is_active: !currentActive }),
            });
            if (!res.ok) throw new Error("Toggle failed");
            onKeyToggled(id, !currentActive);
        } catch { /* keep the previous state */ } finally {
            setActionLoading(null);
        }
    };

    const inputCls = "w-full px-4 py-3 rounded-xl bg-[var(--surface-100)] border border-[var(--surface-300)] text-[var(--surface-800)] placeholder:text-[var(--surface-500)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/50 transition-all";

    return (
        <div className="rounded-2xl bg-[var(--surface-50)] border border-[var(--surface-300)] overflow-hidden transition-all hover:shadow-lg">
            <div
                className={cn("px-5 py-4 border-b border-[var(--surface-300)]", meta.bgClass)}
                style={{ cursor: "pointer" }}
                onClick={() => setExpanded(!expanded)}
            >
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <span className="text-2xl">{meta.logo}</span>
                        <div>
                            <div className="flex items-center gap-2">
                                <h3 className={cn("font-semibold", meta.colorClass)}>{meta.name}</h3>
                                {meta.docsUrl && (
                                    <a
                                        href={meta.docsUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="p-1 rounded hover:bg-[var(--surface-200)] transition-colors"
                                        onClick={e => e.stopPropagation()}
                                    >
                                        <ExternalLink className="w-3.5 h-3.5 text-[var(--surface-500)]" />
                                    </a>
                                )}
                            </div>
                            <p className="text-xs text-[var(--surface-500)]">{meta.description}</p>
                        </div>
                    </div>
                    <div className="flex items-center gap-3">
                        {hasKeys ? (
                            <span className="px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[var(--success)]/15 text-[var(--success)]">
                                {existingKeys.length} Key{existingKeys.length > 1 ? "s" : ""}
                            </span>
                        ) : (
                            <span className="px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-[var(--surface-200)] text-[var(--surface-500)]">
                                Not Configured
                            </span>
                        )}
                        {expanded ? (
                            <ChevronUp className="w-4 h-4 text-[var(--surface-500)]" />
                        ) : (
                            <ChevronDown className="w-4 h-4 text-[var(--surface-500)]" />
                        )}
                    </div>
                </div>
            </div>

            {expanded && (
                <div className="divide-y divide-[var(--surface-200)]">
                    {error && (
                        <div className="px-5 py-3 text-xs text-red-400 flex items-center gap-2">
                            <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
                        </div>
                    )}
                    {existingKeys.map(key => {
                        const rows = modelRows(key.available_models);
                        return (
                            <div
                                key={key.id}
                                className={cn("px-5 py-4 transition-colors hover:bg-[var(--surface-100)]", !key.is_active && "opacity-50")}
                            >
                                <div className="flex items-center justify-between gap-3">
                                    <div className="flex items-center gap-4 min-w-0">
                                        <div className={cn(
                                            "w-2.5 h-2.5 rounded-full shrink-0",
                                            key.is_valid && key.is_active
                                                ? "bg-[var(--success)] shadow-lg shadow-green-500/30"
                                                : key.is_active
                                                    ? "bg-[var(--warning)] shadow-lg shadow-amber-500/30"
                                                    : "bg-[var(--surface-400)]"
                                        )} />
                                        <div className="min-w-0">
                                            <p className="font-medium text-sm text-[var(--surface-800)]">{key.label}</p>
                                            <div className="flex items-center gap-2 mt-1">
                                                <code className="text-xs font-mono text-[var(--surface-500)] bg-[var(--surface-200)] px-2 py-0.5 rounded">
                                                    {key.api_key_hint || "••••••••"}
                                                </code>
                                                <span className="text-[10px] font-mono text-[var(--surface-500)] truncate">
                                                    {key.selected_model ? key.selected_model : "No model selected"}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                        <button
                                            type="button"
                                            onClick={() => handleToggle(key.id, key.is_active)}
                                            disabled={actionLoading === key.id}
                                            className={cn(
                                                "px-3 py-1.5 rounded-lg text-xs font-medium transition-all",
                                                key.is_active
                                                    ? "bg-[var(--success)]/10 text-[var(--success)] hover:bg-[var(--success)]/20"
                                                    : "bg-[var(--surface-200)] text-[var(--surface-500)] hover:bg-[var(--surface-300)]"
                                            )}
                                        >
                                            {actionLoading === key.id ? (
                                                <Loader2 className="w-3 h-3 animate-spin" />
                                            ) : key.is_active ? (
                                                <span className="flex items-center gap-1"><Power className="w-3 h-3" /> Active</span>
                                            ) : (
                                                <span className="flex items-center gap-1"><Power className="w-3 h-3" /> Disabled</span>
                                            )}
                                        </button>
                                        <button
                                            type="button"
                                            data-testid="delete-provider-key"
                                            onClick={() => handleDelete(key.id)}
                                            disabled={actionLoading === key.id}
                                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold text-red-400 hover:bg-red-500/10 transition-colors"
                                        >
                                            <Trash2 className="w-4 h-4" />
                                            <span>Delete</span>
                                        </button>
                                    </div>
                                </div>
                                {rows.length > 0 ? (
                                    <StoredModelList
                                        providerId={key.id}
                                        models={key.available_models || []}
                                        selectedModel={key.selected_model || null}
                                        onSaved={onModelSaved}
                                    />
                                ) : (
                                    <p className="text-xs text-amber-300 mt-3">
                                        {meta.id === "oraya"
                                            ? ORAYA_NO_MODEL_LIST
                                            : "No stored models. Delete this key and Validate again."}
                                    </p>
                                )}
                            </div>
                        );
                    })}

                    {!hasKeys && (
                        <div className="px-5 py-5 space-y-4">
                            <p className="text-xs text-[var(--surface-500)]">
                                Paste the key and click Validate. A valid key stores the live model list on this provider.
                            </p>
                            {meta.id === "custom" && (
                                <div>
                                    <label className="block text-xs font-medium text-[var(--surface-700)] mb-1.5">Base URL</label>
                                    <input
                                        type="url"
                                        value={baseUrl}
                                        onChange={e => setBaseUrl(e.target.value)}
                                        placeholder="https://your-endpoint.com/v1"
                                        className={inputCls}
                                    />
                                </div>
                            )}
                            <div>
                                <label className="block text-xs font-medium text-[var(--surface-700)] mb-1.5">API Key</label>
                                <div className="flex gap-2">
                                    <input
                                        type="password"
                                        value={apiKey}
                                        onChange={e => { setApiKey(e.target.value); setValidationError(""); }}
                                        placeholder={meta.keyPlaceholder}
                                        className={cn(inputCls, "font-mono flex-1")}
                                    />
                                    <button
                                        type="button"
                                        onClick={validateKey}
                                        disabled={!apiKey.trim() || validating}
                                        className="px-4 py-3 rounded-xl text-xs font-semibold text-white transition-all disabled:opacity-40 shrink-0"
                                        style={{ background: "var(--gradient-primary)" }}
                                    >
                                        {validating ? <Loader2 className="w-4 h-4 animate-spin" /> : "Validate"}
                                    </button>
                                </div>
                            </div>
                            {validationError && (
                                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-xs text-red-400">
                                    {validationError}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

interface ProviderHubProps {
    providers: UserAIProvider[];
}

export default function ProviderHub({ providers: initialProviders }: ProviderHubProps) {
    const [allKeys, setAllKeys] = useState<UserAIProvider[]>(initialProviders);

    const keysByProvider = allKeys.reduce((acc, key) => {
        if (!acc[key.provider]) acc[key.provider] = [];
        acc[key.provider].push(key);
        return acc;
    }, {} as Record<string, UserAIProvider[]>);

    const handleKeyAdded = useCallback((newKey: UserAIProvider) => {
        setAllKeys(prev => [newKey, ...prev]);
    }, []);

    const handleKeyDeleted = useCallback((id: string) => {
        setAllKeys(prev => prev.filter(k => k.id !== id));
    }, []);

    const handleKeyToggled = useCallback((id: string, active: boolean) => {
        setAllKeys(prev => prev.map(k => k.id === id ? { ...k, is_active: active } : k));
    }, []);

    const handleModelSaved = useCallback((id: string, model: string) => {
        setAllKeys(prev => prev.map(k => k.id === id ? { ...k, selected_model: model } : k));
    }, []);

    const totalConfigured = PROVIDER_CARDS.filter(p => (keysByProvider[p.id]?.length ?? 0) > 0).length;

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-2xl font-bold text-[var(--surface-900)]">AI Providers</h1>
                    <p className="text-sm text-[var(--surface-500)] mt-1">
                        Select a company, paste a key, and Validate. The live model list is stored on that provider.
                    </p>
                </div>
                <div className="flex items-center gap-4">
                    <div className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--surface-100)] border border-[var(--surface-200)]">
                        <Shield className="w-4 h-4 text-[var(--primary)]" />
                        <span className="text-sm font-medium text-[var(--surface-700)]">
                            {totalConfigured} / {PROVIDER_CARDS.length} Configured
                        </span>
                    </div>
                    <div className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[var(--surface-100)] border border-[var(--surface-200)]">
                        <Cpu className="w-4 h-4 text-[var(--primary)]" />
                        <span className="text-sm font-medium text-[var(--surface-700)]">
                            {allKeys.length} Key{allKeys.length !== 1 ? "s" : ""} Total
                        </span>
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                {PROVIDER_CARDS.map(meta => (
                    <ProviderCard
                        key={meta.id}
                        meta={meta}
                        existingKeys={keysByProvider[meta.id] || []}
                        onKeyAdded={handleKeyAdded}
                        onKeyDeleted={handleKeyDeleted}
                        onKeyToggled={handleKeyToggled}
                        onModelSaved={handleModelSaved}
                    />
                ))}
            </div>
        </div>
    );
}
