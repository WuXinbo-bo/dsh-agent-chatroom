import assert from 'node:assert/strict';
import test from 'node:test';
import postcss from 'postcss';
import {scopedCss} from '../scoped-css.mjs';

test('overlapping spinner names each resolve to their own scoped keyframes', () => {
  const names=['spin','dsh-multichat-spin','group-work-spin','agent-work-spin','history-spin'];
  const css=names.map((name,i)=>`.loader-${i}{animation:${name} 1s linear infinite}@keyframes ${name}{to{transform:rotate(360deg)}}`).join('');
  const root=postcss.parse(scopedCss(css));
  const frames=new Set();root.walkAtRules('keyframes',rule=>frames.add(rule.params));
  let checked=0;root.walkDecls('animation',decl=>{
    const name=postcss.list.space(decl.value)[0];
    assert.equal(name,`dsh-multichat-${names[checked++]}`);
    assert.ok(frames.has(name),`${name} has a matching definition`);
  });
  assert.equal(checked,names.length);
});

test('multiple animations and functions survive scoping without renaming unrelated tokens', () => {
  const root=postcss.parse(scopedCss('@keyframes spin{to{opacity:1}}@keyframes group-work-spin{to{opacity:0}}.loader{animation:spin 1s steps(2, end), group-work-spin var(--spin, 2s) linear;animation-name:spin, group-work-spin}'));
  const values=[];root.walkDecls(/^animation/,d=>values.push(d.value));
  assert.deepEqual(values,['dsh-multichat-spin 1s steps(2, end), dsh-multichat-group-work-spin var(--spin, 2s) linear','dsh-multichat-spin, dsh-multichat-group-work-spin']);
});
