import { loadLinkHealth } from "@/lib/admin/link-health";
import { LinksView } from "@/components/console/views/LinksView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Link health" };

export default async function LinksPage() {
  return <LinksView d={await loadLinkHealth()} />;
}
