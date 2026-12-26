/**
 * Safe HTML insertion following Modern Web Guidance:
 * Uses the native Sanitizer API (`Element.setHTML`) when available,
 * and lazily code-splits DOMPurify only as a fallback when unsupported,
 * followed by a strict DOM hardening pass preventing Markdown UI spoofing.
 */

let domPurifyPromise: Promise<typeof import('dompurify').default> | null = null;

function loadDOMPurify() {
  domPurifyPromise ??= import('dompurify').then((mod) => mod.default ?? (mod as unknown as typeof import('dompurify').default));
  return domPurifyPromise;
}

const ALLOWED_ELEMENTS = [
  'p',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'strong',
  'b',
  'em',
  'i',
  'del',
  's',
  'a',
  'img',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'input',
  'span',
  'div',
  'details',
  'summary',
  'kbd',
  'sup',
  'sub',
];

const ALLOWED_ATTRIBUTES = [
  'href',
  'title',
  'src',
  'alt',
  'class',
  'type',
  'checked',
  'disabled',
  'target',
  'rel',
  'open',
  'align',
  'data-task-index',
  'data-issue-ref',
];

const ALLOWED_CLASSES = new Set(['md-task-item', 'md-task-checkbox', 'md-issue-ref']);

/**
 * Post-sanitization DOM hardening pass:
 * - Restricts CSS classes to Cubic's own Markdown hooks + safe code language tags
 * - Removes any non-task <input> controls so issue content cannot spoof app UI
 * - Enforces safe link protocols and rel="noopener noreferrer"
 */
function hardenSanitizedTree(root: HTMLElement): void {
  root.querySelectorAll('*').forEach((node) => {
    const tag = node.tagName.toLowerCase();

    // Strip arbitrary classes (prevents Tailwind/CSS overlay spoofing)
    if (node.hasAttribute('class')) {
      const kept = (node.getAttribute('class') ?? '')
        .split(/\s+/)
        .filter((cls) => ALLOWED_CLASSES.has(cls) || (tag === 'code' && /^language-[a-z0-9_+-]+$/i.test(cls)));
      if (kept.length > 0) {
        node.setAttribute('class', kept.join(' '));
      } else {
        node.removeAttribute('class');
      }
    }

    // Only allow task-list checkboxes emitted inside <li class="md-task-item">
    if (tag === 'input') {
      const parentIsTaskItem = node.parentElement?.matches('li.md-task-item') ?? false;
      const isValidTaskCheckbox =
        parentIsTaskItem &&
        node.getAttribute('type') === 'checkbox' &&
        node.classList.contains('md-task-checkbox') &&
        /^\d+$/.test(node.getAttribute('data-task-index') ?? '');
      if (!isValidTaskCheckbox) {
        node.remove();
        return;
      }
    } else if (node.hasAttribute('data-task-index')) {
      node.removeAttribute('data-task-index');
    }

    if (tag === 'a') {
      const href = node.getAttribute('href') ?? '';
      if (!/^(https?:|mailto:|#)/i.test(href)) {
        node.setAttribute('href', '#');
      }
      if (node.getAttribute('target') === '_blank') {
        node.setAttribute('rel', 'noopener noreferrer');
      }
      if (node.hasAttribute('data-issue-ref') && !/^\d+$/.test(node.getAttribute('data-issue-ref') ?? '')) {
        node.removeAttribute('data-issue-ref');
      }
    } else if (node.hasAttribute('data-issue-ref')) {
      node.removeAttribute('data-issue-ref');
    }
  });
}

export async function safeSetHTML(el: HTMLElement, html: string): Promise<void> {
  const elWithSetHTML = el as HTMLElement & {
    setHTML?: (input: string, options?: { sanitizer?: { elements: string[]; attributes: string[] } }) => void;
  };

  if (typeof elWithSetHTML.setHTML === 'function') {
    elWithSetHTML.setHTML(html, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRIBUTES,
      },
    });
    hardenSanitizedTree(el);
    return;
  }

  const DOMPurify = await loadDOMPurify();
  el.innerHTML = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [...ALLOWED_ELEMENTS, '#text'],
    ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
    ALLOW_ARIA_ATTR: false,
    KEEP_CONTENT: false,
  });
  hardenSanitizedTree(el);
}
