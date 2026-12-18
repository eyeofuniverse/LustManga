import { prisma, db } from "@/lib/db";
import { memo } from "@/lib/memo";
import { clientIp, makeLimiter } from "@/lib/ratelimit";
import { fetchPageBytes, getGallery } from "@/lib/sources/hitomi";

/**
 * A Hitomi page image for the reader: /px/h/<work id>/<page>.avif
 *
 * Hitomi's image servers refuse a request that does not carry their own referrer, which a browser on our site cannot
 * send, so this route fetches the page for it. Nothing is stored here: Cloudflare keeps the answer at the edge (the
 * response says so), so a page is fetched from Hitomi about once however many people read it. When Hitomi will not give
 * the page the answer is an error and the reader falls back to our own stored copy.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const limited = makeLimiter(1500, 60_000);

/**
 * Hitomi gallery id and the page count we hold, for a published work whose chapter is marked as served from Hitomi
 * (and not switched off by the link check); null for anything else.
 */
const hitomiOf = memo(
  600,
  async (publicId: number) => {
    const row = await db(() =>
      prisma.workSource.findFirst({ where: { site: "hitomi", work: { publicId, publish: "PUBLISHED" } }, select: { externalId: true, workId: true } }),
    );
    if (!row) return null;
    const ch = await db(() =>
      prisma.chapter.findFirst({ where: { workId: row.workId, srcBase: "px:hitomi", srcOff: false, status: "READY" }, select: { pageCount: true } }),
    );
    return ch ? { galleryId: row.externalId, pages: ch.pageCount } : null;
  },
  4000,
);

/** The gallery's file list (hash and which formats exist), kept for an hour. */
const filesOf = memo(
  3600,
  async (galleryId: string) => {
    const g = await getGallery(Number(galleryId));
    return g ? g.files.map((f) => ({ hash: f.hash, hasavif: f.hasavif, haswebp: f.haswebp })) : null;
  },
  1500,
);

const plain = (status: number, text: string) =>
  new Response(text, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

export async function GET(req: Request, { params }: { params: Promise<{ id: string; file: string }> }) {
  const { id, file } = await params;
  const m = /^(\d{1,4})\.(?:avif|webp)$/.exec(file);
  const publicId = Number(id);
  if (!m || !Number.isInteger(publicId) || publicId < 1) return plain(404, "Not found");
  if (limited(clientIp(req))) return plain(429, "Too many requests");

  const known = await hitomiOf(publicId).catch(() => null);
  if (!known || !/^\d{1,10}$/.test(known.galleryId)) return plain(404, "Not found");
  const files = await filesOf(known.galleryId).catch(() => null);
  // the gallery was edited on Hitomi (a different number of pages): answer "not found" so the reader uses our own copy at once
  if (!files || files.length !== known.pages) return plain(404, "Not found");
  const f = files[Number(m[1]) - 1];
  if (!f) return plain(404, "Not found");

  try {
    const { body, type } = await fetchPageBytes(f);
    // never let the edge keep an error page or a challenge page for a year as if it were the picture
    if (!type.startsWith("image/") || body.length < 200 || body.length > 20 * 1024 * 1024) return plain(502, "Source unavailable");
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": type,
        // the browser keeps it a day, the edge a year (a page never changes)
        "Cache-Control": "public, max-age=86400, s-maxage=31536000, immutable",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex",
      },
    });
  } catch {
    return plain(502, "Source unavailable");
  }
}
