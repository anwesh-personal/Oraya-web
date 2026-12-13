// Daily knowledge sync. Vercel cron is UTC. 09:30 Asia/Kolkata is 04:00 UTC.
// India has no daylight saving, so this clock stays on 09:30 all year.
// A GitHub webhook is not attached. The desktop Gmail digest is a separate scheduler.

export const KNOWLEDGE_SYNC_JOB = {
    id: "knowledge-sync",
    name: "Knowledge sync",
    cadence: "daily",
    timezone: "Asia/Kolkata",
    localTime: "09:30",
    cron: "0 4 * * *",
    method: "POST" as const,
    path: "/api/internal/knowledge/sync",
    schedulePath: "/api/internal/knowledge/sync/daily",
    authorization: "Bearer KNOWLEDGE_SYNC_SECRET",
};
