// ESLint plugin `i18n`: the one rule that finds interface text not going through t().
// Warn while the migration runs; `npm run i18n:report -- --progress` counts it.
const ATTRS = new Set(['title', 'aria-label', 'aria-description', 'placeholder', 'label', 'alt', 'data-title', 'hint', 'description']);
const looksLikeText = s => /[A-Za-z]{2,}/.test(s) && /[a-z]/.test(s);

function hasTranslateNo(jsxElement) {
  const attrs = jsxElement?.openingElement?.attributes ?? [];
  return attrs.some(a => a.type === 'JSXAttribute' && a.name?.name === 'translate' && a.value?.type === 'Literal' && a.value.value === 'no');
}

function literalTexts(expr) {
  if (!expr) return [];
  if (expr.type === 'Literal' && typeof expr.value === 'string') return [expr.value];
  if (expr.type === 'TemplateLiteral') return [expr.quasis.map(q => q.value.cooked ?? '').join(' ')];
  if (expr.type === 'ConditionalExpression') return [...literalTexts(expr.consequent), ...literalTexts(expr.alternate)];
  if (expr.type === 'LogicalExpression') return [...literalTexts(expr.left), ...literalTexts(expr.right)];
  return [];
}

const noLiteralText = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Interface text must go through t()/msg() so it can be translated' },
    messages: { literal: 'Interface text "{{text}}" is not translatable — wrap it in t(\'ns.key\', \'…\')' },
    schema: [],
  },
  create(context) {
    const report = (node, text) => {
      const trimmed = text.replace(/\s+/g, ' ').trim();
      if (!looksLikeText(trimmed)) return;
      context.report({ node, messageId: 'literal', data: { text: trimmed.length > 40 ? trimmed.slice(0, 37) + '…' : trimmed } });
    };
    return {
      JSXText(node) {
        if (hasTranslateNo(node.parent)) return;
        report(node, node.value);
      },
      JSXExpressionContainer(node) {
        const parent = node.parent;
        if (parent.type === 'JSXAttribute') {
          if (!ATTRS.has(parent.name?.name)) return;
          for (const t of literalTexts(node.expression)) report(node, t);
          return;
        }
        if (parent.type === 'JSXElement' || parent.type === 'JSXFragment') {
          if (hasTranslateNo(parent)) return;
          for (const t of literalTexts(node.expression)) report(node, t);
        }
      },
      JSXAttribute(node) {
        if (!ATTRS.has(node.name?.name)) return;
        if (node.value?.type === 'Literal' && typeof node.value.value === 'string') report(node, node.value.value);
      },
    };
  },
};

export default { meta: { name: 'i18n', version: '1.0.0' }, rules: { 'no-literal-text': noLiteralText } };
