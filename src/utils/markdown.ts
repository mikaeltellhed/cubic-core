import { marked } from 'marked';
export {
  getIssueTaskStats,
  parseTaskStats,
  toggleTaskInMarkdown,
  type TaskListStats,
} from './tasks';

export function slugifyHeading(raw: string): string {
  const plain = raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/<[^>]+>/g, '')
    .trim()
    .toLowerCase();
  const slug = plain.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'section';
}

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

  // Allow safe <details>/<summary> collapsibles while escaping all other raw HTML
  renderer.html = function ({ text }) {
    const escaped = escapeHtml(text);
    return escaped
      .replace(/&lt;details(\s+open)?\s*&gt;/gi, (_, openAttr) =>
        openAttr ? '<details open>' : '<details>'
      )
      .replace(/&lt;\/details\s*&gt;/gi, '</details>')
      .replace(/&lt;summary\s*&gt;/gi, '<summary>')
      .replace(/&lt;\/summary\s*&gt;/gi, '</summary>');
  };

  renderer.heading = function ({ tokens, depth }) {
    const html = this.parser.parseInline(tokens);
    const id = escapeHtml(slugifyHeading(html));
    return `<h${depth} id="${id}" class="scroll-mt-5">${html}</h${depth}>\n`;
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

  // Turn standalone #123 issue/PR references into clickable links while strictly skipping
  // inside HTML tags, <pre>, <code>, and existing <a> elements.
  return linkifyIssueRefsSafe(rawHtml, repoFullName);
}

function linkifyIssueRefsSafe(html: string, repoFullName: string | null): string {
  const safeRepo = repoFullName ? escapeHtml(repoFullName) : null;
  const parts = html.split(/(<[^>]+>)/g);
  let skipDepth = 0;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (part.startsWith('<')) {
      const openMatch = part.match(/^<(code|pre|a)\b/i);
      if (openMatch && !/\/>$/.test(part)) {
        skipDepth += 1;
      } else if (/^<\/(code|pre|a)\s*>/i.test(part)) {
        skipDepth = Math.max(0, skipDepth - 1);
      }
      continue;
    }
    if (skipDepth > 0) continue;

    parts[i] = safeRepo
      ? part.replace(
          /(^|[\s(])#(\d+)\b/g,
          `$1<a href="https://github.com/${safeRepo}/issues/$2" target="_blank" rel="noopener noreferrer" class="md-issue-ref" data-issue-ref="$2">#$2</a>`
        )
      : part.replace(
          /(^|[\s(])#(\d+)\b/g,
          '$1<a href="#issue-$2" class="md-issue-ref" data-issue-ref="$2">#$2</a>'
        );
  }

  return parts.join('');
}
