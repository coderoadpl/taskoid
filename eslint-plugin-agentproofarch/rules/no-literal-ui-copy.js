const ARIA_COPY = /^aria-(?:label|description|roledescription|valuetext|braillelabel|brailleroledescription)$/;
const COPY_PROPS = new Set([
  'actionLabel', 'alt', 'aria-label', 'cancelText', 'clearText', 'closeText', 'description',
  'emptyText', 'helperText', 'inputLabel', 'label', 'loadingText', 'message', 'noOptionsText',
  'openText', 'placeholder', 'primary', 'secondary', 'srPrefix', 'subtitle', 'title',
]);
const SHARED_REFERENCES = new Set(['taskoid', '§', 'CLI', 'DNS', 'TOTP', 'shop.example.com', 'demo@taskoid.test', 'demo-taskoid-1234']);
const isCopyProp = (name) => typeof name === 'string' && (COPY_PROPS.has(name) || ARIA_COPY.test(name));
const isLiteralCopy = (text) => /[\p{L}\p{N}]/u.test(text) && !SHARED_REFERENCES.has(text.trim());

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: { literal: 'User-facing text belongs in the English and Polish catalogs.' },
  },
  create(context) {
    const report = (node, text) => {
      if (isLiteralCopy(text)) context.report({ node, messageId: 'literal' });
    };
    const check = (node) => {
      if (!node) return;
      switch (node.type) {
        case 'JSXExpressionContainer': check(node.expression); break;
        case 'Literal': if (typeof node.value === 'string') report(node, node.value); break;
        case 'TemplateLiteral': report(node, node.quasis.map((part) => part.value.cooked ?? '').join(' ')); break;
        case 'ConditionalExpression': check(node.consequent); check(node.alternate); break;
        case 'LogicalExpression': if (node.operator !== '&&') check(node.left); check(node.right); break;
        case 'BinaryExpression': if (node.operator === '+') { check(node.left); check(node.right); } break;
        case 'ArrayExpression': node.elements.forEach(check); break;
      }
    };
    return {
      JSXText: (node) => report(node, node.value),
      JSXExpressionContainer: (node) => {
        if (node.parent.type === 'JSXElement' || node.parent.type === 'JSXFragment') check(node.expression);
      },
      JSXAttribute: (node) => {
        if (isCopyProp(node.name.name)) check(node.value);
      },
      Property: (node) => {
        const name = node.key.type === 'Literal' ? node.key.value : node.computed ? undefined : node.key.name;
        if (isCopyProp(name)) check(node.value);
      },
    };
  },
};
