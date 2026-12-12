import postcss from 'postcss';

/** Scope selectors and animation identifiers without replacing parts of names. */
export function scopedCss(css) {
  const tree = postcss.parse(css), keyframes = new Map();
  tree.walkAtRules(/keyframes$/, rule => {
    const name = rule.params;
    rule.params = `dsh-multichat-${name}`;
    keyframes.set(name, rule.params);
  });
  tree.walkDecls(/^(?:-webkit-)?animation(?:-name)?$/, decl => {
    // Rewrite original tokens once: spin is not the suffix of group-work-spin.
    decl.value = postcss.list.comma(decl.value).map(animation =>
      postcss.list.space(animation).map(token => keyframes.get(token) || token).join(' ')
    ).join(', ');
  });
  tree.walkRules(rule => {
    if (rule.parent?.type === 'atrule' && /keyframes$/.test(rule.parent.name)) return;
    rule.selectors = rule.selectors.map(selector => {
      if (selector.includes('.dsh-multichat') || selector.startsWith('#dsh-multichat')) return selector;
      if (selector.startsWith(':root')) return selector.replace(':root', '.dsh-multichat');
      return `:where(.dsh-multichat) ${selector.replace(/^body\s*/, '')}`;
    });
  });
  return tree.toString().replaceAll('url(assets/', 'url(').replaceAll('url("assets/', 'url("');
}
