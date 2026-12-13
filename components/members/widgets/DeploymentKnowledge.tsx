"use client";

import { useCallback, useEffect, useState } from "react";
import { Database, FileText, Globe, BookOpen, Trash2, RefreshCw } from "lucide-react";

interface TemplateKnowledgeRow {
    id: string;
    name: string;
    kb_type: string;
    description?: string | null;
    content?: string | null;
    total_chunks?: number;
    retrieval_strategy?: string;
}

interface TemplateMemoryRow {
    id: string;
    category: string;
    content: string;
    importance?: number;
}

interface SourceRow {
    id: string;
    source_type: string;
    title: string;
    source_url?: string | null;
    indexing_status: string;
    indexing_error?: string | null;
    total_chunks?: number;
}

interface QaRow {
    id: string;
    question: string;
    answer: string;
    status: string;
    source_id: string;
}

function displayStatus(status: string): string {
    if (status === "indexed") return "ready";
    if (status === "degraded") return "failed";
    if (status === "pending") return "indexing";
    return status;
}

function statusStyle(status: string): { background: string; color: string } {
    if (status === "ready") return { background: "color-mix(in srgb, #22c55e 12%, transparent)", color: "#16a34a" };
    if (status === "failed") return { background: "color-mix(in srgb, #ef4444 12%, transparent)", color: "#dc2626" };
    if (status === "blocked") return { background: "color-mix(in srgb, #f59e0b 14%, transparent)", color: "#b45309" };
    return { background: "color-mix(in srgb, var(--primary) 12%, transparent)", color: "var(--primary)" };
}

export function DeploymentKnowledge({
    deploymentId,
    templateKnowledge,
    templateMemories,
}: {
    deploymentId: string;
    templateKnowledge: TemplateKnowledgeRow[];
    templateMemories: TemplateMemoryRow[];
}) {
    const [sources, setSources] = useState<SourceRow[]>([]);
    const [qa, setQa] = useState<QaRow[]>([]);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [mode, setMode] = useState<"manual" | "url" | "document">("manual");
    const [title, setTitle] = useState("");
    const [text, setText] = useState("");
    const [url, setUrl] = useState("");
    const [replaceId, setReplaceId] = useState<string | null>(null);
    const [replaceText, setReplaceText] = useState("");

    const installedMemories = templateMemories.filter((row) => row.category === "knowledge" || row.category === "skill");

    const load = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const res = await fetch(`/api/members/widgets/knowledge?deployment_id=${encodeURIComponent(deploymentId)}`);
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || "Could not load deployment knowledge");
            setSources(body.sources || []);
            setQa(body.qa || []);
        } catch (err: any) {
            setError(err?.message || "Could not load deployment knowledge");
        } finally {
            setLoading(false);
        }
    }, [deploymentId]);

    useEffect(() => { void load(); }, [load]);

    async function addSource() {
        setBusy(true);
        setError("");
        try {
            const payload: Record<string, string> = {
                deployment_id: deploymentId,
                source_type: mode,
                title: title.trim(),
            };
            if (mode === "url") payload.source_url = url.trim();
            else payload.content = text;
            const res = await fetch("/api/members/widgets/knowledge", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || "Could not add the source");
            setTitle("");
            setText("");
            setUrl("");
            await load();
        } catch (err: any) {
            setError(err?.message || "Could not add the source");
        } finally {
            setBusy(false);
        }
    }

    async function reingest(source: SourceRow) {
        setBusy(true);
        setError("");
        try {
            const res = await fetch("/api/members/widgets/knowledge", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    deployment_id: deploymentId,
                    source_id: source.id,
                    source_type: source.source_type,
                    title: source.title,
                    source_url: source.source_url || undefined,
                }),
            });
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || "Could not re-ingest the source");
            await load();
        } catch (err: any) {
            setError(err?.message || "Could not re-ingest the source");
        } finally {
            setBusy(false);
        }
    }

    async function replaceSource(source: SourceRow) {
        setBusy(true);
        setError("");
        try {
            const res = await fetch("/api/members/widgets/knowledge", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    deployment_id: deploymentId,
                    source_id: source.id,
                    source_type: source.source_type,
                    title: source.title,
                    content: replaceText,
                }),
            });
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || "Could not re-ingest the source");
            setReplaceId(null);
            setReplaceText("");
            await load();
        } catch (err: any) {
            setError(err?.message || "Could not re-ingest the source");
        } finally {
            setBusy(false);
        }
    }

    async function removeSource(sourceId: string) {
        setBusy(true);
        setError("");
        try {
            const res = await fetch(
                `/api/members/widgets/knowledge?deployment_id=${encodeURIComponent(deploymentId)}&source_id=${encodeURIComponent(sourceId)}`,
                { method: "DELETE" },
            );
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || "Could not remove the source");
            await load();
        } catch (err: any) {
            setError(err?.message || "Could not remove the source");
        } finally {
            setBusy(false);
        }
    }

    async function review(qaId: string, status: "approved" | "rejected") {
        setBusy(true);
        setError("");
        try {
            const res = await fetch("/api/members/widgets/knowledge", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ deployment_id: deploymentId, qa_id: qaId, status }),
            });
            const body = await res.json();
            if (!res.ok) throw new Error(body.error || "Could not update the answer");
            await load();
        } catch (err: any) {
            setError(err?.message || "Could not update the answer");
        } finally {
            setBusy(false);
        }
    }

    function onFile(file: File | undefined) {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            const value = typeof reader.result === "string" ? reader.result : "";
            if (!value.trim() || value.includes("\u0000")) {
                setError("This file has no text to ingest");
                setText("");
                return;
            }
            setError("");
            setText(value);
            if (!title.trim()) setTitle(file.name);
        };
        reader.onerror = () => setError("This file could not be read");
        reader.readAsText(file);
    }

    const pending = qa.filter((row) => row.status === "pending");
    const approved = qa.filter((row) => row.status === "approved");
    const inputStyle = {
        background: "var(--surface-100)",
        border: "1px solid var(--surface-200)",
        color: "var(--surface-900)",
    };

    return (
        <div className="space-y-8">
            <section className="space-y-3">
                <div>
                    <h2 className="text-lg font-bold text-[var(--surface-900)]">Installed template</h2>
                    <p className="text-xs text-[var(--surface-500)]">
                        Read only. This URL was installed from the template. Factory knowledge, skills, and manual entries are loaded on the next message. This screen does not write them.
                    </p>
                </div>
                {installedMemories.length === 0 && templateKnowledge.length === 0 ? (
                    <p className="text-sm text-[var(--surface-500)]">This template has no factory knowledge or manual entries.</p>
                ) : (
                    <div className="space-y-2">
                        {installedMemories.map((memory) => (
                            <div key={memory.id} className="p-3 rounded-xl border" style={{ background: "var(--surface-100)", borderColor: "var(--surface-200)" }}>
                                <span className="text-[10px] font-bold uppercase text-[var(--surface-500)]">{memory.category}</span>
                                <p className="text-sm text-[var(--surface-700)] mt-1 whitespace-pre-wrap">{memory.content}</p>
                            </div>
                        ))}
                        {templateKnowledge.map((kb) => (
                            <div key={kb.id} className="p-3 rounded-xl border" style={{ background: "var(--surface-100)", borderColor: "var(--surface-200)" }}>
                                <div className="flex items-center gap-2">
                                    {kb.kb_type === "url" ? <Globe className="w-4 h-4" /> : kb.kb_type === "manual" ? <BookOpen className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
                                    <span className="text-sm font-bold text-[var(--surface-900)]">{kb.name}</span>
                                    <span className="text-[10px] uppercase text-[var(--surface-500)]">{kb.kb_type}</span>
                                </div>
                                {kb.kb_type === "manual" && kb.content ? (
                                    <p className="text-sm text-[var(--surface-700)] mt-2 whitespace-pre-wrap">{kb.content}</p>
                                ) : (
                                    <p className="text-xs text-[var(--surface-500)] mt-1">{kb.description || "Stored on the template."}</p>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </section>

            <section className="space-y-3">
                <div>
                    <h2 className="text-lg font-bold text-[var(--surface-900)]">This deployment</h2>
                    <p className="text-xs text-[var(--surface-500)]">
                        Sources added here belong to this URL only. Another deployment of the same template does not see them.
                    </p>
                </div>

                <div className="p-4 rounded-xl border space-y-3" style={{ borderColor: "var(--surface-200)", background: "var(--surface-50)" }}>
                    <div className="flex gap-2">
                        {(["manual", "url", "document"] as const).map((key) => (
                            <button
                                key={key}
                                type="button"
                                onClick={() => setMode(key)}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold"
                                style={{
                                    background: mode === key ? "color-mix(in srgb, var(--primary) 12%, var(--surface-100))" : "var(--surface-100)",
                                    color: mode === key ? "var(--primary)" : "var(--surface-600)",
                                    border: `1px solid ${mode === key ? "var(--primary)" : "var(--surface-200)"}`,
                                }}
                            >
                                {key === "manual" ? "Text" : key === "url" ? "URL" : "File"}
                            </button>
                        ))}
                    </div>
                    <input
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        placeholder="Title"
                        className="w-full px-3 py-2 rounded-lg text-sm outline-none"
                        style={inputStyle}
                    />
                    {mode === "url" ? (
                        <input
                            value={url}
                            onChange={(event) => setUrl(event.target.value)}
                            placeholder="https://"
                            className="w-full px-3 py-2 rounded-lg text-sm outline-none"
                            style={inputStyle}
                        />
                    ) : mode === "document" ? (
                        <input
                            type="file"
                            accept=".txt,.md,.csv,.json,.html,.htm,text/plain"
                            onChange={(event) => onFile(event.target.files?.[0])}
                            className="text-xs text-[var(--surface-600)]"
                        />
                    ) : (
                        <textarea
                            value={text}
                            onChange={(event) => setText(event.target.value)}
                            rows={5}
                            placeholder="Source text"
                            className="w-full px-3 py-2 rounded-lg text-sm outline-none"
                            style={inputStyle}
                        />
                    )}
                    <button
                        type="button"
                        disabled={busy || !title.trim() || (mode === "url" ? !url.trim() : !text.trim())}
                        onClick={() => void addSource()}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white disabled:opacity-50"
                        style={{ background: "var(--gradient-primary)" }}
                    >
                        Add source
                    </button>
                </div>

                {loading ? <p className="text-xs text-[var(--surface-500)]">Loading sources</p> : null}
                {error ? <p className="text-xs text-red-500">{error}</p> : null}

                {sources.length === 0 && !loading ? (
                    <div className="p-6 rounded-xl border border-dashed text-center" style={{ borderColor: "var(--surface-300)" }}>
                        <Database className="w-6 h-6 mx-auto mb-2 opacity-40" />
                        <p className="text-sm text-[var(--surface-600)]">No sources on this deployment yet.</p>
                    </div>
                ) : (
                    <div className="space-y-2">
                        {sources.map((source) => {
                            const label = displayStatus(source.indexing_status);
                            const tone = statusStyle(label);
                            return (
                                <div key={source.id} className="p-3 rounded-xl border" style={{ borderColor: "var(--surface-200)" }}>
                                    <div className="flex items-center gap-2">
                                        <span className="text-sm font-bold text-[var(--surface-900)]">{source.title}</span>
                                        <span className="text-[10px] uppercase text-[var(--surface-500)]">{source.source_type}</span>
                                        <span className="ml-auto px-1.5 py-0.5 rounded text-[10px] font-bold uppercase" style={tone}>{label}</span>
                                    </div>
                                    {source.indexing_error ? <p className="text-xs text-[var(--surface-600)] mt-1">{source.indexing_error}</p> : null}
                                    <div className="flex items-center gap-3 mt-2 text-[11px] text-[var(--surface-500)]">
                                        <span>{source.total_chunks ?? 0} chunks</span>
                                        {source.source_type === "url" ? (
                                            <button type="button" disabled={busy} onClick={() => void reingest(source)} className="inline-flex items-center gap-1 font-semibold text-[var(--primary)]">
                                                <RefreshCw className="w-3 h-3" /> Re-ingest
                                            </button>
                                        ) : (
                                            <button type="button" disabled={busy} onClick={() => { setReplaceId(source.id); setReplaceText(""); }} className="inline-flex items-center gap-1 font-semibold text-[var(--primary)]">
                                                <RefreshCw className="w-3 h-3" /> Replace text
                                            </button>
                                        )}
                                        <button type="button" disabled={busy} onClick={() => void removeSource(source.id)} className="inline-flex items-center gap-1 font-semibold text-red-500">
                                            <Trash2 className="w-3 h-3" /> Remove
                                        </button>
                                    </div>
                                    {replaceId === source.id ? (
                                        <div className="mt-2 space-y-2">
                                            <textarea value={replaceText} onChange={(event) => setReplaceText(event.target.value)} rows={4} className="w-full px-3 py-2 rounded-lg text-sm outline-none" style={{ background: "var(--surface-100)", border: "1px solid var(--surface-200)" }} />
                                            <button type="button" disabled={busy || !replaceText.trim()} onClick={() => void replaceSource(source)} className="px-2.5 py-1 rounded-lg text-xs font-semibold text-white disabled:opacity-50" style={{ background: "var(--gradient-primary)" }}>
                                                Re-ingest
                                            </button>
                                        </div>
                                    ) : null}
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>

            <section className="space-y-3">
                <div>
                    <h2 className="text-lg font-bold text-[var(--surface-900)]">Answers</h2>
                    <p className="text-xs text-[var(--surface-500)]">
                        Pending pairs stay out of the live prompt until you approve them. Retrieval still uses a ready source before approval.
                    </p>
                </div>
                {pending.length === 0 ? <p className="text-sm text-[var(--surface-500)]">No pending answers.</p> : pending.map((pair) => (
                    <div key={pair.id} className="p-3 rounded-xl border space-y-2" style={{ borderColor: "var(--surface-200)" }}>
                        <p className="text-sm font-semibold text-[var(--surface-900)]">{pair.question}</p>
                        <p className="text-sm text-[var(--surface-700)] whitespace-pre-wrap">{pair.answer}</p>
                        <div className="flex gap-2">
                            <button type="button" disabled={busy} onClick={() => void review(pair.id, "approved")} className="px-2.5 py-1 rounded-lg text-xs font-semibold text-white" style={{ background: "#16a34a" }}>Approve</button>
                            <button type="button" disabled={busy} onClick={() => void review(pair.id, "rejected")} className="px-2.5 py-1 rounded-lg text-xs font-semibold" style={{ background: "var(--surface-200)", color: "var(--surface-700)" }}>Reject</button>
                        </div>
                    </div>
                ))}
                {approved.length > 0 ? (
                    <div className="space-y-2">
                        <h3 className="text-xs font-bold uppercase text-[var(--surface-500)]">Approved for this deployment</h3>
                        {approved.map((pair) => (
                            <div key={pair.id} className="p-3 rounded-xl border" style={{ borderColor: "var(--surface-200)" }}>
                                <p className="text-sm font-semibold text-[var(--surface-900)]">{pair.question}</p>
                                <p className="text-sm text-[var(--surface-700)] mt-1 whitespace-pre-wrap">{pair.answer}</p>
                            </div>
                        ))}
                    </div>
                ) : null}
            </section>
        </div>
    );
}
