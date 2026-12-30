const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const FULL_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

let cachedYear = new Date().getFullYear();
let cachedYearCheckedAt = Date.now();

function getCurrentYear(nowMs: number): number {
  if (nowMs - cachedYearCheckedAt > 60_000) {
    cachedYear = new Date(nowMs).getFullYear();
    cachedYearCheckedAt = nowMs;
  }
  return cachedYear;
}

export function formatRelativeDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const now = Date.now();
  const diffSec = Math.floor((now - ts) / 1000);

  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;

  const date = new Date(ts);
  const year = date.getFullYear();
  if (year === getCurrentYear(now)) {
    return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  }
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${year}`;
}

export function formatFullDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return FULL_DATE_FORMATTER.format(ts);
}

export function formatDueDate(iso: string | null | undefined): { text: string; overdue: boolean } | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const date = new Date(ts);
  return {
    text: `${MONTHS[date.getMonth()]} ${date.getDate()}`,
    overdue: ts < Date.now(),
  };
}
