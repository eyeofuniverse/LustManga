import { prisma, db } from "@/lib/db";
import { memo } from "@/lib/memo";
import { gate, UA } from "@/lib/http";
import { clientIp, makeLimiter } from "@/lib/ratelimit";

/**
 * A MangaDex page image for the reader: /px/m/<chapter id>/<page>.jpg
 *
 * MangaDex's API answers only programs that identify themselves, and its image servers answer only mangadex.org or such a
 * program, so a browser on our site cannot load them. This route asks for the chapter's image server (MangaDex allows 40
 * of those a minute, so it is asked once per chapter and the answer kept for ten minutes) and fetches the page under our
 * own, honest name. Nothing is stored: Cloudflare keeps each page at the edge, so it is fetched about once however many
 * people read it. When MangaDex will not give the page the answer is an error and the reader falls back to our own copy.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const API = "https://api.mangadex.org";
const limited = makeLimiter(1500, 60_000);
const homeBudget = makeLimiter(35, 60_000); // MangaDex: 40 requests a minute to /at-home/server
const fetching = gate(6);

/** Pages of a published chapter whose address is marked as MangaDex's; null for anything else. */
const pagesOf = memo(
  600,
  async (id: string) => {
    const ch = await db(() =>
      prisma.chapter.findFirst({
        where: { sourceChapterId: id, srcBase: `md:${id}`, srcOff: false, status: "READY", work: { publish: "PUBLISHED" } },
        select: { pageCount: true },
      }),
    );
    return ch?.pageCount ?? null;
  },
  4000,
);

/** The chapter's image server, folder and file names. Valid for 15 minutes on MangaDex's side; kept for 10. */
const homeOf = memo(
  600,
  async (id: string) => {
    if (homeBudget("home")) throw new Error("at-home budget used up");
    const res = await fetch(`${API}/at-home/server/${id}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`at-home HTTP ${res.status}`);
    const j = (await res.json()) as { baseUrl?: string; chapter?: { hash?: string; data?: string[] } };
    const base = j.baseUrl ?? "";
    const hash = j.chapter?.hash ?? "";
    const files = j.chapter?.data ?? [];
    let host = "";
    try {
      const u = new URL(base);
      host = u.protocol === "https:" ? u.hostname : "";
    } catch {
      /* rejected below */
    }
    if (!/\.mangadex\.(network|org)$/.test(host) || !/^[a-f0-9]+$/.test(hash) || !files.length || !files.every((f) => /^[A-Za-z0-9._-]+$/.test(f))) {
      throw new Error("unexpected at-home answer");
    }
    return { base: base.replace(/\/$/, ""), hash, files };
  },
  1500,
);

const plain = (status: number, text: string) =>
  new Response(text, { status, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

export async function GET(req: Request, { params }: { params: Promise<{ id: string; file: string }> }) {
  const { id, file } = await params;
  const m = /^(\d{1,4})\.jpg$/.exec(file);
  if (!m || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) return plain(404, "Not found");
  const n = Number(m[1]);
  if (limited(clientIp(req))) return plain(429, "Too many requests");

  const pages = await pagesOf(id).catch(() => null);
  if (!pages || n < 1 || n > pages) return plain(404, "Not found");

  try {
    const home = await homeOf(id);
    if (home.files.length !== pages) return plain(404, "Not found"); // the chapter changed on MangaDex: the link check will notice
    const got = await fetching(async () => {
      const res = await fetch(`${home.base}/data/${home.hash}/${home.files[n - 1]}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = res.headers.get("content-type") ?? "";
      if (!type.startsWith("image/")) throw new Error("not an image");
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length > 20 * 1024 * 1024) throw new Error("too big");
      return { body, type };
    });
    return new Response(new Uint8Array(got.body), {
      headers: {
        "Content-Type": got.type,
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
