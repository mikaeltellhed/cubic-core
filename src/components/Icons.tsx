import React from 'react';
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';
import type { GitHubUser, LinkedPullRequest, PriorityLevel, StatusIconKind } from '../types/github';

export const CubicLogo: React.FC<{ size?: number; className?: string }> = ({ size = 20, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 64 64"
    fill="none"
    className={`shrink-0 ${className}`}
    aria-hidden="true"
  >
    {/* Bottom-right checkmark wing */}
    <path
      d="M 31.30 46.43 L 32.00 46.03 L 53.20 33.79 A 1.8 1.8 0 0 1 55.90 35.35 L 55.90 43.14 A 4.6 4.6 0 0 1 53.60 47.13 L 34.30 58.27 A 4.6 4.6 0 0 1 32.00 58.89 L 31.30 58.09 Z"
      fill="var(--logo-right, #6566ce)"
    />
    {/* Left L-face forming the C spine & checkmark left arm */}
    <path
      d="M 8.71 18.56 A 4.6 4.6 0 0 0 8.10 20.86 L 8.10 43.14 A 4.6 4.6 0 0 0 10.40 47.13 L 29.70 58.27 A 4.6 4.6 0 0 0 32.00 58.89 L 32.00 46.03 L 22.05 40.29 A 4.4 4.4 0 0 1 19.85 36.48 L 19.85 24.08 L 9.81 18.16 Z"
      fill="var(--logo-left, #8f93fb)"
    />
    {/* Top isometric diamond face */}
    <path
      d="M 8.71 18.56 A 4.6 4.6 0 0 1 10.40 16.87 L 29.70 5.73 A 4.6 4.6 0 0 1 34.30 5.73 L 53.50 16.81 A 1.6 1.6 0 0 1 53.50 19.59 L 33.90 30.90 A 3.8 3.8 0 0 1 30.10 30.90 Z"
      fill="var(--logo-top, #c0c3fc)"
    />
  </svg>
);

export const StatusIcon: React.FC<{ status: StatusIconKind; size?: number; className?: string }> =
  React.memo(({ status, size = 14, className = '' }) => {
    switch (status) {
      case 'open':
        return (
          <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="Open">
            <circle cx="8" cy="8" r="5.8" stroke="#22c55e" strokeWidth="1.5" />
            <circle cx="8" cy="8" r="2" fill="#22c55e" />
          </svg>
        );
      case 'triage':
        return (
          <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="Triage">
            <circle cx="8" cy="8" r="6" stroke="var(--status-triage)" strokeWidth="1.4" strokeDasharray="2.2 2" />
            <circle cx="8" cy="8" r="2.2" fill="var(--status-triage)" />
          </svg>
        );
      case 'backlog':
        return (
          <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="Backlog">
            <circle cx="8" cy="8" r="5.8" stroke="var(--status-backlog)" strokeWidth="1.4" strokeDasharray="2.3 2.2" />
          </svg>
        );
      case 'todo':
        return (
          <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="Todo">
            <circle cx="8" cy="8" r="5.8" stroke="var(--status-todo)" strokeWidth="1.5" />
          </svg>
        );
      case 'in_progress':
        return (
          <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="In Progress">
            <circle cx="8" cy="8" r="5.8" stroke="var(--status-progress)" strokeWidth="1.5" />
            <path d="M8 4.2A3.8 3.8 0 0 1 8 11.8Z" fill="var(--status-progress)" />
          </svg>
        );
      case 'in_review':
        return (
          <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="In Review">
            <circle cx="8" cy="8" r="5.8" stroke="var(--status-review)" strokeWidth="1.5" />
            <path d="M8 4.2A3.8 3.8 0 1 1 4.2 8H8V4.2Z" fill="var(--status-review)" />
          </svg>
        );
      case 'done':
        return (
          <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="Done">
            <circle cx="8" cy="8" r="6.3" fill="var(--status-done)" />
            <path d="M5.2 8.2L7.1 10.1L11 6.1" stroke="white" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        );
      case 'canceled':
        return (
          <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="Canceled">
            <circle cx="8" cy="8" r="6.1" fill="var(--status-canceled)" fillOpacity="0.24" stroke="var(--status-canceled)" strokeWidth="1.3" />
            <path d="M5.7 5.7L10.3 10.3M10.3 5.7L5.7 10.3" stroke="var(--status-canceled)" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        );
    }
  });

export const PriorityIcon: React.FC<{ priority: PriorityLevel; size?: number; className?: string }> =
  React.memo(({ priority, size = 14, className = '' }) => {
    if (priority === 1) {
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="Urgent priority">
          <rect x="2" y="2" width="12" height="12" rx="2.6" fill="#e5484d" />
          <path d="M8 4.8V8.8" stroke="white" strokeWidth="1.7" strokeLinecap="round" />
          <circle cx="8" cy="11.3" r="0.95" fill="white" />
        </svg>
      );
    }

    if (priority === 0) {
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label="No priority">
          <rect x="2.2" y="7.4" width="2.4" height="1.3" rx="0.5" fill="var(--text-faint)" />
          <rect x="6.8" y="7.4" width="2.4" height="1.3" rx="0.5" fill="var(--text-faint)" />
          <rect x="11.4" y="7.4" width="2.4" height="1.3" rx="0.5" fill="var(--text-faint)" />
        </svg>
      );
    }

    const activeBars = priority === 2 ? 3 : priority === 3 ? 2 : 1;
    const activeColor = priority === 2 ? '#f59e0b' : priority === 3 ? 'var(--text-secondary)' : 'var(--text-muted)';

    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-label={`Priority ${priority}`}>
        <rect x="2.5" y="9.5" width="2.4" height="4" rx="0.7" fill={activeBars >= 1 ? activeColor : 'var(--text-faint)'} />
        <rect x="6.8" y="6.2" width="2.4" height="7.3" rx="0.7" fill={activeBars >= 2 ? activeColor : 'var(--text-faint)'} />
        <rect x="11.1" y="2.8" width="2.4" height="10.7" rx="0.7" fill={activeBars >= 3 ? activeColor : 'var(--text-faint)'} />
      </svg>
    );
  });

function getSizedAvatarUrl(rawUrl: string, size: number): string {
  if (!rawUrl.includes('avatars.githubusercontent.com')) return rawUrl;
  const targetPx = Math.max(40, Math.ceil(size * 2));
  if (/[?&]s=\d+/.test(rawUrl)) return rawUrl;
  return `${rawUrl}${rawUrl.includes('?') ? '&' : '?'}s=${targetPx}`;
}

export const UserAvatar: React.FC<{
  user: Pick<GitHubUser, 'login' | 'avatar_url' | 'name'>;
  size?: number;
  className?: string;
  title?: string;
}> = React.memo(({ user, size = 18, className = '', title }) => {
  const initials = (user.name ?? user.login).slice(0, 2).toUpperCase();
  const resolvedTitle =
    title ?? (user.name ? `${user.name} (@${user.login})` : `@${user.login}`);
  if (user.avatar_url) {
    return (
      <img
        src={getSizedAvatarUrl(user.avatar_url, size)}
        alt={user.login}
        title={resolvedTitle}
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        style={{ width: size, height: size }}
        className={`rounded-full object-cover shrink-0 ring-1 ring-[var(--border-subtle)] ${className}`}
      />
    );
  }
  return (
    <span
      title={resolvedTitle}
      style={{ width: size, height: size, fontSize: Math.max(9, Math.floor(size * 0.48)) }}
      className={`inline-flex items-center justify-center rounded-full shrink-0 bg-[var(--bg-elevated)] text-[var(--text-secondary)] font-medium ring-1 ring-[var(--border-default)] ${className}`}
    >
      {initials}
    </span>
  );
});

export const ProgressRing: React.FC<{
  percent: number;
  size?: number;
  color?: string;
  className?: string;
}> = React.memo(({ percent, size = 14, color = 'var(--accent)', className = '' }) => {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 5.4;
  const c = 2 * Math.PI * r;
  const offset = c - (clamped / 100) * c;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={`shrink-0 ${className}`} aria-hidden="true">
      <circle cx="8" cy="8" r={r} stroke="var(--border-strong)" strokeWidth="1.6" strokeDasharray={clamped === 0 ? '2 2' : undefined} />
      {clamped > 0 && (
        <circle
          cx="8"
          cy="8"
          r={r}
          stroke={color}
          strokeWidth="1.7"
          strokeDasharray={c}
          strokeDashoffset={offset}
          strokeLinecap="round"
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
});

export const SubIssueProgressPill: React.FC<{
  completed: number;
  total: number;
  variant?: 'pill' | 'inline';
  expanded?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  className?: string;
}> = React.memo(({ completed, total, variant = 'pill', expanded, onClick, className = '' }) => {
  const percent = total > 0 ? Math.round((completed / total) * 100) : 0;
  const label = `${completed} of ${total} sub-issues completed`;

  if (variant === 'inline') {
    return (
      <span
        title={label}
        className={`inline-flex items-center gap-1.5 text-[12px] text-[var(--text-muted)] tabular-nums ${className}`}
      >
        <ProgressRing percent={percent} size={13} color="var(--accent)" />
        <span>
          {completed}/{total}
        </span>
      </span>
    );
  }

  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag
      {...(onClick ? { type: 'button' as const, onClick, 'aria-expanded': expanded } : {})}
      title={onClick ? `${label} — click to ${expanded ? 'collapse' : 'expand'} sub-issues` : label}
      className={`inline-flex items-center gap-1.5 h-[23px] px-2 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[11.5px] text-[var(--text-secondary)] tabular-nums ${
        onClick ? 'hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer' : ''
      } ${className}`}
    >
      <ProgressRing percent={percent} size={13} color="var(--accent)" />
      <span>
        {completed}/{total}
      </span>
    </Tag>
  );
});

const PROJECT_ACCENT_COLORS = [
  '#5e6ad2',
  '#d97706',
  '#e11d48',
  '#0891b2',
  '#16a34a',
  '#9333ea',
];

export function getProjectAccentColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return PROJECT_ACCENT_COLORS[Math.abs(hash) % PROJECT_ACCENT_COLORS.length];
}

export const PullRequestIcon: React.FC<{
  state: LinkedPullRequest['state'];
  isDraft?: boolean;
  size?: number;
  className?: string;
}> = ({ state, isDraft, size = 13, className = '' }) => {
  if (state === 'merged') {
    return <GitMerge size={size} className={`shrink-0 text-[#8b5cf6] ${className}`} aria-hidden="true" />;
  }
  if (state === 'closed') {
    return <GitPullRequestClosed size={size} className={`shrink-0 text-[var(--danger)] ${className}`} aria-hidden="true" />;
  }
  if (isDraft) {
    return <GitPullRequestDraft size={size} className={`shrink-0 text-[var(--text-muted)] ${className}`} aria-hidden="true" />;
  }
  return <GitPullRequest size={size} className={`shrink-0 text-[var(--success)] ${className}`} aria-hidden="true" />;
};

export const ProjectCubeIcon: React.FC<{
  size?: number;
  color?: string;
  className?: string;
}> = ({ size = 14, color = 'currentColor', className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 16 16"
    fill="none"
    className={`shrink-0 ${className}`}
    aria-hidden="true"
  >
    <path
      d="M8 1.9L13.4 4.95V11.05L8 14.1L2.6 11.05V4.95L8 1.9Z"
      stroke={color}
      strokeWidth="1.35"
      strokeLinejoin="round"
    />
    <path d="M8 8.05L13.2 5.1" stroke={color} strokeWidth="1.25" strokeLinecap="round" />
    <path d="M8 8.05L2.8 5.1" stroke={color} strokeWidth="1.25" strokeLinecap="round" />
    <path d="M8 8.05V13.9" stroke={color} strokeWidth="1.25" strokeLinecap="round" />
  </svg>
);

export const SubIssueBranchLine: React.FC<{ isLast?: boolean }> = ({ isLast = true }) => (
  <svg
    width="18"
    height="42"
    viewBox="0 0 18 42"
    fill="none"
    className="shrink-0 -ml-1 mr-0.5 text-[var(--border-default)]"
    aria-hidden="true"
  >
    {/* Vertical line from top to bend (or full height if siblings follow) */}
    <path
      d={isLast ? 'M7 0V17.5C7 20 8.5 21.5 11 21.5H16' : 'M7 0V42M7 17.5C7 20 8.5 21.5 11 21.5H16'}
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
    />
  </svg>
);

export const AvatarStack: React.FC<{ users: GitHubUser[]; size?: number; max?: number }> = ({
  users,
  size = 18,
  max = 3,
}) => {
  if (users.length === 0) return null;
  const shown = users.slice(0, max);
  const extra = users.length - shown.length;
  return (
    <div className="flex items-center -space-x-1.5">
      {shown.map((u) => (
        <UserAvatar key={u.login} user={u} size={size} className="ring-[var(--bg-canvas)]" />
      ))}
      {extra > 0 && (
        <span
          style={{ width: size, height: size, fontSize: 9 }}
          className="inline-flex items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] ring-1 ring-[var(--border-default)] font-medium"
        >
          +{extra}
        </span>
      )}
    </div>
  );
};
