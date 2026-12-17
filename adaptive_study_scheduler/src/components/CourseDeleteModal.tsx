import React, { useEffect, useState } from 'react';
import { Trash2, Loader2, AlertCircle, History } from 'lucide-react';
import { Modal } from './kit/Sheet';
import { Button } from './kit/Button';
import { callServer } from '../services/backendBridge';
import { DeletePreview, previewParams, toDeletePreview } from '../services/courseDeletePreview';
import type { Course } from '../types';

/* Deleting a course (P7-3). The trash button used to delete on the first click; it now opens this screen, which asks
 * the server for a dry run of the real teardown and shows what goes and what stays. Confirm exists only once that
 * preview has loaded and says nothing went wrong. Everything the screen decides lives in
 * services/courseDeletePreview.ts; the delete itself is still removeCourseFlow, unchanged. */
interface CourseDeleteModalProps {
  course: Course | null;
  onClose: () => void;
  onConfirm: (courseId: string) => void;
}

export const CourseDeleteModal: React.FC<CourseDeleteModalProps> = ({ course, onClose, onConfirm }) => {
  const [preview, setPreview] = useState<DeletePreview | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!course) return;
    let live = true;
    setPreview(null);
    setLoading(true);
    callServer('delete_course', previewParams(course.code))
      .then((res) => { if (live) setPreview(toDeletePreview(res)); })
      .catch((err) => { if (live) setPreview(toDeletePreview({ status: 'error', message: err?.message || 'The preview did not load.' })); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [course]);

  const name = course ? (course.alias || course.name || course.code) : '';

  return (
    <Modal
      id="course-delete-modal"
      isOpen={!!course}
      onClose={onClose}
      title={`Delete ${name}?`}
      subtitle="This is what the delete will do. Nothing has been changed yet."
      icon={<Trash2 className="h-4 w-4" />}
      maxWidth="max-w-lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button id="course-delete-confirm-btn" variant="danger" disabled={!preview || !preview.canConfirm}
            onClick={() => { if (course) { onConfirm(course.id); onClose(); } }}>
            Delete course
          </Button>
        </div>
      }
    >
      {loading && <div className="flex items-center gap-2 text-small text-muted"><Loader2 className="h-4 w-4 animate-spin" /> Checking what belongs to {name}…</div>}
      {preview && !preview.ok && (
        <div className="flex items-start gap-2 rounded-control bg-over-soft p-3 text-small text-over">
          <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" /> {preview.message}
        </div>
      )}
      {preview && preview.ok && (
        <div className="space-y-4 text-small">
          {preview.message && <p className="text-muted">{preview.message}</p>}
          {preview.goes.length > 0 && (
            <div>
              <h3 className="text-caption font-semibold text-over">Will be deleted</h3>
              <ul className="mt-1.5 space-y-1">
                {preview.goes.map((l) => (
                  <li key={l.label} className="flex items-baseline gap-2 text-ink">
                    <span className="w-8 shrink-0 text-right font-semibold tabular">{l.count}</span> {l.label}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.stays.length > 0 && (
            <div>
              <h3 className="flex items-center gap-1 text-caption font-semibold text-ok">
                <History className="h-3.5 w-3.5" /> Stays
              </h3>
              <ul className="mt-1.5 space-y-1">
                {preview.stays.map((l) => (
                  <li key={l.label} className="flex items-baseline gap-2 text-ink">
                    <span className="w-8 shrink-0 text-right font-semibold tabular">{l.count}</span> {l.label}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.notes.length > 0 && (
            <ul className="space-y-1 text-caption text-attention">
              {preview.notes.map((x, i) => <li key={i}>{x}</li>)}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
};
