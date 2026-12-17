import { createHash, timingSafeEqual } from "node:crypto";
import { runBatch } from "@/lib/hotlink-health";
import { clientIp, makeLimiter } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const tooMany = makeLimiter(30, 60_000);
/** any other method looks like a page that does not exist, so the route is not advertised */
export const GET = () => new Response(null, { status: 404 });

const sha = (s: string) => createHash("sha256").update(s).digest();

/**
 * The server's timer (ops/lp-hotlink.timer) calls this every few minutes to run one batch of the link check
 * (src/lib/hotlink-health.ts). Same secret and same rule as /api/internal/vps: anyone else gets a plain 404.
 */
export async function POST(req: Request) {
  const secret = process.env.VPS_AGENT_SECRET;
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!secret || secret.length < 24 || !timingSafeEqual(sha(given), sha(secret))) return new Response(null, { status: 404 });
  if (tooMany(clientIp(req))) return new Response(null, { status: 429 });
  const stats = await runBatch(120, 150_000);
  return Response.json(stats ?? { busy: true }, { headers: { "Cache-Control": "no-store" } });
}
