import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import {renderToStaticMarkup} from "react-dom/server";
import {createMainFixture} from "./helpers/mainStartupFixture.mjs";

const fixture = createMainFixture({sameRealm: true, moduleMocks: {react: React, "react/jsx-runtime": jsx}});
const {AgentMarkdown} = fixture.loadModule("plugins/agent-workbench/AgentMarkdown.tsx");
const reply = text => React.createElement(AgentMarkdown, {text});

test("Agent replies render GFM tables with alignment, inline markup and escaped pipes", () => {
  const html = renderToStaticMarkup(reply([
    "| 想写的感觉 | 成语 | 用法 |",
    "| :--- | :---: | ---: |",
    "| 场面宏伟壮阔 | **气势磅礴** | ~~声势大~~ 山河\\|阵势 |",
  ].join("\n")));
  assert.match(html, /<table><thead><tr>/);
  assert.match(html, /<td style="text-align:center"><strong>气势磅礴<\/strong><\/td>/);
  assert.match(html, /<td style="text-align:right"><del>声势大<\/del> 山河\|阵势<\/td>/);
});

test("Agent task lists are read-only and fenced code preserves markup literally", () => {
  const html = renderToStaticMarkup(reply([
    "## 修订", "", "- [x] 人物", "- [ ] 情节", "", "> 保留 `伏笔`", "", "---", "",
    "```md", "~~示例~~", "|甲|乙|", "|---|---|", "```",
  ].join("\n")));
  assert.match(html, /<h2>修订<\/h2>/);
  const checkboxes = html.match(/<input [^>]+>/g);
  assert.equal(checkboxes.length, 2);
  assert.ok(checkboxes.every(box => box.includes("disabled")));
  assert.match(checkboxes[0], /checked/);
  assert.doesNotMatch(checkboxes[1], /checked/);
  assert.match(html, /<blockquote>[\s\S]*<code>伏笔<\/code>/);
  assert.match(html, /<hr/);
  assert.match(html, /<pre><code class="language-md">~~示例~~/);
  assert.doesNotMatch(html, /<table>|<del>/);
});

test("footnotes stay within their own reply and model output cannot embed external resources or navigation", () => {
  const text = "正文[^1] [链接](https://example.org) ![图片](https://example.org/a.png) <script>bad()</script>\n\n[^1]: 注解";
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, reply(text), reply(text)));
  const ids = Array.from(html.matchAll(/ id="([^"]+)"/g), match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  const targets = Array.from(html.matchAll(/ href="#([^"]+)"/g), match => match[1]);
  assert.equal(new Set(targets).size, 4);
  assert.ok(targets.every(id => ids.includes(id)));
  assert.match(html, /脚注/);
  assert.doesNotMatch(html, /<script|<img|example\.org/);
});
