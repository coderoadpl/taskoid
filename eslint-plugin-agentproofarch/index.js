import eventSuffixTaxonomy from './rules/event-suffix-taxonomy.js';
import queryDescriptorsOnly from './rules/query-descriptors-only.js';
import noLiteralUiCopy from './rules/no-literal-ui-copy.js';
import sxLayoutOnly from './rules/sx-layout-only.js';

export default {
  meta: { name: 'eslint-plugin-agentproofarch', version: '0.0.0' },
  rules: {
    'event-suffix-taxonomy': eventSuffixTaxonomy,
    'query-descriptors-only': queryDescriptorsOnly,
    'no-literal-ui-copy': noLiteralUiCopy,
    'sx-layout-only': sxLayoutOnly,
  },
};
