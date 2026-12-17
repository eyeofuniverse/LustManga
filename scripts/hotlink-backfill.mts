/**
 * Find out where the source sites serve the page images of works we already hold, and remember it on the chapter
 * (srcBase / srcExts, see src/lib/hotlink.ts). Reads each gallery page once; nothing is downloaded or changed besides
 * those two columns. Most-read works first, so the part of the library that matters is covered early. Safe to stop and
 * run again: chapters that already have an address are skipped.
 *
 *   npx tsx --env-file=.env scripts/hotlink-backfill.mts [--site hentaifox] [--limit 500] [--minutes 60] [--dry-run]
 *
 * Run it from a connection the source sites accept (a home connection works; some of them refuse a data-centre address).
 */
import { prisma, db } from "@/lib/db";
import * as im from "@/lib/sources/imengine";
import { SourceBlockedError } from "@/lib/http";
import { DIRECT_SITES, encodePages } from "@/lib/hotlink";

const arg = (name: string, d?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const only = arg("site");
const limit = Number(arg("limit", "500"));
const deadline = Date.now() + Number(arg("minutes", "60")) * 60_000;
const dry = process.argv.includes("--dry-run");

const sites = [...DIRECT_SITES].filter((s) => !only || s === only);
let done = 0, noMatch = 0, gone = 0, changed = 0, blocked = 0;

for (const site of sites) {
  const cfg = im.SITES[site];
  if (!cfg) continue;
  const rows = await db(() =>
    prisma.$queryRaw<{ chapterId: string; externalId: string; pages: number }[]>`
      SELECT c.id AS "chapterId", ws."externalId", c."pageCount" AS pages
      FROM "WorkSource" ws
      JOIN "Work" w ON w.id = ws."workId"
      JOIN "Chapter" c ON c."workId" = w.id AND c.status = 'READY' AND c."srcBase" IS NULL
      WHERE ws.site = ${site} AND w.publish = 'PUBLISHED'
      ORDER BY (w."srcFavorites" + w."srcViews" / 100 + w."seedPopularity") DESC, w."publicId" DESC
      LIMIT ${limit}`,
  );
  console.log(`${site}: ${rows.length} chapters without an address`);
  for (const r of rows) {
    if (Date.now() > deadline) break;
    try {
      const g = await im.getGallery(cfg, r.externalId);
      if (!g) { gone++; continue; }
      const enc = g.pages === r.pages ? encodePages(g.images) : null;
      if (!enc) { g.pages === r.pages ? noMatch++ : changed++; continue; }
      if (!dry) await db(() => prisma.chapter.update({ where: { id: r.chapterId }, data: { srcBase: enc.base, srcExts: enc.exts } }));
      if (++done % 50 === 0) console.log(`  ${done} done`);
    } catch (e) {
      if (e instanceof SourceBlockedError) {
        console.log(`  ${site} is showing a bot challenge: stopping this site (${(e as Error).message})`);
        blocked++;
        break;
      }
      console.log(`  ${site} ${r.externalId}: ${(e as Error).message}`);
    }
  }
}
console.log(`finished: ${done} saved, ${gone} gone from the source, ${changed} changed page count, ${noMatch} unusual address shape, ${blocked} site(s) blocked${dry ? " (dry run: nothing written)" : ""}`);
await prisma.$disconnect();
