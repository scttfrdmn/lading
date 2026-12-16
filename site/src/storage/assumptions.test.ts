// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/** Rates and assumptions, and the content renderer (#33). */
import { describe, expect, it } from 'vitest';
import { renderContent } from '../shell/content.ts';
import { CONTENT, contentSections, sheetTokens, usd } from './assumptions.ts';
import { rateFile } from './data.ts';

describe('content files', () => {
  it('type no prices: every dollar figure is a token from the rate file (CLAUDE.md rule 2)', () => {
    for (const [name, md] of Object.entries(CONTENT)) expect(md, name).not.toMatch(/\$\s*\d/);
  });
  it('render with every token and block they use', () => {
    const [assumptions, tools] = contentSections();
    expect(assumptions).toContain('<h2>Rates and assumptions</h2>');
    expect(assumptions).toContain('<table id="s3-table">');
    expect(assumptions).toContain('<table id="ec2-table">');
    expect(assumptions).not.toMatch(/\{\{|\}\}/);
    expect(tools).toContain('<h2>Tools the figures assume</h2>');
    // Two columns each, as on the reference's sheet.
    for (const s of [assumptions, tools]) expect(s.match(/<div class="col">/g)?.length).toBe(2);
  });
  it('fill prices from the rate file', () => {
    const t = sheetTokens();
    expect(t['std@1']).toBe(usd(rateFile.s3.std.tiers[0]?.price ?? NaN));
    expect(t['std@3']).toBe(usd(rateFile.s3.std.tiers[2]?.price ?? NaN));
    expect(t['putStd*1000']).toBe(usd((rateFile.s3.putStd.tiers[0]?.price ?? NaN) * 1000));
    expect(t['tier2']).toBe('50 TB');
    expect(t['tier3']).toBe('500 TB');
    // Re-warming: back to Frequent for a month, then two in Infrequent, against Archive Instant.
    expect(t['rewarm']).toBe('$0.036');
    expect(t['ziaOverGir']).toBe('2.5');
  });
});

describe('usd', () => {
  it('writes prices as the sheet does', () => {
    expect(usd(0)).toBe('$0');
    expect(usd(0.023)).toBe('$0.023');
    expect(usd(0.00099)).toBe('$0.00099');
    expect(usd(0.0000004)).toBe('$0.0000004');
    expect(usd(1.8336)).toBe('$1.83');
    expect(usd(30.72)).toBe('$31');
    expect(usd(1351.68)).toBe('$1,352');
  });
});

describe('renderContent', () => {
  const ctx = { tokens: { a: '$1' }, blocks: { t: '<table></table>' } };
  it('reads a title, an introduction, headings, lists, captions, blocks and columns', () => {
    const c = renderContent('<!-- note -->\n# Title\n\nIntro line one\nand two.\n\n### Head\n\n- item {{a}}\n  continued\n- `code` and **bold**\n\n{{block:t}}\n\nA caption.\n<!-- column -->\n### Other\n- [link](https://example.org/)', ctx);
    expect(c.title).toBe('Title');
    expect(c.intro).toBe('Intro line one and two.');
    expect(c.columns).toHaveLength(2);
    expect(c.columns[0]).toBe('<h3>Head</h3>\n<ul><li>item $1 continued</li><li><code>code</code> and <strong>bold</strong></li></ul>\n<table></table>\n<p class="cap">A caption.</p>');
    expect(c.columns[1]).toBe('<h3>Other</h3>\n<ul><li><a href="https://example.org/">link</a></li></ul>');
  });
  it('escapes markup in the text', () => {
    expect(renderContent('# T\n\nx\n\n- <b>1 < 2</b>', ctx).columns[0]).toBe('<ul><li>&lt;b&gt;1 &lt; 2&lt;/b&gt;</li></ul>');
  });
  it('throws on an unknown token or block, or a link that is not http(s)', () => {
    expect(() => renderContent('# T\n\nx {{missing}}', ctx)).toThrow('unknown token {{missing}}');
    expect(() => renderContent('# T\n\nx\n\n{{block:nope}}', ctx)).toThrow('unknown block nope');
    expect(() => renderContent('# T\n\nx\n\n- [a](javascript:alert(1))', ctx)).toThrow('not http(s)');
    expect(() => renderContent('no title', ctx)).toThrow('expected "# Title"');
  });
});
