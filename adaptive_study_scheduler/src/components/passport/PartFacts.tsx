import React, { useState } from 'react';
import { CalendarClock, ExternalLink } from 'lucide-react';
import type { PLink, PartFactsView } from '../../services/passportView';

/* WHAT A PART SAYS, ON EVERY CHECKLIST (Q99): under a part's row, quietly, only what it has: when its session is and
   where, when it opens or what it comes after, that it is optional or planned on its own, its pages (each opens in a new
   tab: the video to watch, the form to fill in), and what to do (two lines, the rest on a tap). Nothing at all for a part
   that says nothing, so the list stays a list (2026-09-28: "it can be overwhelming"). */

export const LinkList: React.FC<{ links: PLink[]; idPrefix: string }> = ({ links, idPrefix }) => (
  <span className="flex min-w-0 max-w-full flex-wrap gap-x-3 gap-y-0.5">
    {links.map((l, i) => (
      <a key={l.url + i} href={l.url} target="_blank" rel="noreferrer" data-part-link={`${idPrefix}-${i}`} title={l.url}
        className="inline-flex max-w-full items-center gap-1 font-medium text-ink underline-offset-2 hover:underline">
        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{l.label}</span>
      </a>
    ))}
  </span>
);

export const PartFacts: React.FC<{ facts: PartFactsView; idPrefix: string; indent?: number; onSplitTwin?: (taskId: string) => void; about?: boolean; aboutNote?: string | null }> = ({ facts, idPrefix, indent = 0, onSplitTwin, about, aboutNote }) => {
  const [more, setMore] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const when: string[] = [];
  if (facts.opens) when.push(facts.opens);
  if (facts.after.length) when.push(`after ${facts.after.join(', ')}`);
  if (facts.ownTask) when.push(facts.ownTask);
  if (facts.optional) when.push('optional, not planned');
  if (facts.mandatory) when.unshift(facts.mandatory);
  if (facts.attendance) when.push(facts.attendance);
  const long = !!facts.description && facts.description.length > 140;
  return (
    <div className="grid gap-0.5 pb-1 text-caption text-muted" style={{ paddingLeft: indent }} data-part-facts={idPrefix}>
      {facts.session && (
        <span className="flex flex-wrap items-center gap-x-1.5" data-part-session>
          <CalendarClock className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="tabular text-ink">{facts.session}</span>
          {facts.where && <span>· {facts.where}</span>}
        </span>
      )}
      {when.length > 0 && <span data-part-when>{when.join(' · ')}</span>}
      {facts.links.length > 0 && <LinkList links={facts.links} idPrefix={idPrefix} />}
      {/* a requirement's prose, its twin notes and planner trivia sit behind one quiet "About this" (design round 1) */}
      {about && (facts.description || facts.twins.length > 0 || aboutNote) && (
        <button type="button" onClick={() => setAboutOpen(!aboutOpen)} aria-expanded={aboutOpen} data-part-about
          className="justify-self-start font-medium text-ink underline-offset-2 hover:underline cursor-pointer">About this {aboutOpen ? '▾' : '▸'}</button>
      )}
      {(!about || aboutOpen) && <>
      {facts.description && (
        <span data-part-description>
          <span className={more ? 'whitespace-pre-line' : 'line-clamp-2'}>{facts.description}</span>
          {long && (
            <button type="button" onClick={() => setMore(!more)} className="font-medium text-ink underline-offset-2 hover:underline cursor-pointer">
              {more ? 'Less' : 'More'}
            </button>
          )}
        </span>
      )}
      {aboutNote && about && <span>{aboutNote}</span>}
      {/* the same work under another name (Q105): one task, said once, and taken apart in one tap */}
      {facts.twins.map((tw) => (
        <span key={tw.taskId} className="flex flex-wrap items-center gap-x-1.5" data-part-twin={tw.taskId}>
          <span>{tw.words}: the same work, planned once.</span>
          {onSplitTwin && <button type="button" onClick={() => onSplitTwin(tw.taskId)} data-twin-split={tw.taskId}
            className="font-medium text-ink underline-offset-2 hover:underline cursor-pointer">Not the same</button>}
        </span>
      ))}
      </>}
    </div>
  );
};
