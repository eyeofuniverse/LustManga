import "server-only";
import { notFound } from "next/navigation";
import { guardConsole } from "@/lib/admin/guard";
import { hasRole } from "@/lib/admin/auth";
import { readLinkHealth } from "@/lib/admin/link-health-data";
import type { LinkHealthData } from "@/lib/admin/types";

/** The Link health screen's loader: admins and the owner only, as the Servers screen is (a moderator gets a 404). */
export async function loadLinkHealth(): Promise<LinkHealthData> {
  const me = await guardConsole();
  if (!hasRole(me, "ADMIN")) notFound();
  return readLinkHealth();
}
