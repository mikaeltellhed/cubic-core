import { marked } from 'marked';

export interface TaskListStats {
  completed: number;
  total: number;
}

const TASK_LINE_REGEX = /^(\s*[-*+]\s+\[)([ xX])(\]\s+.*)$/gm;

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Count GitHub-style markdown task list items (`- [ ]` / `- [x]`) */
export function parseTaskStats(markdown: string): TaskListStats {
  if (!markdown) return { completed: 0, total: 0 };
  let total = 0;
  let completed = 0;
  const regex = new RegExp(TASK_LINE_REGEX.source, 'gm');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    total += 1;
    if (match[2].toLowerCase() === 'x') {
      completed += 1;
    }
  }
  return { completed, total };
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

/** Render GitHub-Flavored Markdown to HTML string with interactive task indices and #123 issue links */
export function renderMarkdownToHtml(markdown: string): string {
  if (!markdown.trim()) return '';

  let taskIdx = 0;
  const renderer = new marked.Renderer();

  // Disable raw HTML passthrough in untrusted issue/comment Markdown to prevent UI spoofing
  renderer.html = function ({ text }) {
    return escapeHtml(text);
  };

  renderer.listitem = function (item) {
    const body = this.parser.parse(item.tokens);
    if (item.task) {
      const idx = taskIdx++;
      const checkedAttr = item.checked ? ' checked' : '';
      return `<li class="md-task-item"><input type="checkbox" class="md-task-checkbox" data-task-index="${idx}"${checkedAttr} /><span>${body.replace(/^<p>|<\/p>\n?$/g, '')}</span></li>\n`;
    }
    return `<li>${body}</li>\n`;
  };

  renderer.link = function ({ href, title, tokens }) {
    const text = this.parser.parseInline(tokens);
    const safeHref = href && /^(https?:|mailto:|#)/i.test(href) ? escapeHtml(href) : '#';
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return `<a href="${safeHref}"${titleAttr} target="_blank" rel="noopener noreferrer">${text}</a>`;
  };

  renderer.image = function ({ href, title, text }) {
    if (!href || !/^https:\/\//i.test(href)) {
      return escapeHtml(text || '');
    }
    const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
    return `<img src="${escapeHtml(href)}" alt="${escapeHtml(text || '')}"${titleAttr} />`;
  };

  const rawHtml = marked.parse(markdown, {
    gfm: true,
    breaks: true,
    renderer,
  }) as string;

  // Turn standalone #123 issue references (outside tags/code) into clickable spans
  return rawHtml.replace(/(^|[\s(])#(\d+)\b/g, '$1<a href="#issue-$2" class="md-issue-ref" data-issue-ref="$2">#$2</a>');
}
