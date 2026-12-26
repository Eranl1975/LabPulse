import type { Step2Data } from '@/components/QueryFormStep2';
import { getContextSchema } from './context-schemas';
import { getColumnFamily, columnContextKeys } from './column-catalog';

/**
 * Method context that belongs to `technique`: only the fields its schema shows
 * the user. The form, the review step and the request body all go through this,
 * so nothing hidden is ever sent to the analysis.
 */
export function contextForTechnique(data: Step2Data, technique: string): Step2Data {
  const allowed = new Set(getContextSchema(technique).fields.map(f => f.key));
  const family = getColumnFamily(technique);
  if (family && allowed.has('column')) {
    for (const key of Object.keys(columnContextKeys(family))) allowed.add(key);
  }

  const result = { ...data } as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(result)) {
    if (typeof value === 'string' && !TECHNIQUE_INDEPENDENT.has(key) && !allowed.has(key)) result[key] = '';
  }
  result.extraContext = Object.fromEntries(
    Object.entries(data.extraContext ?? {}).filter(([key]) => allowed.has(key)),
  );
  return result as unknown as Step2Data;
}

/** The method-transfer block is shown for every technique, outside the schemas. */
const TECHNIQUE_INDEPENDENT = new Set(['source_instrument', 'source_vendor', 'source_model']);

/** What was measured, as opposed to how: still true after switching technique. */
const SAMPLE_FIELDS = ['analyte', 'sampleMatrix', 'sample_matrix_type'] as const;

/**
 * Context to start from after the user picked another technique. Same-named
 * fields (column, flow rate, SST…) describe the previous method, so only the
 * sample description is carried over.
 */
export function switchTechnique(previous: Step2Data, blank: Step2Data, technique: string): Step2Data {
  const next = { ...blank, extraContext: {} } as Step2Data;
  for (const key of SAMPLE_FIELDS) (next as unknown as Record<string, unknown>)[key] = previous[key];
  return contextForTechnique(next, technique);
}
