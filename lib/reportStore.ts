import type { LabReport, ReportStatus, AnalyticsSummary, RankedAnswerV2 } from './types';

/** One browser can serve several accounts, so each account has its own history. */
const LEGACY_KEY = 'LABPULSE_REPORTS';
const keyFor = (userId: string) => `${LEGACY_KEY}:${userId}`;

/** Reports that keep their full analysis; older ones keep their metadata only. */
export const MAX_SAVED_ANALYSES = 30;

function read(key: string): LabReport[] {
  if (typeof window === 'undefined') return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? (parsed as LabReport[]) : [];
  } catch {
    return [];
  }
}

export function getReports(userId: string): LabReport[] {
  return userId ? read(keyFor(userId)) : [];
}

/**
 * Reports saved before histories were separated carry no owner. They are never
 * shown or assigned automatically; the user moves them into their account.
 */
export function countUnownedReports(): number {
  return read(LEGACY_KEY).length;
}

/**
 * Move the unowned reports into this account. Everything is saved as it is or
 * nothing changes: unlike saveReports, this never drops an analysis to make room.
 */
export function claimUnownedReports(userId: string): boolean {
  const unowned = read(LEGACY_KEY);
  if (!userId || unowned.length === 0) return false;
  const own = getReports(userId);
  const known = new Set(own.map(r => r.id));
  const merged = [...own, ...unowned.filter(r => !known.has(r.id))]
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  try {
    localStorage.setItem(keyFor(userId), JSON.stringify(merged));
  } catch {
    return false;
  }
  localStorage.removeItem(LEGACY_KEY);
  return true;
}

/** Delete the unowned reports for good. They exist only in this browser. */
export function deleteUnownedReports(): boolean {
  try {
    localStorage.removeItem(LEGACY_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Save, never throwing. Saved analyses are the large part of the history, so
 * when storage is full they are dropped from the oldest reports first; the
 * reports themselves (status, notes, confidence) are always kept.
 */
export function saveReports(userId: string, reports: LabReport[]): boolean {
  if (typeof window === 'undefined' || !userId) return false;
  let list = reports;
  for (;;) {
    try {
      localStorage.setItem(keyFor(userId), JSON.stringify(list));
      return true;
    } catch {
      const last = list.map(r => !!r.answer).lastIndexOf(true);
      if (last === -1) return false;
      list = list.map((r, i) => (i === last ? { ...r, answer: null } : r));
    }
  }
}

/**
 * The analysis as stored with a report: image thumbnails (data URLs of up to
 * ~60 KB each) are left out to keep the history small. Everything the Quick
 * Summary and the Detailed Analysis read is kept.
 */
export function snapshotAnswer(answer: RankedAnswerV2): RankedAnswerV2 {
  if (!answer.visual_findings) return answer;
  return {
    ...answer,
    visual_findings: {
      ...answer.visual_findings,
      media: answer.visual_findings.media.map(m => ({ ...m, thumbnail: null })),
    },
  };
}

export function addReport(userId: string, report: LabReport): void {
  const reports = getReports(userId);
  reports.unshift(report);
  saveReports(userId, reports.map((r, i) => (i >= MAX_SAVED_ANALYSES && r.answer ? { ...r, answer: null } : r)));
}

/** Remember which view a report was last shown in. */
export function updateReportFormat(userId: string, id: string, format: 'summary' | 'detailed'): void {
  const reports = getReports(userId);
  const idx = reports.findIndex(r => r.id === id);
  if (idx === -1 || reports[idx].response_format === format) return;
  reports[idx] = { ...reports[idx], response_format: format };
  saveReports(userId, reports);
}

export function updateReportStatus(userId: string, id: string, status: ReportStatus, note?: string): void {
  const reports = getReports(userId);
  const idx = reports.findIndex(r => r.id === id);
  if (idx === -1) return;
  reports[idx] = {
    ...reports[idx],
    status,
    resolution_note: note ?? null,
    resolved_at: status !== 'pending' ? new Date().toISOString() : null,
  };
  saveReports(userId, reports);
}

export function getAnalyticsSummary(reports: LabReport[]): AnalyticsSummary {
  const total = reports.length;
  const resolved     = reports.filter(r => r.status === 'resolved').length;
  const partially    = reports.filter(r => r.status === 'partially').length;
  const not_resolved = reports.filter(r => r.status === 'not_resolved').length;
  const pending      = reports.filter(r => r.status === 'pending').length;
  const avg_confidence = total > 0
    ? reports.reduce((s, r) => s + r.confidence, 0) / total
    : 0;
  const ai_assisted_count = reports.filter(r => r.ai_assisted).length;

  const by_technique: Record<string, number> = {};
  for (const r of reports) {
    by_technique[r.technique] = (by_technique[r.technique] ?? 0) + 1;
  }

  const by_day: { date: string; count: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().slice(0, 10);
    by_day.push({
      date: dateStr,
      count: reports.filter(r => r.created_at.startsWith(dateStr)).length,
    });
  }

  return { total, resolved, partially, not_resolved, pending, avg_confidence, ai_assisted_count, by_technique, by_day };
}
