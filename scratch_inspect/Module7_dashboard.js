/**
 * module7_dashboard.gs — Google Sheets Study Analytics Dashboard
 */
var DASHBOARD_SHEET_NAME = "Study Planner Dashboard";
var DASHBOARD_PROP_KEY = "DASHBOARD_SPREADSHEET_ID";

function getOrCreateDashboardSpreadsheet() {
  var props = PropertiesService.getScriptProperties();
  var cachedId = props.getProperty(DASHBOARD_PROP_KEY);
  
  if (cachedId) {
    try {
      return SpreadsheetApp.openById(cachedId);
    } catch (e) {
      props.deleteProperty(DASHBOARD_PROP_KEY);
    }
  }

  var files = DriveApp.getFilesByName(DASHBOARD_SHEET_NAME);
  if (files.hasNext()) {
    var ss = SpreadsheetApp.open(files.next());
    props.setProperty(DASHBOARD_PROP_KEY, ss.getId());
    return ss;
  }

  var created = SpreadsheetApp.create(DASHBOARD_SHEET_NAME);
  props.setProperty(DASHBOARD_PROP_KEY, created.getId());
  return created;
}

/**
 * Generates or refreshes the executive summary dashboard sheet.
 * Pull-on-demand report.
 */
function generateDashboardSheet() {
  var ss = getOrCreateDashboardSpreadsheet();
  var sheet = ss.getSheets()[0];
  sheet.setName("Executive Summary");
  sheet.clear();

  var rows = [];

  // Title Header
  rows.push(["🎓 SMART TIME-BLOCKING SYSTEM — EXECUTIVE DASHBOARD", "", "", "", "", ""]);
  rows.push(["Generated: " + new Date().toLocaleString(), "", "", "", "", ""]);
  rows.push(["", "", "", "", "", ""]);

  // Section 1: Active Assignments
  rows.push(["📋 ACTIVE ASSIGNMENTS & DEADLINES", "", "", "", "", ""]);
  rows.push(["Course", "Title", "Due Date", "Urgency (h/day)", "Est Hours", "Hardness"]);
  
  var openRecords = listOpenAssignmentRecords();
  var now = new Date();

  if (openRecords.length === 0) {
    rows.push(["No open assignments found", "-", "-", "-", "-", "-"]);
  } else {
    openRecords.forEach(function(rec) {
      var urgency = getAssignmentUrgency(rec, now);
      rows.push([
        rec.course || "General",
        rec.title,
        new Date(rec.dueAt).toLocaleDateString(),
        urgency.urgencyRatio,
        rec.estHours,
        rec.hardness || "hard"
      ]);
    });
  }

  rows.push(["", "", "", "", "", ""]);

  // Section 2: Course Health & Schedule Debt
  rows.push(["📊 COURSE HEALTH & FLOW RATIOS", "", "", "", "", ""]);
  rows.push(["Course", "Schedule Debt", "Flow Sessions", "Stuck Sessions", "Flow Rate", "Status"]);

  var debtByCourse = calculateScheduleDebtByCourse();
  var flowByCourse = calculateFlowRatioByCourse();
  var allCourses = {};
  
  Object.keys(debtByCourse).forEach(function(c) { allCourses[c] = true; });
  Object.keys(flowByCourse).forEach(function(c) { allCourses[c] = true; });

  var courseKeys = Object.keys(allCourses);
  if (courseKeys.length === 0) {
    rows.push(["No study session history available yet", "-", "-", "-", "-", "-"]);
  } else {
    courseKeys.forEach(function(c) {
      var debt = debtByCourse[c] || 0;
      var flowData = flowByCourse[c] || { flowCount: 0, stuckCount: 0, flowRatio: null };
      var flowRateDisplay = (flowData.flowRatio !== null) ? flowData.flowRatio + "%" : "N/A";
      var health = (debt > 0 || (flowData.flowRatio !== null && flowData.flowRatio < 50)) ? "⚠️ Attention Needed" : "✅ On Track";
      
      rows.push([
        c,
        debt + "h",
        flowData.flowCount,
        flowData.stuckCount,
        flowRateDisplay,
        health
      ]);
    });
  }

  rows.push(["", "", "", "", "", ""]);

  // Section 3: AI Estimate Suggestions
  rows.push(["💡 CONFIDENCE-SCORED ESTIMATE REVISIONS", "", "", "", "", ""]);
  rows.push(["Course", "Assignment Title", "Current Est", "Suggested Est", "Stuck Ratio", "Recommended Action"]);

  var suggestions = suggestRevisedEstimates();
  if (suggestions.length === 0) {
    rows.push(["All estimates well-calibrated (no persistent stuck signals)", "-", "-", "-", "-", "-"]);
  } else {
    suggestions.forEach(function(s) {
      rows.push([
        s.course,
        s.title,
        s.currentEstHours + "h",
        s.suggestedHours + "h",
        s.stuckCount + "/" + s.completedCount + " stuck",
        "Consider increasing #Xh tag in title"
      ]);
    });
  }

  // Populate values
  sheet.getRange(1, 1, rows.length, 6).setValues(rows);

  // Formatting
  sheet.getRange("A1:F1").setFontWeight("bold").setFontSize(13);
  sheet.getRange("A4:F4").setFontWeight("bold").setBackground("#E8EAED");
  sheet.autoResizeColumns(1, 6);

  Logger.log("Dashboard Sheet generated: " + ss.getUrl());
  return ss.getUrl();
}

/**
 * ============================================================
 * SYSTEM MANUAL (Guiding Principle 8)
 * "A running 'System Manual' Google Doc/Sheet, auto-created/updated by the
 * scripts themselves, is the source of truth for limitations."
 * ============================================================
 */
function generateSystemManualDoc() {
  var ss = getOrCreateDashboardSpreadsheet();
  var sheet = ss.getSheetByName("📘 System Manual");
  if (!sheet) {
    sheet = ss.insertSheet("📘 System Manual");
  }
  sheet.clear();

  var rows = [];
  rows.push(["📘 SMART TIME-BLOCKING SYSTEM — USER MANUAL & OPERATIONS GUIDE", "", ""]);
  rows.push(["Automated Living Operations Guide | Updated: " + new Date().toLocaleString(), "", ""]);
  rows.push(["", "", ""]);

  rows.push(["1. CORE ARCHITECTURAL PRINCIPLES", "", ""]);
  rows.push(["Principle", "Implementation Details", "Guarantee"]);
  rows.push(["Identity via Durable Keys", "All entities tracked by stable IDs (ICS UIDs, synthetic keys)", "Zero title-search false positives"]);
  rows.push(["Respect User Edits", "Moving, resizing, or deleting an event marks locked: true", "Engine will NEVER snap your blocks back"]);
  rows.push(["Adaptive Accountability", "Fatigue reduces study hours, but deficit is recorded as visible debt", "No silent disappearing workload"]);
  rows.push(["Multi-Horizon Engine", "Near-term (3 days) precision vs Long-term coarse reservations", "Clean calendar grid without multi-week thrash"]);
  rows.push(["Protected Boundaries", "Sleep (23:00–07:00) & 2-hour immediate lock windows", "Never schedules over sleep or imminent commitments"]);
  rows.push(["", "", ""]);

  rows.push(["2. DAILY USER TOUCHPOINTS & HOW TO USE", "", ""]);
  rows.push(["Touchpoint", "How to Trigger / Use", "System Response"]);
  rows.push(["📋 Daily Focus Briefing", "Pinned all-day card at top of each day (Done by HH:mm)", "Overview of classes, study sessions, and free evening start"]);
  rows.push(["✍️ Adjust Daily Energy", "Type 1–5 in the briefing card's user notes zone", "Scales study capacity (" + describeEnergyLevels().range + ") and filters tasks"]);
  rows.push(["🟢 Flow Reflection", "1-Tap widget/tile, or type #flow in block notes", "Turns Dark Green (#flow), records 0 debt, preserves streak"]);
  rows.push(["🟠 Stuck Reflection", "1-Tap widget/tile, or type #stuck (#30m) in notes", "Turns Tangerine Orange, schedules paced catch-up recovery"]);
  rows.push(["[EX] / [READ] Notes", "Add to lecture calendar description during class", "Auto-updates your review block within 15 minutes"]);
  rows.push(["#skip-review", "Add to lecture calendar description", "Completely suppresses post-lecture review block"]);
  rows.push(["🎓 Google Tasks", "Add task with #8h #hard or #review:45m", "Places multi-week reserve & converts to 50m Deep Work chunks"]);
  rows.push(["⏰ Manual Debt", "Add calendar event like '+3h' or 'missed 2h'", "Instantly absorbed into schedule debt backlog"]);
  rows.push(["", "", ""]);

  rows.push(["3. AUTOMATED BACKGROUND TRIGGERS", "", ""]);
  rows.push(["Routine", "Schedule Frequency", "Purpose"]);
  rows.push(["TimeEdit 6-Month Sync", "Every 2 days at 02:00 AM", "Pulls upcoming classes from TimeEdit feeds"]);
  rows.push(["Near-Term Study Blocks", "Every 3 hours", "Generates pre-reads, reviews, and daily briefing"]);
  rows.push(["Post-Lecture Quick Sweep", "Every 15 minutes", "Instant in-class note adoption into review blocks"]);
  rows.push(["Deep Work Chunker", "Every hour", "Converts near-term placeholders to 50m focus blocks"]);
  rows.push(["Evening Triage & Debt", "Daily at 21:00 (9:00 PM)", "Reconciles reflections, debt, and catch-up blocks"]);
  rows.push(["", "", ""]);

  rows.push(["4. KNOWN LIMITATIONS & SAFEGUARDS", "", ""]);
  rows.push(["Component", "Constraint / Limit", "Handling Mechanism"]);
  rows.push(["PropertiesService Quota", "9KB hard limit per key", "Automatic 7-day rolling memory pruning"]);
  rows.push(["Immediate Lock Guard", "Blocks starting within 2 hours", "Completely frozen against repositioning"]);
  rows.push(["Catch-Up Pacing", "Max 2 catch-up blocks/day (100 min)", "Weekend sessions never start before 12:00 PM (Noon)"]);
  rows.push(["Cannibalization Order", "Strict 6-step hierarchy", "Expired blocks -> Future enrichment -> Runway -> Deep work -> Warning"]);

  sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  sheet.getRange("A1:C1").setFontWeight("bold").setFontSize(13);
  sheet.getRange("A4:C4").setFontWeight("bold").setBackground("#E8EAED");
  sheet.getRange("A12:C12").setFontWeight("bold").setBackground("#E8EAED");
  sheet.getRange("A23:C23").setFontWeight("bold").setBackground("#E8EAED");
  sheet.getRange("A31:C31").setFontWeight("bold").setBackground("#E8EAED");
  sheet.autoResizeColumns(1, 3);

  var manualUrl = ss.getUrl() + "#gid=" + sheet.getSheetId();
  Logger.log("System Manual Sheet updated: " + manualUrl);
  return manualUrl;
}