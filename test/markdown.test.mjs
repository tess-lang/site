import test from "node:test";
import assert from "node:assert/strict";
import { renderMarkdown } from "../build/render-markdown.mjs";

test("headings, duplicate slugs, code fences, inline HTML, and external links", () => {
  const md = [
    "# Hello World",
    "## Hello World",
    "## Hello World",
    "",
    "```tess",
    "x = 1 + 2",
    "```",
    "",
    "Use **bold**, *italics*, `code`, <kbd>Ctrl</kbd>, and [Tess](https://example.com).",
    "",
  ].join("\n");

  const { html } = renderMarkdown(md);
  assert.match(html, /<h1 id="hello-world">Hello World<\/h1>\n/);
  assert.match(html, /<h2 id="hello-world-1">Hello World<\/h2>\n/);
  assert.match(html, /<h2 id="hello-world-2">Hello World<\/h2>\n/);
  assert.match(html, /<pre class="doc-code"><code data-lang="tess">x = 1 \+ 2<\/code><\/pre>\n/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italics<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<kbd>Ctrl<\/kbd>/);
  assert.match(html, /href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer"/);
});

test("GFM tables and nested lists", () => {
  const md = "| A | B |\n|:---|---:|\n| 1 | 2 |\n\n- top\n  - nested\n";
  const { html } = renderMarkdown(md);
  assert.match(html, /<div class="doc-table-wrap"><table class="doc-table">/);
  assert.match(html, /<th style="text-align:left">A<\/th>/);
  assert.match(html, /<th style="text-align:right">B<\/th>/);
  assert.match(html, /<ul>\n<li>top\n<ul>\n<li>nested<\/li>\n<\/ul>\n<\/li>\n<\/ul>\n/);
});

test("TOC generation skips code fences and shares slug deduplication", () => {
  const md = [
    "# Title",
    "## Table of Contents",
    "## Section",
    "### Section",
    "```bash",
    "## Fake Heading In Code",
    "```",
    "## Section",
    "",
  ].join("\n");

  const { toc } = renderMarkdown(md, { tocDepth: 3 });
  assert.match(toc, /href="#table-of-contents"/);
  assert.doesNotMatch(toc, /Fake Heading/);
  assert.match(toc, /href="#section"/);
  assert.match(toc, /href="#section-1"/);
  assert.match(toc, /href="#section-2"/);
  assert.match(toc, /toc-h3/);
});

test("nested lists with indented blockquotes, fences, noplay, and lazy continuations", () => {
  const md = [
    "* Outer",
    "    - Indented block:",
    "        ```",
    "        f.",
    "            g y",
    "",
    "            g x",
    "        ```",
    "        is equivalent to",
    "        ```tess noplay",
    "        f (do g y; g x)",
    "        ```",
    "    - Quoted block:",
    "        > ```",
    "        > f.",
    "        >     g y",
    "        > ```",
    "        > explanation",
    "    - Lazy wrap;",
    "    wrapped at marker indent",
    "",
  ].join("\n");

  const { html } = renderMarkdown(md);
  assert.match(html, /<pre class="doc-code"><code>f\.\n    g y\n\n    g x<\/code><\/pre>/);
  assert.match(html, /<pre class="doc-code"><code data-lang="tess" data-noplay="true">f \(do g y; g x\)<\/code><\/pre>/);
  assert.match(html, /<blockquote>\n<pre class="doc-code"><code>f\.\n    g y<\/code><\/pre>\n<p>explanation<\/p>\n<\/blockquote>/);
  assert.match(html, /Lazy wrap;\nwrapped at marker indent/);
});

test("code fence title metadata", () => {
  const md = [
    "```tess title=sum_slice.tess",
    "x = 1",
    "```",
    "",
    '```bash title="quick start" noplay',
    "echo hi",
    "```",
    "",
  ].join("\n");

  const { html } = renderMarkdown(md);
  assert.match(html, /<pre class="doc-code"><code data-lang="tess" data-title="sum_slice\.tess">x = 1<\/code><\/pre>\n/);
  assert.match(html, /<pre class="doc-code"><code data-lang="bash" data-title="quick start" data-noplay="true">echo hi<\/code><\/pre>\n/);
});

test("code fence output/preview metadata", () => {
  const md = [
    "```tess title=demo.tess output",
    "x = 1",
    "```",
    "",
    "```tess title=wave.tess preview",
    "y = 2",
    "```",
    "",
    "```tess noplay output",
    "z = 3",
    "```",
    "",
  ].join("\n");

  const { html } = renderMarkdown(md);
  assert.match(html, /<pre class="doc-code"><code data-lang="tess" data-title="demo\.tess" data-preview="true">x = 1<\/code><\/pre>\n/);
  assert.match(html, /<pre class="doc-code"><code data-lang="tess" data-title="wave\.tess" data-preview="true">y = 2<\/code><\/pre>\n/);
  assert.match(html, /<pre class="doc-code"><code data-lang="tess" data-noplay="true">z = 3<\/code><\/pre>\n/);
});
