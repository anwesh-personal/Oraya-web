import { createHash } from "crypto";

export function contentChecksum(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

export function htmlToText(raw: string): string {
    return raw
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, "\"")
        .replace(/&#39;/gi, "'")
        .replace(/[ \t]{2,}/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export async function textFromUrl(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw new Error("URL is not valid");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("URL must be http or https");
    }

    const timeout = typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
        ? AbortSignal.timeout(20000)
        : undefined;
    const response = await fetchImpl(parsed.toString(), { redirect: "follow", signal: timeout });
    if (!response.ok) {
        throw new Error(`URL returned ${response.status}`);
    }
    const raw = await response.text();
    const text = /<html[\s>]/i.test(raw) || /<body[\s>]/i.test(raw) || /<p[\s>]/i.test(raw)
        ? htmlToText(raw)
        : raw.trim();
    if (!text) throw new Error("URL returned no text");
    return text;
}
