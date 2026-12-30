export interface TaskListStats {
  completed: number;
  total: number;
}

const EMPTY_TASK_STATS: TaskListStats = Object.freeze({ completed: 0, total: 0 });

// Fast module-level regex without greedy trailing capture
const TASK_COUNT_REGEX = /^[ \t]*[-*+][ \t]+\[([ xX])\][ \t]/gm;
const TASK_LINE_REGEX = /^(\s*[-*+]\s+\[)([ xX])(\]\s+.*)$/gm;

// Cache computed task stats by issue object reference (or markdown string LRU)
const issueTaskCache = new WeakMap<object, { body: string; stats: TaskListStats }>();

/** Count GitHub-style markdown task list items (`- [ ]` / `- [x]`) */
export function parseTaskStats(markdown: string): TaskListStats {
  if (!markdown || !markdown.includes('[')) return EMPTY_TASK_STATS;
  let total = 0;
  let completed = 0;
  TASK_COUNT_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TASK_COUNT_REGEX.exec(markdown)) !== null) {
    total += 1;
    if (match[1] === 'x' || match[1] === 'X') {
      completed += 1;
    }
  }
  return total === 0 ? EMPTY_TASK_STATS : { completed, total };
}

/** Memoized task stats lookup keyed by issue object reference */
export function getIssueTaskStats(issue: { body: string }): TaskListStats {
  const cached = issueTaskCache.get(issue);
  if (cached && cached.body === issue.body) {
    return cached.stats;
  }
  const stats = parseTaskStats(issue.body);
  issueTaskCache.set(issue, { body: issue.body, stats });
  return stats;
}

/** Toggle the N-th (0-indexed) markdown task list checkbox in body text */
export function toggleTaskInMarkdown(markdown: string, taskIndex: number): string {
  let idx = 0;
  return markdown.replace(TASK_LINE_REGEX, (full, prefix: string, state: string, suffix: string) => {
    const currentIdx = idx++;
    if (currentIdx !== taskIndex) return full;
    const nextState = state.toLowerCase() === 'x' ? ' ' : 'x';
    return `${prefix}${nextState}${suffix}`;
  });
}
