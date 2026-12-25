import React from 'react';
import type { GitHubUser, PriorityLevel, WorkflowStatus } from '../types/github';

export const CubicLogo: React.FC<{ size?: number; className?: string }> = ({ size = 20, className = '' }) => {
  const uid = React.useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`cb-bg-${uid}`} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#232840" />
          <stop offset="100%" stopColor="#0f111c" />
        </linearGradient>
        <linearGradient id={`cb-top-${uid}`} x1="32" y1="11" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#c7d2fe" />
          <stop offset="100%" stopColor="#6e7bf2" />
        </linearGradient>
        <linearGradient id={`cb-left-${uid}`} x1="14" y1="21" x2="32" y2="53" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#5e6ad2" />
          <stop offset="100%" stopColor="#3730a3" />
        </linearGradient>
        <linearGradient id={`cb-right-${uid}`} x1="50" y1="21" x2="32" y2="53" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#818cf8" />
          <stop offset="100%" stopColor="#4338ca" />
        </linearGradient>
      </defs>
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="15"
        fill={`url(#cb-bg-${uid})`}
        stroke="#818cf8"
        strokeOpacity="0.38"
        strokeWidth="2.2"
      />
      <path d="M32 12L49.5 22L32 32L14.5 22L32 12Z" fill={`url(#cb-top-${uid})`} />
      <path d="M14.5 22L32 32V52L14.5 42V22Z" fill={`url(#cb-left-${uid})`} />
      <path d="M49.5 22L32 32V52L49.5 42V22Z" fill={`url(#cb-right-${uid})`} />
      <path d="M32 20.5L41.8 26.2L32 31.8L22.2 26.2L32 20.5Z" fill="#0d0f18" fillOpacity="0.28" />
      <path
        d="M14.5 22L32 32L49.5 22M32 32V52"
        stroke="#ffffff"
        strokeOpacity="0.48"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M32 12L49.5 22V42L32 52L14.5 42V22L32 12Z"
        stroke="#e0e7ff"
        strokeOpacity="0.4"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
};

export const StatusIcon: React.FC<{ status: WorkflowStatus; size?: number; className?: string }> = ({
  status,
  size = 14,
  className = '',
}) => {
  switch (status) {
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
};

export const PriorityIcon: React.FC<{ priority: PriorityLevel; size?: number; className?: string }> = ({
  priority,
  size = 14,
  className = '',
}) => {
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
};

export const UserAvatar: React.FC<{
  user: Pick<GitHubUser, 'login' | 'avatar_url' | 'name'>;
  size?: number;
  className?: string;
}> = ({ user, size = 18, className = '' }) => {
  const initials = (user.name ?? user.login).slice(0, 2).toUpperCase();
  if (user.avatar_url) {
    return (
      <img
        src={user.avatar_url}
        alt={user.login}
        title={user.name ? `${user.name} (@${user.login})` : `@${user.login}`}
        width={size}
        height={size}
        style={{ width: size, height: size }}
        className={`rounded-full object-cover shrink-0 ring-1 ring-[var(--border-subtle)] ${className}`}
      />
    );
  }
  return (
    <span
      title={`@${user.login}`}
      style={{ width: size, height: size, fontSize: Math.max(9, Math.floor(size * 0.48)) }}
      className={`inline-flex items-center justify-center rounded-full shrink-0 bg-[var(--bg-elevated)] text-[var(--text-secondary)] font-medium ring-1 ring-[var(--border-default)] ${className}`}
    >
      {initials}
    </span>
  );
};

export const ProgressRing: React.FC<{
  percent: number;
  size?: number;
  color?: string;
  className?: string;
}> = ({ percent, size = 14, color = 'var(--accent)', className = '' }) => {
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
};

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
