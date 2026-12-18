import { Prisma } from "@prisma/client";
import { prisma, db } from "@/lib/db";
import { RECHECK_FAIL_MINUTES, RECHECK_OFF_DAYS, RECHECK_OK_DAYS } from "@/lib/hotlink-health";
import type { LinkChapterRow, LinkEventRow, LinkHealthData, LinkSourceRow } from "@/lib/admin/types";

/** The Link health screen: how the hotlinked page images are doing, what the 5-minute check found, and what it changed. */

/** Batches run every 5 minutes and look at up to 120 chapters. */
const PER_BATCH = 120;
const BATCHES_PER_DAY = 288;

type Raw = { id: string; number: number; publicId: number; title: string; language: string; where: string; fails: number; checkedAt: Date | null };

/** "hitomi", "mangadex", or the host of the source that serves the pages. */
const WHERE = Prisma.sql`(CASE WHEN c."srcBase" = 'px:hitomi' THEN 'hitomi' WHEN c."srcBase" LIKE 'md:%' THEN 'mangadex' ELSE split_part(c."srcBase", '/', 3) END)`;

function chapterRows(list: Raw[]): LinkChapterRow[] {
  return list.map((r) => ({ id: r.id, number: r.number, publicId: r.publicId, title: r.title, language: r.language, where: r.where, fails: r.fails, checkedAt: r.checkedAt }));
}

/** The data itself, with no sign-in check (the screen's loader above does that). */
export async function readLinkHealth(): Promise<LinkHealthData> {
  const [settings, bySource, counts, suspect, off, events] = await db(() =>
    Promise.all([
      prisma.setting.findMany({ where: { key: { in: ["hotlink.mode", "hotlink.works", "hotlink.health", "hotlink.keepCopy"] } } }),
      prisma.$queryRaw<{ where: string; healthy: number; suspect: number; off: number; unchecked: number }[]>(Prisma.sql`
        SELECT ${WHERE} AS "where",
          (count(*) FILTER (WHERE NOT c."srcOff" AND c."srcFails" = 0 AND c."srcCheckedAt" IS NOT NULL))::int AS healthy,
          (count(*) FILTER (WHERE NOT c."srcOff" AND c."srcFails" > 0))::int AS suspect,
          (count(*) FILTER (WHERE c."srcOff"))::int AS off,
          (count(*) FILTER (WHERE NOT c."srcOff" AND c."srcFails" = 0 AND c."srcCheckedAt" IS NULL))::int AS unchecked
        FROM "Chapter" c WHERE c."srcBase" IS NOT NULL AND c.status = 'READY'
        GROUP BY 1 ORDER BY count(*) DESC`),
      prisma.$queryRaw<{ linked: number; ownOnly: number; recent: number; due: number; day: number; srcOnly: number; srcOnlyOff: number }[]>(Prisma.sql`
        SELECT
          (count(*) FILTER (WHERE c."srcBase" IS NOT NULL))::int AS linked,
          (count(*) FILTER (WHERE c."srcBase" IS NULL))::int AS "ownOnly",
          (count(*) FILTER (WHERE c."srcBase" IS NOT NULL AND NOT c."srcOff" AND c."srcCheckedAt" > now() - make_interval(days => ${RECHECK_OK_DAYS}::int)))::int AS recent,
          (count(*) FILTER (WHERE c."srcBase" IS NOT NULL AND w.publish = 'PUBLISHED' AND (
               (NOT c."srcOff" AND c."srcFails" = 0 AND (c."srcCheckedAt" IS NULL OR c."srcCheckedAt" < now() - make_interval(days => ${RECHECK_OK_DAYS}::int)))
            OR (NOT c."srcOff" AND c."srcFails" > 0 AND c."srcCheckedAt" < now() - make_interval(mins => ${RECHECK_FAIL_MINUTES}::int))
            OR (c."srcOff" AND c."srcCheckedAt" < now() - make_interval(days => ${RECHECK_OFF_DAYS}::int)))))::int AS due,
          (count(*) FILTER (WHERE c."srcBase" IS NOT NULL AND c."srcCheckedAt" > now() - interval '24 hours'))::int AS day,
          (count(*) FILTER (WHERE c."srcOnly"))::int AS "srcOnly",
          (count(*) FILTER (WHERE c."srcOnly" AND c."srcOff"))::int AS "srcOnlyOff"
        FROM "Chapter" c JOIN "Work" w ON w.id = c."workId" WHERE c.status = 'READY'`),
      prisma.$queryRaw<Raw[]>(Prisma.sql`
        SELECT c.id, c.number, w."publicId", w.title, w.language, ${WHERE} AS "where", c."srcFails" AS fails, c."srcCheckedAt" AS "checkedAt"
        FROM "Chapter" c JOIN "Work" w ON w.id = c."workId"
        WHERE c."srcBase" IS NOT NULL AND NOT c."srcOff" AND c."srcFails" > 0
        ORDER BY c."srcCheckedAt" DESC NULLS LAST LIMIT 30`),
      prisma.$queryRaw<(Raw & { total: number })[]>(Prisma.sql`
        SELECT c.id, c.number, w."publicId", w.title, w.language, ${WHERE} AS "where", c."srcFails" AS fails, c."srcCheckedAt" AS "checkedAt",
               (count(*) OVER ())::int AS total
        FROM "Chapter" c JOIN "Work" w ON w.id = c."workId"
        WHERE c."srcBase" IS NOT NULL AND c."srcOff"
        ORDER BY c."srcCheckedAt" DESC NULLS LAST LIMIT 50`),
      prisma.auditLog.findMany({ where: { action: { startsWith: "hotlink." } }, orderBy: { createdAt: "desc" }, take: 40 }),
    ]),
  );

  const by = new Map(settings.map((s) => [s.key, s.value]));
  const m = by.get("hotlink.mode");
  const works = by.get("hotlink.works");
  const h = by.get("hotlink.health");
  const last = h && typeof h === "object" && !Array.isArray(h) && typeof (h as { at?: unknown }).at === "string" ? (h as NonNullable<LinkHealthData["last"]>) : null;
  const c = counts[0] ?? { linked: 0, ownOnly: 0, recent: 0, due: 0, day: 0, srcOnly: 0, srcOnlyOff: 0 };
  const sources: LinkSourceRow[] = bySource.map((r) => ({ where: r.where, healthy: r.healthy, suspect: r.suspect, off: r.off, unchecked: r.unchecked }));
  const eventRows: LinkEventRow[] = events.map((e) => ({ id: e.id, at: e.createdAt, action: e.action, chapterId: e.targetId, diff: e.diff }));

  return {
    now: Date.now(),
    mode: m === "on" || m === "test" ? m : "off",
    testWorks: Array.isArray(works) ? works.length : 0,
    last,
    linked: c.linked,
    ownOnly: c.ownOnly,
    sourceOnly: c.srcOnly,
    sourceOnlyOff: c.srcOnlyOff,
    keepCopy: by.get("hotlink.keepCopy") === true,
    checkedRecently: c.recent,
    dueNow: c.due,
    checkedLast24h: c.day,
    passDays: Math.round((c.linked / (PER_BATCH * BATCHES_PER_DAY)) * 10) / 10,
    sources,
    suspect: chapterRows(suspect),
    off: chapterRows(off),
    offCount: off[0]?.total ?? 0,
    events: eventRows,
  };
}
