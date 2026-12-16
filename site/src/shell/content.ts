// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * Page content from markdown files in site/content (SPEC §3.1 items 7, 8). A small,
 * strict subset, so the files stay plain to read and edit:
 *
 * - `# Title`, then a paragraph: the section's heading and introduction.
 * - `### Heading`, paragraphs, and `- ` list items (continued on lines indented by two
 *   spaces); `<!-- column -->` starts the next column. Other `<!-- -->` comments are
 *   dropped.
 * - Inline: `code`, **bold**, [text](https://…), and {{token}} for a value the page
 *   supplies, such as a rate from the rate file. A line holding only {{block:name}} is
 *   replaced by a block of markup the page supplies, such as a generated table.
 *
 * An unknown token or block, or a link that is not http(s), throws: content cannot
 * quietly show a stale or missing figure. Nothing here knows what the content says.
 */
import { esc } from './dom.ts';

export type ContentContext = { tokens: Readonly<Record<string, string>>; blocks?: Readonly<Record<string, string>> };
export type Content = { title: string; intro: string; columns: string[] };

const COLUMN = /<!--\s*column\s*-->/;

function inline(text: string, ctx: ContentContext): string {
  let out = esc(text).replace(/\{\{([\w.@*/-]+)\}\}/g, (_, k: string) => {
    const v = ctx.tokens[k];
    if (v === undefined) throw new Error(`content: unknown token {{${k}}}`);
    return esc(v);
  });
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t: string, href: string) => {
    if (!/^https?:\/\//.test(href)) throw new Error(`content: link to ${href} is not http(s)`);
    return `<a href="${href}">${t}</a>`;
  });
  return out;
}

/** One column's markup. Paragraphs are captions, as on the reference's sheet. */
function blocks(md: string, ctx: ContentContext): string {
  const out: string[] = [];
  let para: string[] = [],
    list: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p class="cap">${inline(para.join(' '), ctx)}</p>`);
    if (list.length) out.push(`<ul>${list.map((li) => `<li>${inline(li, ctx)}</li>`).join('')}</ul>`);
    para = [];
    list = [];
  };
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flush();
      continue;
    }
    const block = /^\{\{block:([\w-]+)\}\}$/.exec(line.trim());
    if (block) {
      flush();
      const b = ctx.blocks?.[block[1] as string];
      if (b === undefined) throw new Error(`content: unknown block ${block[1]}`);
      out.push(b);
      continue;
    }
    const h = /^###\s+(.+)$/.exec(line);
    if (h) {
      flush();
      out.push(`<h3>${inline(h[1] as string, ctx)}</h3>`);
      continue;
    }
    if (line.startsWith('- ')) {
      if (para.length) flush();
      list.push(line.slice(2));
      continue;
    }
    if (line.startsWith('  ') && list.length) {
      list[list.length - 1] += ' ' + line.trim();
      continue;
    }
    if (list.length) flush();
    para.push(line.trim());
  }
  flush();
  return out.join('\n');
}

/** Renders a content file: its title, introduction and columns. */
export function renderContent(md: string, ctx: ContentContext): Content {
  const parts = md.split(COLUMN).map((p) => p.replace(/<!--[\s\S]*?-->/g, ''));
  const first = parts[0] ?? '';
  const m = /^\s*#\s+(.+)\n+((?:(?!\s*\n)(?!#).+\n?)+)/.exec(first);
  if (!m) throw new Error('content: expected "# Title" then an introduction paragraph');
  const title = (m[1] as string).trim();
  const intro = inline((m[2] as string).trim().replace(/\s*\n\s*/g, ' '), ctx);
  parts[0] = first.slice((m.index ?? 0) + m[0].length);
  return { title, intro, columns: parts.map((p) => blocks(p, ctx)) };
}

/** A content section in the reference's layout: heading, introduction, columns. */
export function contentSection(id: string, c: Content): string {
  return `
  <section id="${id}">
    <div class="sec-head">
      <h2>${esc(c.title)}</h2>
      <p>${c.intro}</p>
    </div>
    <div class="sheet">${c.columns.map((col) => `<div class="col">${col}</div>`).join('')}</div>
  </section>`;
}
