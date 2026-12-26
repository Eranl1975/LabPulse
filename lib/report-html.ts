import type { LabReport, ReportStatus } from './types';
import { buildQuickSummary, quickSummaryText } from './quick-summary';

/** Report fields are user text (or tampered storage): escape every one of them. */
export function esc(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const STATUS_LABEL: Record<ReportStatus, string> = {
  resolved: 'Resolved', partially: 'Partially Resolved',
  not_resolved: 'Not Resolved', pending: 'Pending',
};

/** Printable page for one report. Opened as a same-origin blob, so it must hold no live user markup. */
export function reportHtml(report: LabReport): string {
  const status: ReportStatus = Object.hasOwn(STATUS_LABEL, report.status) ? report.status : 'pending';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>LabPulse — ${esc(report.technique)} — ${esc(String(report.created_at).slice(0,10))}</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:680px;margin:40px auto;padding:0 24px;color:#0f172a}
  h1{font-size:22px;color:#14b8a6;margin:0 0 4px}
  .sub{color:#64748b;font-size:13px;margin:0 0 28px}
  table{width:100%;border-collapse:collapse}
  td{padding:9px 12px;border-bottom:1px solid #e2e8f0;font-size:14px;vertical-align:top}
  td:first-child{font-weight:600;color:#64748b;width:160px}
  td{overflow-wrap:anywhere}
  h2{font-size:15px;margin:28px 0 8px;color:#0f172a}
  pre{white-space:pre-wrap;overflow-wrap:anywhere;font:13px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px}
  .badge{display:inline-block;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:700}
  .resolved{background:#dcfce7;color:#16a34a}
  .partially{background:#ffedd5;color:#ea580c}
  .not_resolved{background:#fee2e2;color:#dc2626}
  .pending{background:#f1f5f9;color:#64748b}
  .btn{margin-top:24px;padding:8px 20px;background:#0f172a;color:#fff;border:none;border-radius:6px;font-size:14px;cursor:pointer}
  @media print{.btn{display:none}}
</style></head><body>
<h1>LabPulse Troubleshooting Report</h1>
<p class="sub">Generated ${new Date().toLocaleString()}</p>
<table>
<tr><td>Date</td><td>${new Date(report.created_at).toLocaleString()}</td></tr>
<tr><td>Technique</td><td>${esc(report.technique)}</td></tr>
${report.vendor ? `<tr><td>Vendor</td><td>${esc(report.vendor)}</td></tr>` : ''}
${report.model ? `<tr><td>Model</td><td>${esc(report.model)}</td></tr>` : ''}
${report.issue_category ? `<tr><td>Issue Type</td><td>${esc(report.issue_category)}</td></tr>` : ''}
<tr><td>Problem</td><td>${esc(report.symptom_description).replace(/\n/g,'<br>')}</td></tr>
<tr><td>Confidence</td><td>${Math.round(report.confidence * 100)}%</td></tr>
<tr><td>AI Assisted</td><td>${report.ai_assisted ? 'Yes (Claude)' : 'No (rule-based)'}</td></tr>
<tr><td>Status</td><td><span class="badge ${status}">${STATUS_LABEL[status]}</span></td></tr>
${report.resolution_note ? `<tr><td>Resolution Note</td><td>${esc(report.resolution_note).replace(/\n/g,'<br>')}</td></tr>` : ''}
${report.resolved_at ? `<tr><td>Resolved At</td><td>${new Date(report.resolved_at).toLocaleString()}</td></tr>` : ''}
</table>
${report.answer ? `<h2>Quick Summary</h2><pre>${esc(quickSummaryText(buildQuickSummary(report.answer)))}</pre>` : ''}
<button class="btn" onclick="window.print()">Print / Save as PDF</button>
</body></html>`;
}
