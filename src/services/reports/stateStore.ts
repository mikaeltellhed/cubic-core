import {
  evaluateAst,
  structuralEqual,
  type ExprEvalContext,
} from './expr';
import { validateValueForStateSpec } from './compiler';
import type {
  DateRangeValue,
  StateAction,
  StateValue,
  StateVarSpec,
} from './schema';

export const REPORT_URL_PARAM_PREFIX = 'r.';
const MAX_URL_SCALAR_LEN = 256;
const MAX_URL_LIST_ITEMS = 20;
const MAX_JSON_ARRAY_BYTES = 512 * 1024;
const MAX_JSON_ARRAY_ITEMS = 500;

function cloneStateValue(v: StateValue): StateValue {
  if (Array.isArray(v)) return [...v] as StateValue;
  if (v && typeof v === 'object') return { ...(v as DateRangeValue) };
  return v;
}

export function createInitialState(
  stateDefs: Record<string, StateVarSpec>
): Record<string, StateValue> {
  const out: Record<string, StateValue> = {};
  for (const [name, spec] of Object.entries(stateDefs)) {
    out[name] = cloneStateValue(spec.default);
  }
  return out;
}

/**
 * Atomically apply an ordered sequence of `set`, `toggle`, and `reset` actions.
 * - Each action sees the preceding action's updated state.
 * - All keys inside a single `set` or `toggle` evaluate against the same snapshot.
 * - Validation failure rejects the entire transaction cleanly.
 */
export function applyStateActions(
  stateDefs: Record<string, StateVarSpec>,
  currentState: Record<string, StateValue>,
  actions: readonly StateAction[],
  evalCtx: Omit<ExprEvalContext, 'state'>
): {
  state: Record<string, StateValue>;
  changedKeys: string[];
  error?: string;
} {
  const draft: Record<string, StateValue> = {};
  for (const [k, v] of Object.entries(currentState)) {
    draft[k] = cloneStateValue(v);
  }

  for (const action of actions) {
    const snapshot: ExprEvalContext = {
      ...evalCtx,
      state: draft,
    };

    if (action.kind === 'reset') {
      const targets = action.targets === 'all' ? Object.keys(stateDefs) : action.targets;
      for (const name of targets) {
        const spec = stateDefs[name];
        if (!spec) continue;
        draft[name] = cloneStateValue(spec.default);
      }
      continue;
    }

    if (action.kind === 'set') {
      const evaluated: [string, unknown][] = [];
      for (const [name, expr] of Object.entries(action.values)) {
        evaluated.push([name, evaluateAst(expr.ast, snapshot)]);
      }
      for (const [name, rawVal] of evaluated) {
        const spec = stateDefs[name];
        if (!spec) {
          return { state: currentState, changedKeys: [], error: `Unknown state "${name}".` };
        }
        const check = validateValueForStateSpec(spec, rawVal);
        if (!check.valid) {
          return { state: currentState, changedKeys: [], error: check.error };
        }
        draft[name] = cloneStateValue(check.value!);
      }
      continue;
    }

    if (action.kind === 'toggle') {
      const evaluated: [string, unknown][] = [];
      for (const [name, expr] of Object.entries(action.values)) {
        evaluated.push([name, evaluateAst(expr.ast, snapshot)]);
      }
      for (const [name, rawVal] of evaluated) {
        const spec = stateDefs[name];
        if (!spec) {
          return { state: currentState, changedKeys: [], error: `Unknown state "${name}".` };
        }
        if (spec.type === 'string[]' || spec.type === 'number[]') {
          if (rawVal === null || rawVal === undefined) {
            return {
              state: currentState,
              changedKeys: [],
              error: `Cannot toggle null into list state "${name}".`,
            };
          }
          const currArr = Array.isArray(draft[name]) ? [...(draft[name] as (string | number)[])] : [];
          const idx = currArr.findIndex((item) => structuralEqual(item, rawVal));
          let nextArr: (string | number)[];
          if (idx >= 0) {
            nextArr = [...currArr.slice(0, idx), ...currArr.slice(idx + 1)];
          } else {
            nextArr = [...currArr, rawVal as string | number];
          }
          const check = validateValueForStateSpec(spec, nextArr);
          if (!check.valid) {
            return { state: currentState, changedKeys: [], error: check.error };
          }
          draft[name] = cloneStateValue(check.value!);
        } else {
          // Scalar toggle: if already equal to val, reset to default; otherwise set to val
          const nextCandidate = structuralEqual(draft[name], rawVal) ? spec.default : rawVal;
          const check = validateValueForStateSpec(spec, nextCandidate);
          if (!check.valid) {
            return { state: currentState, changedKeys: [], error: check.error };
          }
          draft[name] = cloneStateValue(check.value!);
        }
      }
    }
  }

  const changedKeys: string[] = [];
  for (const name of Object.keys(stateDefs)) {
    if (!structuralEqual(currentState[name], draft[name])) {
      changedKeys.push(name);
    }
  }

  if (changedKeys.length === 0) {
    return { state: currentState, changedKeys: [] };
  }
  return { state: draft, changedKeys };
}

// ==================== URL QUERY PARAM SERIALIZATION (`?r.<alias>=...`) ====================

/**
 * Extract only the non-default `url`-enabled page state entries as namespaced `?r.<alias>=...` pairs.
 * Repeated params are used for arrays (`r.compare=a&r.compare=b`) so commas inside values never break.
 */
const URL_NULL_SENTINEL = '__null__';
const URL_EMPTY_LIST_SENTINEL = '__empty__';

export function serializeStateToUrlPairs(
  stateDefs: Record<string, StateVarSpec>,
  state: Record<string, StateValue>
): [string, string][] {
  const pairs: [string, string][] = [];

  for (const [name, spec] of Object.entries(stateDefs)) {
    if (!spec.url) continue;
    const val = Object.prototype.hasOwnProperty.call(state, name) ? state[name] : spec.default;
    if (structuralEqual(val, spec.default)) continue;

    const paramKey = `${REPORT_URL_PARAM_PREFIX}${spec.url}`;

    if (spec.type === 'string[]' || spec.type === 'number[]') {
      const arr = Array.isArray(val) ? val : [];
      if (arr.length === 0) {
        // Default was non-empty and user explicitly cleared the list
        pairs.push([paramKey, URL_EMPTY_LIST_SENTINEL]);
      } else {
        for (const item of arr.slice(0, MAX_URL_LIST_ITEMS)) {
          const s = String(item);
          if (s.length <= MAX_URL_SCALAR_LEN) pairs.push([paramKey, s]);
        }
      }
    } else if (spec.type === 'date_range') {
      const dr = val as DateRangeValue | null;
      const start = dr?.start ?? '';
      const end = dr?.end ?? '';
      pairs.push([paramKey, `${start}..${end}`]);
    } else if (val === null || val === undefined) {
      // Nullable scalar explicitly cleared while default is non-null
      pairs.push([paramKey, URL_NULL_SENTINEL]);
    } else {
      const s = String(val);
      if (s.length <= MAX_URL_SCALAR_LEN) pairs.push([paramKey, s]);
    }
  }

  return pairs;
}

export function buildReportStateQueryString(
  stateDefs: Record<string, StateVarSpec>,
  state: Record<string, StateValue>
): string {
  const pairs = serializeStateToUrlPairs(stateDefs, state);
  if (pairs.length === 0) return '';
  const params = new URLSearchParams();
  for (const [k, v] of pairs) params.append(k, v);
  return `?${params.toString()}`;
}

/**
 * Hydrate declared `url`-enabled state variables from URLSearchParams with strict type coercion,
 * preserving leading-zero string IDs (`"007"`) and safely falling back to defaults on invalid inputs.
 */
export function hydrateStateFromSearchParams(
  stateDefs: Record<string, StateVarSpec>,
  search: string | URLSearchParams
): Record<string, StateValue> {
  const base = createInitialState(stateDefs);
  const params = typeof search === 'string' ? new URLSearchParams(search) : search;

  for (const [name, spec] of Object.entries(stateDefs)) {
    if (!spec.url) continue;
    const paramKey = `${REPORT_URL_PARAM_PREFIX}${spec.url}`;
    const allVals = params.getAll(paramKey);
    if (allVals.length === 0) continue;

    if (spec.type === 'string[]') {
      if (allVals.length === 1 && allVals[0] === URL_EMPTY_LIST_SENTINEL) {
        const check = validateValueForStateSpec(spec, []);
        if (check.valid && check.value !== undefined) base[name] = check.value;
        continue;
      }
      const cleaned = allVals
        .filter((s) => s.length <= MAX_URL_SCALAR_LEN)
        .slice(0, spec.maxItems ?? MAX_URL_LIST_ITEMS);
      const check = validateValueForStateSpec(spec, cleaned);
      if (check.valid && check.value !== undefined) base[name] = check.value;
      continue;
    }

    if (spec.type === 'number[]') {
      if (allVals.length === 1 && allVals[0] === URL_EMPTY_LIST_SENTINEL) {
        const check = validateValueForStateSpec(spec, []);
        if (check.valid && check.value !== undefined) base[name] = check.value;
        continue;
      }
      const nums = allVals
        .map((s) => Number(s))
        .filter((n) => Number.isFinite(n))
        .slice(0, spec.maxItems ?? MAX_URL_LIST_ITEMS);
      const check = validateValueForStateSpec(spec, nums);
      if (check.valid && check.value !== undefined) base[name] = check.value;
      continue;
    }

    const raw = allVals[0];
    if (raw.length > MAX_URL_SCALAR_LEN) continue;

    if (raw === URL_NULL_SENTINEL && (spec.type === 'string?' || spec.type === 'number?' || spec.type === 'boolean?')) {
      const check = validateValueForStateSpec(spec, null);
      if (check.valid && check.value !== undefined) base[name] = check.value;
      continue;
    }

    if (spec.type === 'string' || spec.type === 'string?') {
      // Preserve string verbatim (e.g. "007")
      const check = validateValueForStateSpec(spec, raw);
      if (check.valid && check.value !== undefined) base[name] = check.value;
    } else if (spec.type === 'number' || spec.type === 'number?') {
      const num = Number(raw);
      if (Number.isFinite(num)) {
        const check = validateValueForStateSpec(spec, num);
        if (check.valid && check.value !== undefined) base[name] = check.value;
      }
    } else if (spec.type === 'boolean' || spec.type === 'boolean?') {
      if (raw === 'true' || raw === '1') {
        const check = validateValueForStateSpec(spec, true);
        if (check.valid && check.value !== undefined) base[name] = check.value;
      } else if (raw === 'false' || raw === '0') {
        const check = validateValueForStateSpec(spec, false);
        if (check.valid && check.value !== undefined) base[name] = check.value;
      }
    } else if (spec.type === 'date_range') {
      const [startRaw, endRaw] = raw.split('..');
      const check = validateValueForStateSpec(spec, {
        start: startRaw?.trim() || null,
        end: endRaw?.trim() || null,
      });
      if (check.valid && check.value !== undefined) base[name] = check.value;
    }
  }

  return base;
}

/** Parse `--state key=value` CLI overrides with the same type coercion rules */
export function applyCliStateOverrides(
  stateDefs: Record<string, StateVarSpec>,
  baseState: Record<string, StateValue>,
  overrides: Record<string, string[]>
): { state: Record<string, StateValue>; errors: string[] } {
  const next = { ...baseState };
  const errors: string[] = [];

  for (const [key, rawValues] of Object.entries(overrides)) {
    const spec = stateDefs[key];
    if (!spec) {
      errors.push(
        `Unknown --state variable "${key}". Declared state: [${Object.keys(stateDefs).join(', ')}].`
      );
      continue;
    }

    if (spec.type === 'string[]') {
      const flat = rawValues.flatMap((v) =>
        v.startsWith('[')
          ? (() => {
              try {
                const parsed = JSON.parse(v);
                return Array.isArray(parsed) ? parsed.map(String) : [v];
              } catch {
                return [v];
              }
            })()
          : v.split(',').map((s) => s.trim()).filter(Boolean)
      );
      const check = validateValueForStateSpec(spec, flat);
      if (!check.valid) errors.push(check.error!);
      else next[key] = check.value!;
    } else if (spec.type === 'number[]') {
      const flat = rawValues
        .flatMap((v) => v.split(',').map((s) => Number(s.trim())))
        .filter((n) => Number.isFinite(n));
      const check = validateValueForStateSpec(spec, flat);
      if (!check.valid) errors.push(check.error!);
      else next[key] = check.value!;
    } else {
      const raw = rawValues[rawValues.length - 1];
      let candidate: unknown = raw;
      if (raw === 'null') candidate = null;
      else if (spec.type === 'number' || spec.type === 'number?') candidate = Number(raw);
      else if (spec.type === 'boolean' || spec.type === 'boolean?') {
        candidate = raw === 'true' || raw === '1' ? true : raw === 'false' || raw === '0' ? false : raw;
      } else if (spec.type === 'date_range') {
        const [start, end] = raw.split('..');
        candidate = { start: start || null, end: end || null };
      }
      const check = validateValueForStateSpec(spec, candidate);
      if (!check.valid) errors.push(check.error!);
      else next[key] = check.value!;
    }
  }

  return { state: next, errors };
}

// ==================== PARTITIONING (`match:`) & SAFE JSON DECODING ====================

/**
 * Partition a query's rows in O(N) into a Map keyed by the tuple of `matchColumns`,
 * enabling fast small-multiples charts/tables/repeaters without N+1 child SQL scans.
 */
export function buildRowPartitionMap(
  rows: readonly Record<string, unknown>[],
  matchColumns: readonly string[]
): Map<string, Record<string, unknown>[]> {
  const map = new Map<string, Record<string, unknown>[]>();
  const cols = [...matchColumns].sort();
  for (const row of rows) {
    const key = JSON.stringify(cols.map((c) => (Object.prototype.hasOwnProperty.call(row, c) ? row[c] : null)));
    let bucket = map.get(key);
    if (!bucket) {
      bucket = [];
      map.set(key, bucket);
    }
    bucket.push(row);
  }
  return map;
}

export function lookupPartitionRows(
  partitionMap: Map<string, Record<string, unknown>[]>,
  matchValues: Record<string, unknown>
): Record<string, unknown>[] {
  const cols = Object.keys(matchValues).sort();
  const key = JSON.stringify(cols.map((c) => matchValues[c] ?? null));
  return partitionMap.get(key) ?? [];
}

/**
 * Explicit bounded JSON-array decoder for `fromJson:` (e.g. `json_group_array(...)` from SQLite).
 * Wraps scalar array items as `{ value, index }` so `repeat` items always receive a record `row`.
 */
export function decodeSafeJsonArray(raw: unknown): {
  items: Record<string, unknown>[];
  rawValues: unknown[];
  error?: string;
} {
  if (raw === null || raw === undefined || raw === '') {
    return { items: [], rawValues: [] };
  }

  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    if (raw.length > MAX_JSON_ARRAY_BYTES) {
      return {
        items: [],
        rawValues: [],
        error: `JSON array exceeds maximum size (${Math.round(MAX_JSON_ARRAY_BYTES / 1024)} KB).`,
      };
    }
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { items: [], rawValues: [], error: 'Invalid JSON array string.' };
    }
  }

  if (!Array.isArray(parsed)) {
    return { items: [], rawValues: [], error: 'Expected a JSON array.' };
  }

  const bounded = parsed.slice(0, MAX_JSON_ARRAY_ITEMS);
  const items = bounded.map((entry, index): Record<string, unknown> => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      return entry as Record<string, unknown>;
    }
    return { value: entry, index };
  });

  return { items, rawValues: bounded };
}
