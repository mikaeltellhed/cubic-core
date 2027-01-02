/**
 * Pure, DOM-free helpers shared by the browser report renderer, CLI validator, and unit tests.
 */

export const MAX_SPARKLINE_POINTS = 500;

export interface NormalizedSparklinePoint {
  value: number | null;
  label: string;
  tone: string | null;
  rawItem: Record<string, unknown>;
}

export interface NormalizeSparklineOptions {
  valueField?: string;
  labelField?: string;
  toneField?: string;
}

/**
 * Normalize scalar arrays (`[1.2, null, 2.4]`), object arrays (`[{ value, label?, tone?, ... }]`),
 * or SQL query rows into a bounded array of sparkline points.
 */
export function normalizeSparklinePoints(
  rawValues: readonly unknown[],
  options: NormalizeSparklineOptions = {}
): { points: NormalizedSparklinePoint[]; truncated: boolean } {
  const valueField = options.valueField ?? 'value';
  const labelField = options.labelField ?? 'label';
  const toneField = options.toneField ?? 'tone';
  const truncated = rawValues.length > MAX_SPARKLINE_POINTS;
  const bounded = truncated ? rawValues.slice(0, MAX_SPARKLINE_POINTS) : rawValues;

  const points: NormalizedSparklinePoint[] = bounded.map((raw, idx) => {
    if (raw === null || raw === undefined || raw === '') {
      return {
        value: null,
        label: `#${idx + 1}`,
        tone: null,
        rawItem: { value: null, index: idx },
      };
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      const o = raw as Record<string, unknown>;
      const vRaw = o[valueField];
      const num = vRaw === null || vRaw === undefined || vRaw === '' ? null : Number(vRaw);
      const lblRaw = o[labelField];
      const label =
        lblRaw === null || lblRaw === undefined || lblRaw === '' ? `#${idx + 1}` : String(lblRaw);
      const toneRaw = o[toneField];
      const itemTone = typeof toneRaw === 'string' && toneRaw.trim() ? toneRaw.trim() : null;
      return {
        value: num !== null && Number.isFinite(num) ? num : null,
        label,
        tone: itemTone,
        rawItem: o,
      };
    }
    const num = Number(raw);
    const safeNum = Number.isFinite(num) ? num : null;
    return {
      value: safeNum,
      label: `#${idx + 1}`,
      tone: null,
      rawItem: { value: safeNum, index: idx },
    };
  });

  return { points, truncated };
}

/**
 * Compute explicit categorical band-scale domain values in first-seen SQL query row order
 * so Observable Plot does not re-sort labels lexicographically (e.g. putting `01-02` before `12-31`).
 */
export function computeBarBandDomain(
  rows: readonly Record<string, unknown>[],
  field: string
): string[] | undefined {
  if (rows.length === 0) return undefined;
  const seen = new Set<string>();
  for (const r of rows) {
    const raw = r[field];
    seen.add(raw === null || raw === undefined ? '' : String(raw));
  }
  return Array.from(seen);
}
