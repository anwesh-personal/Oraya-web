// Candidate answers drawn from a source the deployment already ingested.
// No model call. A heading is the question and the following text is the
// answer. A paragraph that already starts with a question is kept as written.

export interface DraftedQa {
    question: string;
    answer: string;
}

function norm(value: string): string {
    return value.replace(/\s+/g, " ").trim().toLowerCase();
}

export function draftQaCandidates(content: string): DraftedQa[] {
    const text = content.replace(/\r\n/g, "\n").trim();
    if (!text) return [];

    const pairs: DraftedQa[] = [];
    const seen = new Set<string>();
    const add = (question: string, answer: string) => {
        const q = question.trim();
        const a = answer.trim();
        if (!q || !a) return;
        const key = norm(q);
        if (seen.has(key)) return;
        seen.add(key);
        pairs.push({ question: q, answer: a });
    };

    const lines = text.split("\n");
    let index = 0;
    while (index < lines.length) {
        const heading = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[index]);
        if (!heading) {
            index += 1;
            continue;
        }
        const question = heading[2];
        const body: string[] = [];
        index += 1;
        while (index < lines.length && !/^(#{1,6})\s+/.test(lines[index])) {
            body.push(lines[index]);
            index += 1;
        }
        add(question, body.join("\n"));
    }

    for (const block of text.split(/\n{2,}/)) {
        const blockLines = block.split("\n").map((line) => line.trim()).filter(Boolean);
        if (blockLines.length < 2) continue;
        if (!blockLines[0].endsWith("?")) continue;
        if (/^#{1,6}\s+/.test(blockLines[0])) continue;
        add(blockLines[0], blockLines.slice(1).join("\n"));
    }

    return pairs;
}
