/** Switching technique: nothing from the previous method is shown or sent. */
import { describe, expect, it } from 'vitest';
import { TECHNIQUE_SCHEMAS } from '@/lib/context-schemas';
import { contextForTechnique, switchTechnique } from '@/lib/query-context';
import { columnContextKeys, getColumnFamily } from '@/lib/column-catalog';
import type { Step2Data } from '@/components/QueryFormStep2';

const EXISTING = ['analyte', 'sampleMatrix', 'column', 'mobilephase', 'flowRate', 'injectionVolume', 'gradient',
  'retentionTime', 'ionizationMode', 'sourceParams', 'acquisitionMode', 'recentMaint', 'qcResults', 'expectedResult',
  'methodConditions', 'sst_plates', 'sst_tailing_factor', 'sst_resolution', 'sst_rsd_percent', 'column_injection_count'];
const blank = {
  ...Object.fromEntries(EXISTING.map(k => [k, ''])), sample_matrix_type: '', is_method_transfer: false,
  source_instrument: '', source_vendor: '', source_model: '', extraContext: {},
} as unknown as Step2Data;

/** The form filled in completely for one technique. */
function filled(technique: string): Step2Data {
  const data = { ...blank, extraContext: {} } as Step2Data & Record<string, unknown>;
  for (const f of TECHNIQUE_SCHEMAS[technique].fields) {
    if (f.key in blank) data[f.key] = `${technique}:${f.key}`;
    else data.extraContext[f.key] = `${technique}:${f.key}`;
  }
  const family = getColumnFamily(technique);
  if (family) for (const k of Object.keys(columnContextKeys(family))) data.extraContext[k] = `${technique}:${k}`;
  return data;
}
const sentKeys = (d: Step2Data) => [
  ...Object.entries(d).filter(([, v]) => typeof v === 'string' && v).map(([k]) => k), ...Object.keys(d.extraContext),
];
const techniques = Object.keys(TECHNIQUE_SCHEMAS);

describe.each(techniques)('%s', technique => {
  it('sends everything entered for it', () => {
    expect(contextForTechnique(filled(technique), technique)).toEqual(filled(technique));
  });

  it('receives only the sample description from any other technique, and only fields it shows', () => {
    const shown = new Set(TECHNIQUE_SCHEMAS[technique].fields.map(f => f.key));
    for (const from of techniques.filter(t => t !== technique)) {
      const next = switchTechnique(filled(from), blank, technique);
      for (const key of sentKeys(next)) {
        expect(['analyte', 'sampleMatrix', 'sample_matrix_type']).toContain(key);
        expect(shown.has(key)).toBe(true);
      }
    }
  });
});

it('drops hidden GC fields when the request is for NMR', () => {
  const sent = contextForTechnique({ ...filled('GC'), is_method_transfer: true, source_vendor: 'Agilent' }, 'NMR');
  expect(sent.extraContext).not.toHaveProperty('carrierGas');
  expect(sent.extraContext).not.toHaveProperty('ovenProgram');
  expect(sent.column).toBe('');
  expect(sent).toMatchObject({ is_method_transfer: true, source_vendor: 'Agilent' });
});
