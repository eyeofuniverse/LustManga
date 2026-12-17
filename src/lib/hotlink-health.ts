/**
 * The periodic link check. Every few minutes a small batch of chapters whose pages are loaded from a source site is
 * tested (the chapters not looked at for longest first). A link counts as broken only when the source says so (the page is
 * gone, or an HTML page stands where the image should be) and the same answer comes twice, half an hour apart; a source
 * that is merely slow, busy or refusing us is "unknown" and is simply tried again later.
 *
 * A broken link is repaired by looking for another source of the SAME work: the work's other sources first, then another
 * work in our library with the same title, language and page count. A candidate is accepted only when its first page
 * looks like ours (perceptual hash) and it has the same number of pages. With no candidate the chapter's address is
 * switched off, so the reader uses our own stored copy only. A switched-off chapter is looked at again after a week.
 */
import { Prisma } from "@prisma/client";
import { prisma, db } from "@/lib/db";
import { gate, UA } from "@/lib/http";
import { hamming } from "@/lib/dedupe";
import { dhash } from "@/lib/images";
import * as im from "@/lib/sources/imengine";
import * as hm from "@/lib/sources/hitomi";
import { DIRECT_SITES, HITOMI_PROXY, encodePages, mangadexIdOf, pageUrls } from "@/lib/hotlink";

export type Verdict = "ok" | "broken" | "unknown";

/** How often a healthy chapter is looked at again, how soon after a first failure, and how often a switched-off one. */
export const RECHECK_OK_DAYS = 6;
export const RECHECK_FAIL_MINUTES = 30;
export const RECHECK_OFF_DAYS = 7;
/** Two checks in a row must say "broken" before anything is changed. */
export const FAILS_TO_REPAIR = 2;
/** How different (of 64 bits) a candidate's first page may be from ours and still count as the same picture. */
export const SAME_PAGE_BITS = 10;

/** What to do with a chapter after a check. Pure, so it can be tested. */
export function nextState(prev: { fails: number; off: boolean }, v: Verdict): { fails: number; off: boolean; repair: boolean } {
  if (v === "ok") return { fails: 0, off: false, repair: false };
  if (v === "unknown") return { ...prev, repair: false };
  const fails = prev.fails + 1;
  return { fails, off: prev.off, repair: fails >= FAILS_TO_REPAIR || prev.off };
}

/** Combine the verdicts of several pages of one chapter: any page gone = broken; all fine = ok; otherwise unknown. */
export function combine(vs: Verdict[]): Verdict {
  if (vs.includes("broken")) return "broken";
  return vs.length > 0 && vs.every((v) => v === "ok") ? "ok" : "unknown";
}

/** Pages worth testing: the first, the middle and the last. */
export const samplePages = (n: number): number[] => [...new Set([1, Math.ceil(n / 2), n])].filter((i) => i >= 1 && i <= n);

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const perHost = gate(3);
const mdApi = gate(2);

async function probeImage(url: string): Promise<Verdict> {
  try {
    return await perHost(async () => {
      const t = AbortSignal.timeout(10_000);
      let r = await fetch(url, { method: "HEAD", headers: { "user-agent": BROWSER_UA }, signal: t });
      if (r.status === 405 || r.status === 501) r = await fetch(url, { headers: { "user-agent": BROWSER_UA, range: "bytes=0-0" }, signal: t });
      if (r.status === 404 || r.status === 410) return "broken";
      if (!r.ok) return "unknown"; // 403, 429, 5xx: busy or refusing us, not proof that the page is gone
      return (r.headers.get("content-type") ?? "").startsWith("image/") ? "ok" : "broken";
    });
  } catch {
    return "unknown";
  }
}

async function bytesOf(url: string): Promise<Buffer> {
  const r = await fetch(url, { headers: { "user-agent": BROWSER_UA }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length < 1000 || b.length > 20 * 1024 * 1024) throw new Error("not a page");
  return b;
}

export interface DueChapter {
  id: string;
  workId: string;
  publicId: number;
  titleNorm: string | null;
  language: string;
  pageCount: number;
  srcBase: string;
  srcExts: string | null;
  srcFails: number;
  srcOff: boolean;
  phash: string | null;
  sourceChapterId: string | null;
}

/** Test the chapter's current address. */
export async function checkChapter(c: DueChapter): Promise<Verdict> {
  try {
    if (c.srcBase === HITOMI_PROXY) {
      const src = await db(() => prisma.workSource.findFirst({ where: { workId: c.workId, site: "hitomi" }, select: { externalId: true } }));
      if (!src) return "broken";
      const g = await hm.getGallery(Number(src.externalId));
      if (!g) return "broken";
      return g.files.length === c.pageCount ? "ok" : "broken";
    }
    const md = mangadexIdOf(c.srcBase);
    if (md) {
      return await mdApi(async () => {
        const r = await fetch(`https://api.mangadex.org/chapter/${md}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(10_000) });
        if (r.status === 404) return "broken" as Verdict;
        if (!r.ok) return "unknown" as Verdict;
        const j = (await r.json()) as { data?: { attributes?: { pages?: number; externalUrl?: string | null } } };
        const a = j.data?.attributes;
        if (!a) return "unknown" as Verdict;
        return a.externalUrl || a.pages !== c.pageCount ? ("broken" as Verdict) : ("ok" as Verdict);
      });
    }
    const urls = pageUrls({ srcBase: c.srcBase, srcExts: c.srcExts }, c.pageCount, c.publicId);
    if (!urls) return "broken"; // the stored address no longer describes this chapter (its page count changed)
    return combine(await Promise.all(samplePages(c.pageCount).map((n) => probeImage(urls[n - 1]))));
  } catch {
    return "unknown";
  }
}

interface Candidate {
  base: string;
  exts: string | null;
  how: string;
  firstPage: () => Promise<Buffer>;
}

/** Another place the same chapter might be loaded from. */
async function candidatesFor(c: DueChapter): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const sources = await db(() => prisma.workSource.findMany({ where: { workId: c.workId, status: "ACTIVE" }, select: { site: true, externalId: true } }));
  for (const s of sources) {
    try {
      if (s.site === hm.SITE) {
        if (c.srcBase === HITOMI_PROXY) continue;
        const g = await hm.getGallery(Number(s.externalId));
        if (g && g.files.length === c.pageCount) out.push({ base: HITOMI_PROXY, exts: null, how: `work's own hitomi source ${s.externalId}`, firstPage: async () => (await hm.fetchPageBytes(g.files[0])).body });
      } else if (DIRECT_SITES.has(s.site)) {
        const g = await im.getGallery(im.SITES[s.site], s.externalId);
        const enc = g && g.pages === c.pageCount ? encodePages(g.images) : null;
        if (enc && !(enc.base === c.srcBase && enc.exts === c.srcExts)) {
          out.push({ base: enc.base, exts: enc.exts, how: `work's own ${s.site} source ${s.externalId}`, firstPage: () => bytesOf(g!.images[0]) });
        }
      }
    } catch {
      /* this source is not reachable from here; try the next */
    }
  }
  if (out.length === 0 && c.titleNorm && c.titleNorm.length >= 6 && c.phash) {
    // the same title, language and page count elsewhere in our library, whose own link is healthy
    const rows = await db(() =>
      prisma.$queryRaw<{ srcBase: string; srcExts: string | null; publicId: number }[]>(Prisma.sql`
        SELECT c2."srcBase", c2."srcExts", w2."publicId"
        FROM "Work" w2 JOIN "Chapter" c2 ON c2."workId" = w2.id
        WHERE w2.id <> ${c.workId} AND w2."titleNorm" = ${c.titleNorm} AND w2.language = ${c.language} AND w2.publish = 'PUBLISHED'
          AND c2.status = 'READY' AND c2."pageCount" = ${c.pageCount} AND c2."srcOff" = false AND c2."srcFails" = 0
          AND c2."srcBase" LIKE 'https://%' AND c2."srcExts" IS NOT NULL
          AND (c2."srcBase" <> ${c.srcBase} OR c2."srcExts" IS DISTINCT FROM ${c.srcExts})
        LIMIT 3`),
    );
    for (const r of rows) {
      const urls = pageUrls({ srcBase: r.srcBase, srcExts: r.srcExts }, c.pageCount, r.publicId);
      if (urls) out.push({ base: r.srcBase, exts: r.srcExts, how: `same title in work #${r.publicId}`, firstPage: () => bytesOf(urls[0]) });
    }
  }
  return out;
}

/** Is this candidate really the same pictures? Its first page has to load and look like ours (when we have a hash to compare). */
async function verified(cand: Candidate, c: DueChapter): Promise<boolean> {
  try {
    const bytes = await cand.firstPage();
    if (!c.phash) return cand.how.startsWith("work's own"); // without a hash only a source we already attached to this very work is trusted
    return hamming(await dhash(bytes), c.phash) <= SAME_PAGE_BITS;
  } catch {
    return false;
  }
}

async function audit(action: string, c: DueChapter, diff: Record<string, unknown>) {
  await prisma.auditLog.create({ data: { actorEmail: "system:hotlink-check", action, targetType: "chapter", targetId: c.id, diff: diff as Prisma.InputJsonValue } }).catch(() => {});
}

/** Look for another source and switch to it; otherwise switch the address off. Returns what happened. */
export async function repair(c: DueChapter): Promise<"repaired" | "off"> {
  for (const cand of await candidatesFor(c).catch(() => [] as Candidate[])) {
    if (!(await verified(cand, c))) continue;
    await db(() =>
      prisma.chapter.update({ where: { id: c.id }, data: { srcBase: cand.base, srcExts: cand.exts, srcFails: 0, srcOff: false, srcCheckedAt: new Date() } }),
    );
    await audit("hotlink.repaired", c, { from: c.srcBase, to: cand.base, how: cand.how });
    return "repaired";
  }
  await db(() => prisma.chapter.update({ where: { id: c.id }, data: { srcOff: true, srcCheckedAt: new Date() } }));
  await audit("hotlink.off", c, { was: c.srcBase, reason: "broken, no other source found" });
  return "off";
}

export interface BatchStats {
  checked: number;
  ok: number;
  unknown: number;
  broken: number;
  repaired: number;
  off: number;
  recovered: number;
  ms: number;
}

/** The chapters due for a look, most overdue first (a chapter that failed once comes back after half an hour). */
export async function dueChapters(limit: number): Promise<DueChapter[]> {
  return db(() =>
    prisma.$queryRaw<DueChapter[]>(Prisma.sql`
      SELECT c.id, c."workId", w."publicId", w."titleNorm", w.language, c."pageCount", c."srcBase", c."srcExts", c."srcFails", c."srcOff", c.phash, c."sourceChapterId"
      FROM "Chapter" c JOIN "Work" w ON w.id = c."workId"
      WHERE c."srcBase" IS NOT NULL AND c.status = 'READY' AND w.publish = 'PUBLISHED' AND (
           (NOT c."srcOff" AND c."srcFails" = 0 AND (c."srcCheckedAt" IS NULL OR c."srcCheckedAt" < now() - make_interval(days => ${RECHECK_OK_DAYS}::int)))
        OR (NOT c."srcOff" AND c."srcFails" > 0 AND c."srcCheckedAt" < now() - make_interval(mins => ${RECHECK_FAIL_MINUTES}::int))
        OR (c."srcOff" AND c."srcCheckedAt" < now() - make_interval(days => ${RECHECK_OFF_DAYS}::int)))
      ORDER BY (c."srcFails" > 0) DESC, c."srcCheckedAt" NULLS FIRST
      LIMIT ${limit}`),
  );
}

let running = false;

/** One batch: up to `limit` chapters or `maxMs`, six at a time. Only one batch runs at once. */
export async function runBatch(limit: number, maxMs: number): Promise<BatchStats | null> {
  if (running) return null;
  running = true;
  const t0 = Date.now();
  const s: BatchStats = { checked: 0, ok: 0, unknown: 0, broken: 0, repaired: 0, off: 0, recovered: 0, ms: 0 };
  try {
    const queue = await dueChapters(limit);
    const worker = async () => {
      for (let c = queue.shift(); c; c = queue.shift()) {
        if (Date.now() - t0 > maxMs) return;
        const v = await checkChapter(c);
        s.checked++;
        s[v]++;
        const next = nextState({ fails: c.srcFails, off: c.srcOff }, v);
        if (next.repair) {
          const r = await repair(c);
          s[r]++;
          continue;
        }
        if (v === "ok" && c.srcOff) s.recovered++;
        if (v === "ok" && c.srcOff) await audit("hotlink.recovered", c, { base: c.srcBase });
        await db(() => prisma.chapter.update({ where: { id: c.id }, data: { srcFails: next.fails, srcOff: next.off, srcCheckedAt: new Date() } }));
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    s.ms = Date.now() - t0;
    const summary = { ...s, at: new Date().toISOString() } as unknown as Prisma.InputJsonValue;
    await db(() => prisma.setting.upsert({ where: { key: "hotlink.health" }, create: { key: "hotlink.health", value: summary }, update: { value: summary } })).catch(() => {});
    return s;
  } finally {
    running = false;
  }
}
