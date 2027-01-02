/**
 * Pure, DOM-free helpers shared by the browser report renderer, CLI validator, and unit tests.
 */

export const MAX_SPARKLINE_POINTS = 500;
export const DEFAULT_MAX_BAR_WIDTH = 12;

export interface BarSlotGeometry {
  slotCount: number;
  slotW: number;
  barW: number;
  barGap: number;
  barRx: number;
  originX: number;
  totalUsedW: number;
}

/**
 * Compute horizontal slot/bar geometry for compact bar sparklines.
 * - Caps bar width by default (`DEFAULT_MAX_BAR_WIDTH = 12px`) so single-run or sparse cases
 *   never stretch into giant blocks.
 * - When `slots` is specified (e.g. `slots: 10`), divides the width into `max(slots, pointCount)`
 *   uniform slots (respecting explicit `maxBarWidth` if also set) and right-aligns runs so the
 *   latest run aligns vertically across rows with different run counts.
 */
export function computeBarSlotGeometry(options: {
  pointCount: number;
  svgWidth: number;
  padX?: number;
  maxBarWidth?: number;
  slots?: number;
}): BarSlotGeometry {
  const padX = options.padX ?? 1;
  const plotW = Math.max(4, options.svgWidth - padX * 2);
  const count = Math.max(1, options.pointCount);
  const slotCount = options.slots ? Math.max(count, options.slots) : count;
  const rawSlotW = plotW / slotCount;
  const rawGap = rawSlotW > 6 ? 2 : rawSlotW > 3 ? 1 : 0.5;

  // Apply default 12px cap unless the caller explicitly sized the strip with `slots:` alone
  const capBarW =
    options.maxBarWidth !== undefined
      ? options.maxBarWidth
      : options.slots !== undefined
        ? undefined
        : DEFAULT_MAX_BAR_WIDTH;

  const slotW = capBarW !== undefined ? Math.min(rawSlotW, capBarW + rawGap) : rawSlotW;
  const barGap = slotW > 6 ? 2 : slotW > 3 ? 1 : 0.5;
  const barW = Math.max(1.5, capBarW !== undefined ? Math.min(capBarW, slotW - barGap) : slotW - barGap);
  const barRx = barW >= 4 ? 1.5 : 0.5;
  const totalUsedW = count * slotW;
  // Right-align runs so the most recent run sits at the same x-position across rows
  const originX = options.svgWidth - padX - totalUsedW;

  return { slotCount, slotW, barW, barGap, barRx, originX, totalUsedW };
}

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
