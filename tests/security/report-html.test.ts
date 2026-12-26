import { expect, it } from 'vitest';
import { reportHtml } from '@/lib/report-html';
import type { LabReport } from '@/lib/types';

it('exports hostile report fields as text, in every field', () => {
  const evil = `"><img src=x onerror=alert(1)><script>alert(1)</script>'`;
  const html = reportHtml({
    id: '1', created_at: evil, technique: evil, vendor: evil, model: evil, issue_category: evil,
    symptom_description: evil, confidence: evil, ai_assisted: false, status: evil,
    resolution_note: evil, resolved_at: evil, answer: null,
  } as unknown as LabReport);
  expect(html).not.toContain('<img');
  expect(html).not.toContain('<script');
  expect(html).toContain('&lt;script&gt;');
  expect(html).toContain('class="badge pending"');
});
