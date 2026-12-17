/* What is being studied right now, here or in the study app (the "harness").
   StudyFlow says what to work on and the study app is where it is done, so each shows what the other has running.
   One small record, overwritten by whoever started last. A live signal, not a ledger: minutes still go through
   log_focus_session, so nothing here can credit or lose study time. Each side repeats it every few minutes while it
   runs, so a closed laptop reads as stopped after STUDY_NOW_STALE_MS instead of "studying" forever. */
var STUDY_NOW_KEY = 'STUDY_NOW:current';
var STUDY_NOW_STALE_MS = 15 * 60000;

function studyNowNowMs_() {
  return (typeof Clock !== 'undefined' && Clock.now) ? Clock.now().getTime() : Date.now();
}

function studyNowRead_() {
  var raw = PropertiesService.getScriptProperties().getProperty(STUDY_NOW_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function studyNowGet() {
  var rec = studyNowRead_();
  var fresh = rec && (studyNowNowMs_() - Number(rec.heartbeatMs || 0)) < STUDY_NOW_STALE_MS;
  return { status: 'success', action: 'study_now_get', now: fresh ? rec : null };
}

function studyNowSet(params) {
  params = params || {};
  var source = params.source === 'harness' ? 'harness' : 'studyflow';
  var label = String(params.label || '').trim().slice(0, 200);
  if (!label) return { status: 'error', message: 'A label is needed.' };
  var nowMs = studyNowNowMs_();
  var blockId = params.blockId ? String(params.blockId) : null;
  var srec = (blockId && typeof getSessionRecord === 'function') ? getSessionRecord(blockId) : null;
  var rec = {
    source: source,
    label: label,
    course: params.course ? String(params.course) : ((srec && srec.course) || null),
    taskId: params.taskId ? String(params.taskId) : ((srec && srec.taskId) || null),
    blockId: blockId,
    startedMs: Number(params.startedMs) || nowMs,
    heartbeatMs: nowMs
  };
  PropertiesService.getScriptProperties().setProperty(STUDY_NOW_KEY, JSON.stringify(rec));
  return { status: 'success', action: 'study_now_set', now: rec };
}

/* Only the side that started it can end it: finishing in one app never clears what the other just began. */
function studyNowClear(params) {
  var rec = studyNowRead_();
  var source = (params && params.source) === 'harness' ? 'harness' : 'studyflow';
  if (rec && rec.source === source) PropertiesService.getScriptProperties().deleteProperty(STUDY_NOW_KEY);
  return { status: 'success', action: 'study_now_clear' };
}
