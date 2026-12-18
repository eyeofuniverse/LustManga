import Link from "@/components/site/Link";
import { CheckCircle2, Link2, Link2Off, RefreshCw, Timer, Wrench } from "lucide-react";
import type { LinkChapterRow, LinkEventRow, LinkHealthData } from "@/lib/admin/types";
import { ago, duration, stamp } from "@/lib/admin/format";
import { recheckChapterAction, setHotlinkModeAction, setKeepCopyAction } from "@/lib/admin/link-actions";
import { ActionForm } from "../ActionForm";
import { AutoRefresh } from "../AutoRefresh";
import { Badge, Card, Empty, Note, PageHeader, SectionTitle, Split, Stat, type Tone } from "../ui";

const MODE: Record<LinkHealthData["mode"], { title: string; tone: Tone; text: string }> = {
  on: { title: "Pages load from their sources first", tone: "good", text: "Every chapter with a saved address is read from the source site (or through our own /px route for Hitomi and MangaDex), and our stored copy takes over when that fails." },
  test: { title: "Test mode", tone: "warn", text: "Only the works on the test list load from their sources. Every other work uses our stored copy." },
  off: { title: "Our own copy only", tone: "muted", text: "Nothing is loaded from the source sites. The saved addresses and the link check are kept, so you can turn this back on at any time." },
};

const n = (v: number) => v.toLocaleString();
const chapterNo = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));

/** What an audit entry of the link check means, in plain words. */
function describe(e: LinkEventRow): { tone: Tone; label: string; detail: string | null } {
  const d = (e.diff && typeof e.diff === "object" ? e.diff : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : null);
  switch (e.action) {
    case "hotlink.repaired":
      return { tone: "good", label: "Moved to another source", detail: s("how") };
    case "hotlink.off":
      return { tone: "warn", label: "Switched off, no other source", detail: s("reason") };
    case "hotlink.recovered":
      return { tone: "good", label: "Source came back", detail: null };
    case "hotlink.mode":
      return { tone: "info", label: `Mode set to ${s("mode") ?? "?"}`, detail: null };
    case "hotlink.keep-copy":
      return { tone: "info", label: d.keep === true ? "New imports stored again" : "New imports keep only the source address", detail: null };
    case "hotlink.recheck":
      return { tone: "info", label: "Put back on the check", detail: null };
    default:
      return { tone: "muted", label: e.action, detail: null };
  }
}

function ChapterList({ list, recheck }: { list: LinkChapterRow[]; recheck: boolean }) {
  return (
    <Card pad={false}>
      <ul className="c-divide">
        {list.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 p-3.5 sm:p-4">
            <div className="min-w-0 flex-1 basis-56">
              <div className="flex flex-wrap items-center gap-1.5">
                <Link href={`/console/works?q=${c.publicId}`} className="c-tap rounded-md bg-surface-2 px-2 text-[11px] font-semibold text-muted transition hover:text-accent">#{c.publicId}</Link>
                <Badge tone="info">{c.language}</Badge>
                <Badge>{c.where}</Badge>
                <span className="text-xs text-muted">chapter {chapterNo(c.number)}</span>
              </div>
              <p className="mt-1 truncate text-[13px] font-semibold" title={c.title}>{c.title}</p>
            </div>
            <span className="text-xs tabular-nums text-muted" title={c.checkedAt ? `${stamp(c.checkedAt)} UTC` : undefined}>
              {recheck ? "switched off" : `${c.fails} failed check${c.fails === 1 ? "" : "s"}`} · {ago(c.checkedAt)}
            </span>
            {recheck && (
              <ActionForm action={recheckChapterAction}>
                <input type="hidden" name="id" value={c.id} />
                <button className="c-btn-default" title="Try this chapter's address again at the next batch">
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Check again
                </button>
              </ActionForm>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function LinksView({ d }: { d: LinkHealthData }) {
  const mode = MODE[d.mode];
  const off = d.sources.reduce((s, r) => s + r.off, 0);
  const suspect = d.sources.reduce((s, r) => s + r.suspect, 0);
  const healthy = d.sources.reduce((s, r) => s + r.healthy, 0);
  const unchecked = d.sources.reduce((s, r) => s + r.unchecked, 0);
  const pass = d.linked > 0 ? Math.min(100, Math.round((d.checkedRecently / d.linked) * 100)) : 0;
  const stale = d.last ? d.now - new Date(d.last.at).getTime() > 20 * 60_000 : true; // a batch runs every 5 minutes

  return (
    <div>
      <AutoRefresh seconds={60} />
      <PageHeader title="Link health" description="Pages that load straight from their source site, and the check that runs every 5 minutes to find the ones that no longer do. Our stored copy always stands behind them." />

      <Card edge={mode.tone} className="mb-5">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent" aria-hidden="true">
            {d.mode === "off" ? <Link2Off className="h-5 w-5" /> : <Link2 className="h-5 w-5" />}
          </span>
          <div className="min-w-0 flex-1 basis-60">
            <h2 className="font-display text-base font-bold">{mode.title}</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">{mode.text}{d.mode === "test" && d.testWorks > 0 ? ` ${n(d.testWorks)} works are on the list.` : ""}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {d.mode !== "on" && (
              <ActionForm action={setHotlinkModeAction} confirm={{ title: "Load pages from their sources?", message: "Readers get every page from the source site first, with our stored copy as the fallback. You can switch this off again at any time.", confirmLabel: "Switch on" }}>
                <input type="hidden" name="mode" value="on" />
                <button className="c-btn-good">Switch on</button>
              </ActionForm>
            )}
            {d.mode !== "off" && (
              <ActionForm action={setHotlinkModeAction} danger confirm={{ title: "Go back to our own copy only?", message: `Readers load every page from our stored copy again. Use this if a source starts failing or misbehaving. Nothing is deleted. ${n(d.sourceOnly)} chapters were imported without a stored copy, and those keep loading from their source.`, confirmLabel: "Switch off" }}>
                <input type="hidden" name="mode" value="off" />
                <button className="c-btn-bad">Switch off</button>
              </ActionForm>
            )}
          </div>
        </div>
      </Card>

      <Card className="mb-5">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <div className="min-w-0 flex-1 basis-60">
            <h2 className="font-display text-base font-bold">{d.keepCopy ? "New imports are stored in our own storage" : "New imports keep only the source address"}</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted">
              {d.keepCopy
                ? "Every page of a new chapter is also uploaded to R2, as before hotlinking. This is the safe choice, and it adds to the R2 bill."
                : "A new chapter from a source that serves its own pages is checked and measured but not uploaded, so R2 stops growing. Works held for review, and sources that cannot be hotlinked, are still stored. Only applies while hotlinking is on."}
            </p>
          </div>
          <ActionForm action={setKeepCopyAction}>
            <input type="hidden" name="keep" value={String(!d.keepCopy)} />
            <button className="c-btn-default">{d.keepCopy ? "Stop storing new imports" : "Store new imports again"}</button>
          </ActionForm>
        </div>
      </Card>

      {d.sourceOnly > 0 && (
        <Note tone={d.sourceOnlyOff ? "warn" : "info"} icon={<Link2Off className="h-4 w-4" />}>
          <strong className="font-semibold text-text">{n(d.sourceOnly)} chapters have no stored copy</strong>: they were imported after hotlinking went live, and their pages exist only at the source.
          {d.sourceOnlyOff > 0 ? <> {n(d.sourceOnlyOff)} of them cannot be read right now because the source took the pages away (they come back by themselves if the source does).</> : <> None is unreadable at the moment.</>}
          {d.keepCopy ? " New imports are being stored as well (the keep-copy setting is on)." : " New imports from sources that serve their pages are no longer stored."}
        </Note>
      )}

      {stale && d.mode !== "off" && (
        <Note tone="warn" icon={<Timer className="h-4 w-4" />}>
          {d.last ? <>The link check has not reported for {ago(d.last.at).replace(" ago", "")}. It should run every 5 minutes. Look at the <Link href="/console/servers" className="font-semibold text-accent">Servers</Link> screen, or the timer <span className="font-mono text-xs">lp-hotlink.timer</span> on the LP-Group server.</> : <>The link check has not reported yet. It runs every 5 minutes from the <span className="font-mono text-xs">lp-hotlink.timer</span> on the LP-Group server.</>}
        </Note>
      )}

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Chapters with an address" value={d.linked} icon={<Link2 className="h-4 w-4" />} tone="accent" sub={`${n(d.ownOnly)} more are read from our own copy only`} />
        <Stat label="Switched off" value={off} icon={<Link2Off className="h-4 w-4" />} tone={off ? "warn" : "good"} sub="no other source found; our copy is used" />
        <Stat label="Failed once" value={suspect} icon={<Wrench className="h-4 w-4" />} tone={suspect ? "warn" : "good"} sub="a second failed check starts the repair" />
        <Stat label="Checked in 24 hours" value={d.checkedLast24h} icon={<CheckCircle2 className="h-4 w-4" />} tone="info" sub={`${n(d.dueNow)} due now · a full pass takes about ${d.passDays} day${d.passDays === 1 ? "" : "s"}`} />
      </div>

      <div className="mb-5 grid gap-5 lg:grid-cols-2">
        <Card>
          <SectionTitle hint="Every chapter with an address, by what the last check said.">State of the links</SectionTitle>
          <Split parts={[
            { label: "Healthy", value: healthy, tone: "good" },
            { label: "Not checked yet", value: unchecked, tone: "muted" },
            { label: "Failed once", value: suspect, tone: "warn" },
            { label: "Switched off", value: off, tone: "bad" },
          ]} />
          <p className="mt-3 text-xs text-muted">{pass}% of the addresses were checked in the last 6 days, which is how often each one is looked at.</p>
        </Card>
        <Card>
          <SectionTitle hint={d.last ? `${stamp(d.last.at)} UTC · ${ago(d.last.at)}` : "No batch has reported yet"}>Last batch</SectionTitle>
          {d.last ? (
            <dl className="grid grid-cols-3 gap-x-4 gap-y-3 text-sm">
              {([["Checked", d.last.checked], ["Healthy", d.last.ok], ["Unsure", d.last.unknown], ["Broken", d.last.broken], ["Moved", d.last.repaired], ["Switched off", d.last.off]] as const).map(([k, v]) => (
                <div key={k}>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted">{k}</dt>
                  <dd className="font-display text-xl font-extrabold tabular-nums">{n(v)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="py-4 text-center text-xs text-muted">The first batch reports within 5 minutes of the timer starting.</p>
          )}
          {d.last && <p className="mt-3 text-xs text-muted">Took {duration(0, d.last.ms)}. “Unsure” means the source was slow or refused us, which counts for nothing.</p>}
        </Card>
      </div>

      <section className="mb-6" aria-label="By source">
        <SectionTitle hint="Where the pages come from. hitomi and mangadex come through our own /px routes; the rest load straight from the source.">By source</SectionTitle>
        {d.sources.length ? (
          <Card pad={false}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[34rem] text-left text-[13px]">
                <thead>
                  <tr className="border-b border-line text-[11px] font-semibold uppercase tracking-wider text-muted">
                    <th className="px-4 py-2.5">Source</th>
                    <th className="px-4 py-2.5 text-right">Healthy</th>
                    <th className="px-4 py-2.5 text-right">Not checked</th>
                    <th className="px-4 py-2.5 text-right">Failed once</th>
                    <th className="px-4 py-2.5 text-right">Switched off</th>
                  </tr>
                </thead>
                <tbody className="c-divide">
                  {d.sources.map((r) => (
                    <tr key={r.where}>
                      <td className="px-4 py-2.5 font-medium">{r.where}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{n(r.healthy)}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-muted">{n(r.unchecked)}</td>
                      <td className={`px-4 py-2.5 text-right tabular-nums ${r.suspect ? "text-warn" : "text-muted"}`}>{n(r.suspect)}</td>
                      <td className={`px-4 py-2.5 text-right tabular-nums ${r.off ? "text-bad" : "text-muted"}`}>{n(r.off)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        ) : (
          <Empty icon={<Link2 className="h-5 w-5" />} title="No chapter has a source address yet" hint="Addresses are saved when a chapter is imported, and filled in for the existing library by a backfill." />
        )}
      </section>

      <section className="mb-6" aria-label="Failed once">
        <SectionTitle hint="The source said the page is gone. One more failed check, 30 minutes or more later, starts the search for another source.">Failed once ({n(suspect)})</SectionTitle>
        {d.suspect.length ? <ChapterList list={d.suspect} recheck={false} /> : <Empty icon={<CheckCircle2 className="h-5 w-5" />} title="Nothing waiting" hint="No link has failed a check and is waiting for its second look." />}
      </section>

      <section className="mb-6" aria-label="Switched off">
        <SectionTitle hint={`These readers get our stored copy. Each one is looked at again every ${7} days, and comes back by itself if the source does. Showing the latest ${d.off.length} of ${n(d.offCount)}.`}>Switched off ({n(d.offCount)})</SectionTitle>
        {d.off.length ? <ChapterList list={d.off} recheck /> : <Empty icon={<CheckCircle2 className="h-5 w-5" />} title="Nothing switched off" hint="Every address is working, or has been moved to another source." />}
      </section>

      <section aria-label="What the check changed">
        <SectionTitle hint="Moves to another source, switch-offs and recoveries, and who changed the mode. The full trail is in the audit log.">What changed</SectionTitle>
        {d.events.length ? (
          <Card pad={false}>
            <ul className="c-divide">
              {d.events.map((e) => {
                const x = describe(e);
                return (
                  <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3.5 sm:p-4">
                    <Badge tone={x.tone}>{x.label}</Badge>
                    {x.detail && <span className="min-w-0 truncate text-xs text-muted" title={x.detail}>{x.detail}</span>}
                    <time className="ml-auto text-xs tabular-nums text-muted" dateTime={new Date(e.at).toISOString()} title={`${stamp(e.at)} UTC`}>{ago(e.at)}</time>
                  </li>
                );
              })}
            </ul>
          </Card>
        ) : (
          <Empty icon={<Wrench className="h-5 w-5" />} title="No changes yet" hint="When a link breaks and is moved or switched off, it is listed here." />
        )}
      </section>
    </div>
  );
}
