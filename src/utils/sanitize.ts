/**
 * Safe HTML insertion following Modern Web Guidance:
 * Uses the native Sanitizer API (`Element.setHTML`) when available,
 * and lazily code-splits DOMPurify only as a fallback when unsupported.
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
    return;
  }

  const DOMPurify = await loadDOMPurify();
  el.innerHTML = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [...ALLOWED_ELEMENTS, '#text'],
    ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
    ALLOW_ARIA_ATTR: false,
    KEEP_CONTENT: false,
  });
}
