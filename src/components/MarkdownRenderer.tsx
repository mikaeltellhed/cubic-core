import React, { useEffect, useRef } from 'react';
import { renderMarkdownToHtml } from '../utils/markdown';
import { safeSetHTML } from '../utils/sanitize';

interface MarkdownRendererProps {
  markdown: string;
  repoFullName?: string;
  defaultBranch?: string;
  onToggleTask?: (taskIndex: number) => void;
  onClickIssueRef?: (issueNumber: number) => void;
  className?: string;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({
  markdown,
  repoFullName,
  defaultBranch,
  onToggleTask,
  onClickIssueRef,
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let cancelled = false;
    const html = renderMarkdownToHtml(markdown, { repoFullName, defaultBranch });
    void safeSetHTML(el, html).then(() => {
      if (cancelled) return;
      // Disable checkboxes only if no toggle callback was provided
      if (!onToggleTask) {
        el.querySelectorAll<HTMLInputElement>('input.md-task-checkbox').forEach((cb) => {
          cb.disabled = true;
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [markdown, repoFullName, defaultBranch, onToggleTask]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.matches('input.md-task-checkbox') && onToggleTask) {
      e.stopPropagation();
      const idx = Number(target.getAttribute('data-task-index'));
      if (!Number.isNaN(idx)) {
        onToggleTask(idx);
      }
      return;
    }

    const refLink = target.closest<HTMLAnchorElement>('a.md-issue-ref');
    if (refLink && onClickIssueRef && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const num = Number(refLink.getAttribute('data-issue-ref'));
      if (!Number.isNaN(num)) {
        onClickIssueRef(num);
      }
    }
  };

  return <div ref={containerRef} onClick={handleClick} className={`cubic-prose ${className}`} />;
};
