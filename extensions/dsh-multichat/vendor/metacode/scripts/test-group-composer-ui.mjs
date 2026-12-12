import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fitGroupComposerField } from '../src/collaboration/composerSizing.ts';
import { createTestSsrServer } from './helpers/viteSsr.mjs';

// Layout measurements exercise both growth and shrink, without focus/selection APIs.
const previousStyle = globalThis.getComputedStyle;
globalThis.getComputedStyle = () => ({ minHeight: '32px', maxHeight: '176px', borderTopWidth: '0px', borderBottomWidth: '0px' });
try {
  const field = { style: {}, scrollHeight: 32, value: 'draft', selectionStart: 2, selectionEnd: 2 };
  fitGroupComposerField(field); assert.equal(field.style.height, '32px');
  field.scrollHeight = 128; fitGroupComposerField(field); assert.equal(field.style.height, '128px');
  field.scrollHeight = 800; fitGroupComposerField(field); assert.equal(field.style.height, '176px'); assert.equal(field.style.overflowY, 'auto');
  field.scrollHeight = 24; fitGroupComposerField(field); assert.equal(field.style.height, '32px'); assert.equal(field.style.overflowY, 'hidden');
  assert.equal(field.value, 'draft'); assert.equal(field.selectionStart, 2); assert.equal(field.selectionEnd, 2);
  field.scrollHeight = 160; fitGroupComposerField(field); assert.equal(field.style.height, '160px', 'restored/wrapped drafts are measured, not counted by newlines');
  globalThis.getComputedStyle = () => ({ minHeight: '32px', maxHeight: '96px', borderTopWidth: '1px', borderBottomWidth: '1px' });
  fitGroupComposerField(field); assert.equal(field.style.height, '96px', 'viewport-dependent cap is remeasured');
} finally { if (previousStyle) globalThis.getComputedStyle = previousStyle; else delete globalThis.getComputedStyle; }

const vite = await createTestSsrServer();
let TaskGroupComposer, emptyGroupDraft;
try {
  ({ TaskGroupComposer, emptyGroupDraft } = await vite.ssrLoadModule('/src/collaboration/TaskGroupComposer.tsx'));
} finally { await vite.close(); }
globalThis.React = React;
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const snapshot = { taskContextId: 'room', sessions: ['a', 'b'].map(id => ({ id, engine: 'codex', status: 'completed' })), participants: [{ sessionId: 'a', label: '1号' }, { sessionId: 'b', label: '2号' }], instructions: [], decisions: [] };
const draft = { ...emptyGroupDraft(), selected: ['b'], text: '@1号 检查一下' };
const composer = changes => render(TaskGroupComposer, { draft: { ...draft, ...changes }, snapshot, providers: [], busy: false, onUpdate() {}, onSend() {}, onReferenceFile() {} });
const html = composer({});
assert.match(html, /rows="1"/); assert.match(html, /收件人：1号/);
assert.doesNotMatch(html, /收件人：2号/);
assert.match(html, /aria-label="提及所有人"/); assert.match(html, /aria-label="提及 1号"/);
assert.doesNotMatch(html, /aria-pressed=/, 'mention buttons are not routing or filtering toggles');
const settings = html.match(/<details[^>]*group-send-settings[\s\S]*?<\/details>/)?.[0];
assert.ok(settings); assert.match(settings, /aria-label="应答方式"/); assert.doesNotMatch(settings, /<details[^>]* open/);
assert.match(html.replace(settings, ''), /aria-label="消息可见范围"/, 'visibility is never hidden inside settings');
assert.match(composer({ text: '', recipients: null }), /收件人：所有人/);
assert.match(composer({ visibility: 'private', recipients: ['a'] }), /data-visibility="private"[\s\S]*私发给 1号/);
assert.match(composer({ responsePolicy: 'each' }), /aria-label="发送设置 · 各自回答"/);
assert.match(composer({ teamMode: 'deliver' }), /aria-label="发送设置 · 协作交付"/);
assert.match(composer({ teamMode: 'note' }), /全组可见 · 无需回复/);
assert.match(composer({ mode: 'steer' }), /立即引导/);
const css = await fs.readFile(new URL('../src/design/group-composer.css', import.meta.url), 'utf8');
assert.match(css, /@container group-composer \(max-width: 520px\)/);
assert.match(css, /@media \(hover: none\)/);
assert.match(css, /font-size: 15px; line-height: 24px/);
assert.doesNotMatch(css, /group-entry|group-member|sidebar|topbar|markdown-body/, 'all new styles remain limited to the composer');
assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|linear-gradient|backdrop-filter/i, 'comfort treatment reuses light/dark tokens without decorative effects');
const source = await fs.readFile(new URL('../src/collaboration/TaskGroupComposer.tsx', import.meta.url), 'utf8');
assert.match(source, /\[draft\.text, draft\.intent\]/); assert.match(source, /ResizeObserver\(widthChanged\)/);
assert.match(source, /observer\?\.disconnect\(\)/); assert.match(source, /isComposing/);
console.log('Group composer: adaptive sizing, visibility/recipient isolation, settings summaries, responsive/theme boundaries and composer-only scope passed');
