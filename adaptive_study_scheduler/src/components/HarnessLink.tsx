import React from 'react';
import { BookOpenCheck } from 'lucide-react';
import { harnessSetupUrl, harnessStudyUrl, readHarnessBase } from '../services/harnessLink';

/* "Study in the harness": one quiet link that opens the student's local study app on this course, timed against this
   task and block (services/harnessLink.ts). Drawn only when the address is on (Settings, "Study app") and the course
   has a code; a new tab, so StudyFlow stays where it is. */
export const HarnessLink: React.FC<{ courseCode?: string | null; taskId?: string | null; blockId?: string | null; purpose?: string | null; lectureId?: string | null; onOpen?: () => void; compact?: boolean; className?: string; id?: string }> = ({ courseCode, taskId, blockId, purpose, lectureId, onOpen, compact, className = '', id }) => {
  const href = harnessStudyUrl(readHarnessBase(), { courseCode, taskId, blockId, purpose, lectureId });
  if (!href) return null;
  const label = 'Study in the study app';
  return compact ? (
    <a href={href} target="_blank" rel="noopener" id={id} title={label} aria-label={label} data-harness-link
      className={`flex shrink-0 items-center gap-1 rounded-chip px-1.5 py-0.5 text-caption font-semibold text-muted opacity-70 hover:bg-surface hover:text-ink group-hover:opacity-100 cursor-pointer ${className}`}>
      <BookOpenCheck className="h-3.5 w-3.5" /><span className="hidden sm:inline">Study app</span>
    </a>
  ) : (
    <a href={href} target="_blank" rel="noopener" id={id} data-harness-link onClick={onOpen}
      className={`inline-flex h-7 items-center justify-center gap-1.5 rounded-control px-2.5 text-small font-medium text-muted transition-colors hover:bg-sunk hover:text-ink cursor-pointer whitespace-nowrap ${className}`}>
      <BookOpenCheck className="h-4 w-4" />{label}
    </a>
  );
};

/* S09: "Set this course up in the study app", beside the copy-paste flow. Opens the study app's course set-up for this course. */
export const HarnessSetupLink: React.FC<{ courseCode?: string | null; className?: string }> = ({ courseCode, className = '' }) => {
  const href = harnessSetupUrl(readHarnessBase(), courseCode);
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noopener" data-harness-setup-link
      className={`inline-flex h-7 items-center gap-1.5 rounded-control px-2.5 text-small font-medium text-muted hover:bg-sunk hover:text-ink cursor-pointer whitespace-nowrap ${className}`}>
      <BookOpenCheck className="h-4 w-4" />Set this course up in the study app
    </a>
  );
};
