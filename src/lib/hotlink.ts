/**
 * Page images that are loaded straight from the source site (hotlinked) instead of from our own storage.
 *
 * Only a work's image ADDRESS is kept, in two small columns on the chapter: `srcBase` (the folder, ending in "/") and
 * `srcExts` (one letter per page: its file type). Page n lives at `${srcBase}${n}.${ext}`. The reader shows that
 * address first and falls back to our stored copy when it fails, so a work that still has a stored copy never breaks.
 *
 * Only sources whose image servers answer anyone (tested: no referrer needed) are kept this way. Hitomi refuses a
 * request without its own referrer, and hentai2read sits behind a bot challenge, so they are not listed here.
 */
import { prisma, db } from "@/lib/db";
import { memo } from "@/lib/memo";

/** Sites whose page images load for any visitor, whatever referrer the browser sends (or none). */
export const DIRECT_SITES = new Set(["hentaifox", "hentaiera", "asmhentai", "nhentaixxx"]);

const LETTER: Record<string, string> = { jpg: "j", png: "p", gif: "g", webp: "w", bmp: "b" };
const EXT: Record<string, string> = { j: "jpg", p: "png", g: "gif", w: "webp", b: "bmp" };

export interface PageSource {
  base: string;
  exts: string;
}

/** Is this a folder address we are willing to put in a page? https only, a plain host, no quotes or spaces. */
export function safeBase(base: unknown): base is string {
  if (typeof base !== "string" || base.length > 300 || !base.endsWith("/") || /[\s"'<>\\]/.test(base)) return false;
  try {
    const u = new URL(base);
    return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash && /^[a-z0-9.-]+$/i.test(u.hostname);
  } catch {
    return false;
  }
}

/**
 * The compact form of a gallery's image addresses, or null when they do not follow the `<folder>/<n>.<ext>` shape
 * (then the work simply keeps being served from our own copy).
 */
export function encodePages(images: string[]): PageSource | null {
  if (!images.length) return null;
  const m = /^(.*\/)1\.(jpg|png|gif|webp|bmp)$/.exec(images[0]);
  if (!m || !safeBase(m[1])) return null;
  const base = m[1];
  let exts = "";
  for (let i = 0; i < images.length; i++) {
    const rest = images[i].startsWith(base) ? images[i].slice(base.length) : "";
    const mm = new RegExp(`^${i + 1}\\.(jpg|png|gif|webp|bmp)$`).exec(rest);
    if (!mm) return null;
    exts += LETTER[mm[1]];
  }
  return { base, exts };
}

/** Marks a chapter whose pages come through our own route /px/h (Hitomi will not answer a browser on another site). */
export const HITOMI_PROXY = "px:hitomi";

/** MangaDex refuses browsers on other sites, so its chapters (`md:<chapter id>`) come through our own route /px/m too. */
export const mangadexIdOf = (srcBase: string | null | undefined): string | null => {
  const m = /^md:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(srcBase ?? "");
  return m ? m[1] : null;
};

/** The address of every page of a chapter, in order; null when nothing usable is stored or it does not cover every page. */
export function pageUrls(src: { srcBase?: string | null; srcExts?: string | null; srcOff?: boolean | null }, pageCount: number, publicId: number): string[] | null {
  const { srcBase, srcExts } = src;
  if (src.srcOff) return null; // the link check found this address broken
  const md = mangadexIdOf(srcBase);
  if (md) return pageCount > 0 && pageCount <= 9999 ? Array.from({ length: pageCount }, (_, i) => `/px/m/${md}/${i + 1}.jpg`) : null;
  if (srcBase === HITOMI_PROXY) return pageCount > 0 && pageCount <= 9999 ? Array.from({ length: pageCount }, (_, i) => `/px/h/${publicId}/${i + 1}.avif`) : null;
  if (!srcBase || !srcExts || !safeBase(srcBase) || srcExts.length !== pageCount || !/^[jpgwb]+$/.test(srcExts)) return null;
  return Array.from({ length: pageCount }, (_, i) => `${srcBase}${i + 1}.${EXT[srcExts[i]]}`);
}

/* ───────── the switch ───────── */

export interface HotlinkMode {
  /** off: never. test: only the works listed in `hotlink.works`. on: every work that has an address. */
  mode: "off" | "test" | "on";
  works: Set<number>;
  /** hotlink.keepCopy = true: new imports are stored in our own storage as before, even with hotlinking on */
  keepCopy: boolean;
}

/** Read from the Setting table (`hotlink.mode`, `hotlink.works`); anything unexpected means off. */
export const hotlinkMode = memo(30, async (): Promise<HotlinkMode> => {
  const rows = await db(() => prisma.setting.findMany({ where: { key: { in: ["hotlink.mode", "hotlink.works", "hotlink.keepCopy"] } } }));
  const by = new Map(rows.map((r) => [r.key, r.value]));
  const m = by.get("hotlink.mode");
  const w = by.get("hotlink.works");
  return {
    mode: m === "on" || m === "test" ? m : "off",
    works: new Set(Array.isArray(w) ? w.filter((n): n is number => Number.isInteger(n)) : []),
    keepCopy: by.get("hotlink.keepCopy") === true,
  };
});

/**
 * Should a chapter being imported skip our own stored copy of its pages? Only when hotlinking is fully on (not off or a
 * test), the chapter has a source address that will actually serve it, the work is not waiting for a person to look at
 * its pages (the review queue shows them from our copy), and the keep-copy setting has not been turned on. Pure.
 */
export function skipsCopy(h: HotlinkMode, srcBase: string | null | undefined, heldForReview: boolean): boolean {
  return h.mode === "on" && !h.keepCopy && !!srcBase && !heldForReview;
}

/** The same decision, reading the switch from the Settings table. Anything unexpected means "keep our own copy". */
export async function skipCopyNow(srcBase: string | null | undefined, heldForReview: boolean): Promise<boolean> {
  try {
    return skipsCopy(await hotlinkMode(), srcBase, heldForReview);
  } catch {
    return false;
  }
}

export const hotlinkApplies = (h: HotlinkMode, publicId: number) => h.mode === "on" || (h.mode === "test" && h.works.has(publicId));
