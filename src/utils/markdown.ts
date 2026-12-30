import { marked } from 'marked';
export {
  getIssueTaskStats,
  parseTaskStats,
  toggleTaskInMarkdown,
  type TaskListStats,
} from './tasks';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Render GitHub-Flavored Markdown to HTML string with interactive task indices and #123 issue/PR links */
export function renderMarkdownToHtml(
  markdown: string,
  options: { repoFullName?: string; defaultBranch?: string } = {}
): string {
  if (!markdown.trim()) return '';

  const repoFullName =
    options.repoFullName && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options.repoFullName)
      ? options.repoFullName
      : null;
  const defaultBranch =
    options.defaultBranch && /^[A-Za-z0-9_./-]+$/.test(options.defaultBranch)
      ? options.defaultBranch
      : 'main';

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
    let resolvedHref = '#';
    if (href) {
      if (/^(https?:|mailto:|#)/i.test(href)) {
        resolvedHref = href;
      } else if (
        repoFullName &&
        !/^[a-z][a-z0-9+.-]*:/i.test(href) &&
        !href.startsWith('//')
      ) {
        const cleaned = href.replace(/^\.?\//, '');
        resolvedHref = `https://github.com/${repoFullName}/blob/${defaultBranch}/${cleaned}`;
      }
    }
    const safeHref = escapeHtml(resolvedHref);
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

  // Turn standalone #123 issue/PR references (outside tags/code) into clickable links
  if (repoFullName) {
    const safeRepo = escapeHtml(repoFullName);
    return rawHtml.replace(
      /(^|[\s(])#(\d+)\b/g,
      `$1<a href="https://github.com/${safeRepo}/issues/$2" target="_blank" rel="noopener noreferrer" class="md-issue-ref" data-issue-ref="$2">#$2</a>`
    );
  }
  return rawHtml.replace(/(^|[\s(])#(\d+)\b/g, '$1<a href="#issue-$2" class="md-issue-ref" data-issue-ref="$2">#$2</a>');
}
