// 09:30 Asia/Kolkata trigger. Vercel calls this path. This handler then POSTs
// to the sync route with KNOWLEDGE_SYNC_SECRET. A GitHub webhook is not attached.

import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { KNOWLEDGE_SYNC_JOB } from "@/lib/knowledge/sync-schedule";
import { POST as syncPost } from "../route";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function bearer(request: NextRequest): string {
    const header = request.headers.get("authorization") || "";
    return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

function same(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: NextRequest) {
    const syncSecret = process.env.KNOWLEDGE_SYNC_SECRET || "";
    if (!syncSecret) {
        return NextResponse.json({ error: "KNOWLEDGE_SYNC_SECRET is not set." }, { status: 503 });
    }
    const cronSecret = process.env.CRON_SECRET || "";
    const token = bearer(request);
    if (!same(token, syncSecret) && !same(token, cronSecret)) {
        return NextResponse.json({ error: "The scheduler secret does not match." }, { status: 401 });
    }

    const posted = await syncPost(new NextRequest(new URL(KNOWLEDGE_SYNC_JOB.path, request.url), {
        method: "POST",
        headers: {
            authorization: `Bearer ${syncSecret}`,
            "content-type": "application/json",
        },
        body: JSON.stringify({ schedule: KNOWLEDGE_SYNC_JOB.id }),
    }));
    const result = await posted.json().catch(() => null);
    return NextResponse.json(
        { job: KNOWLEDGE_SYNC_JOB.id, posted: true, status: posted.status, result },
        { status: posted.status },
    );
}
