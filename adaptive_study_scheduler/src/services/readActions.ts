/* The actions that only READ (speed, 2026-09-26): a mirror of the server's COCKPIT_PURE_READS
   (scratch_inspect/module6_triggers.js), minus draft_extension, which the server lists only because it cannot make the
   cockpit stale (it drafts text and may log). scratch/overhaul/probe_s1_read_queue.js fails if the two lists drift.

   A read may skip the write queue and run alongside other reads, and its reply may be kept in the read cache. */
export const READ_ACTIONS = new Set<string>([
  'get_cockpit_state', 'cockpit_state', 'batch_read',
  'get_containers', 'get_courses', 'get_course_policy', 'get_course_policies', 'get_course_tokens',
  'get_decision_log', 'decision_log', 'get_event_types',
  'get_homework_list', 'homework_list', 'get_lectures', 'lectures',
  'get_pending_overlaps', 'pending_overlaps',
  'get_system_settings', 'get_timeedit_feeds',
  'explain_plan', 'explain_exam_allocation', 'preview_exam_allocation',
  'find_events', 'inspect_blocks', 'inspect_calendar_events', 'inspect_tomorrow', 'inspect_week', 'inspect_triggers',
  'inspect_uid_map', 'inspect_tasks', 'inspect_satellites', 'integrity_scan', 'list_triage', 'migration_status',
  'status', 'health', 'health_check', 'healthcheck', 'now', 'telemetry',
  'get_catch_up', 'get_passports', 'get_attention', 'get_item_kind', 'get_passport_history',
  'data_epoch', 'describe_actions', 'get_progress', 'get_ops_health', 'get_focus_report',
]);

/** A call that changes nothing on the server (a preview, or "seen" on an attention item): it keeps the read cache. */
export function isNonInvalidatingCall(action: string, params: any): boolean {
  const p = params || {};
  if (p.dryRun === true || p.dryRun === 'true') return true;
  if (action === 'attention_answer' && String(p.answer || '') === 'seen') return true;
  return false;
}

export function isReadAction(action: string): boolean {
  return READ_ACTIONS.has(String(action || '').toLowerCase());
}
