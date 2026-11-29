import assert from 'node:assert/strict';
import React from 'react';
import Markdown from 'react-markdown';
import { renderToStaticMarkup } from 'react-dom/server';
import { normalizeStrongMarkdown } from '../src/markdownPresentation';

for(const raw of ['**推荐节点： **远离山（L2，权重3.71）。 **优先级： **低。','** 推荐节点：**远离山（L2，权重3.71）。 ** 优先级： **低。','**推荐节点：**远离山（L2，权重3.71）。 **优先级：**低。']){
  const fixed=normalizeStrongMarkdown(raw);
  const html=renderToStaticMarkup(<Markdown>{fixed}</Markdown>);
  assert.ok(html.includes('<strong>推荐节点：</strong>'));
  assert.ok(html.includes('<strong>优先级：</strong>'));
  assert.ok(!html.includes('**'));
  assert.ok(html.includes('远离山（L2，权重3.71）'));
  assert.equal(normalizeStrongMarkdown(fixed),fixed);
}
const code='`** a **`\n\n```text\n** b **\n```';
assert.equal(normalizeStrongMarkdown(code),code);
console.log('PASS: malformed bold, Chinese labels, original values, code preservation, idempotence; model calls: 0');
