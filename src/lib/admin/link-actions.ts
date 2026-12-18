"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/admin/auth";

/** The Link health screen's actions. Both need an admin or the owner and are written to the audit log. */
type Result = { ok: boolean; message: string };

const MODES = new Set(["off", "test", "on"]);

/** The switch: off = every reader uses our own copy only; on = pages load from the sources first. A change shows within a minute. */
export async function setHotlinkModeAction(fd: FormData): Promise<Result> {
  const me = await requireAdmin("ADMIN");
  const mode = String(fd.get("mode") ?? "");
  if (!MODES.has(mode)) return { ok: false, message: "Unknown mode." };
  await prisma.setting.upsert({ where: { key: "hotlink.mode" }, create: { key: "hotlink.mode", value: mode }, update: { value: mode } });
  await prisma.auditLog.create({ data: { actorId: me.id, actorEmail: me.email, action: "hotlink.mode", targetType: "setting", targetId: "hotlink.mode", diff: { mode } } }).catch(() => {});
  revalidatePath("/console/links");
  return {
    ok: true,
    message: mode === "on" ? "Pages now load from their sources first. This shows on readers within a minute." : mode === "off" ? "Pages now load from our own copy only. This shows on readers within a minute." : "Test mode: only the works on the test list use the sources.",
  };
}

/** Put one switched-off chapter back on the link check: its address is tried again at the next batch. */
export async function recheckChapterAction(fd: FormData): Promise<Result> {
  const me = await requireAdmin("ADMIN");
  const id = String(fd.get("id") ?? "");
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return { ok: false, message: "Unknown chapter." };
  const r = await prisma.chapter.updateMany({ where: { id, srcBase: { not: null } }, data: { srcOff: false, srcFails: 0, srcCheckedAt: null } });
  if (!r.count) return { ok: false, message: "That chapter has no source address." };
  await prisma.auditLog.create({ data: { actorId: me.id, actorEmail: me.email, action: "hotlink.recheck", targetType: "chapter", targetId: id } }).catch(() => {});
  revalidatePath("/console/links");
  return { ok: true, message: "Back on the link check: the address is tried again within minutes." };
}

/** New imports: store our own copy as well (true), or only keep the source address (false, the default). Existing chapters are untouched. */
export async function setKeepCopyAction(fd: FormData): Promise<Result> {
  const me = await requireAdmin("ADMIN");
  const keep = String(fd.get("keep") ?? "") === "true";
  await prisma.setting.upsert({ where: { key: "hotlink.keepCopy" }, create: { key: "hotlink.keepCopy", value: keep }, update: { value: keep } });
  await prisma.auditLog.create({ data: { actorId: me.id, actorEmail: me.email, action: "hotlink.keep-copy", targetType: "setting", targetId: "hotlink.keepCopy", diff: { keep } } }).catch(() => {});
  revalidatePath("/console/links");
  return { ok: true, message: keep ? "New imports will be stored in our own storage again (within a minute)." : "New imports will keep only the source address (within a minute)." };
}
