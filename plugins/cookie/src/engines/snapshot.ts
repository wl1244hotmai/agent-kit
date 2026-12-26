import { JSDOM, VirtualConsole } from 'jsdom';

export class InvalidSelector extends Error {
  constructor() {
    super('Invalid CSS selector');
    this.name = 'InvalidSelector';
  }
}

function clean(node: Element | null, limit: number): string {
  return (node?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function isWebUrl(url: URL): boolean {
  return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
}

export function snapshot(url: URL, html: string, fields: Record<string, string> = {}) {
  if (!isWebUrl(url)) throw new Error('Invalid page URL');
  // Leave scripts and subresource loading off. Never log untrusted CSS or page errors to stdio.
  const dom = new JSDOM(html, { url: url.href, virtualConsole: new VirtualConsole() });
  try {
    const doc = dom.window.document;
    const base = URL.parse(doc.querySelector('base[href]')?.getAttribute('href') ?? '', url) ?? url;
    for (const node of doc.querySelectorAll(
      'script,style,noscript,template,iframe,input,textarea,select,[hidden],[aria-hidden="true"]',
    )) node.remove();
    for (const block of doc.querySelectorAll('p,div,section,article,li,h1,h2,h3,h4,h5,h6,td,th,br')) {
      block.prepend(' ');
      block.append(' ');
    }

    const links: { text: string; url: string }[] = [];
    for (const anchor of doc.querySelectorAll('a[href]')) {
      const href = URL.parse(anchor.getAttribute('href')!, base);
      if (!href || !isWebUrl(href) || href.href.length > 2048) continue;
      links.push({ text: clean(anchor, 300), url: href.href });
      if (links.length === 30) break;
    }

    const values = Object.fromEntries(Object.entries(fields).map(([key, selector]) => {
      if (!selector.trim()) throw new InvalidSelector();
      try {
        const nodes = Array.from(doc.querySelectorAll(selector)).slice(0, 10);
        return [key, nodes.map(node => clean(node, 300))] as const;
      } catch {
        throw new InvalidSelector();
      }
    }));

    return {
      url: url.href, title: clean(doc.querySelector('head title'), 300),
      text: clean(doc.body, 12_000), links, fields: values,
    };
  } finally {
    dom.window.close();
  }
}
