import { describe, expect, it } from 'vitest';

import { parseManifests } from './prod1-manifests.js';
import { renderPromotion } from './promote-render.js';

const config = 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: config\ndata:\n  subject: <SUBJECT>\n  sha: <RELEASE_SHA>\n  revision: <CONFIG_REVISION>\n';

describe('promotion YAML substitution', () => {
  it.each(['123456', 'true', 'null', '1e10', 'a: b\nkind: Secret', '"quoted"'])('preserves %s as a string scalar', (value) => {
    // Shell validation refuses newlines; the serializer must also contain YAML
    // structure safely for every scalar it receives.
    const rendered = renderPromotion(config, `SUBJECT=${value.replaceAll('\n', '\\n')}\n`, 'ab', '12', '1234567890123456');
    const parsed = parseManifests(rendered);
    expect(parsed.kind).toBe('ok');
    if (parsed.kind !== 'ok') throw new Error(parsed.message);
    expect(rendered).toContain('revision: "1234567890123456"');
    expect(rendered).toContain('sha: "12"');
    expect(parsed.manifests).toHaveLength(1);
  });

  it.each(['on', 'yes', '1_000', '0b11', '2026-12-28'])('quotes %s for Kubernetes YAML 1.1 readers', (value) => {
    const rendered = renderPromotion(config, `SUBJECT=${value}\n`, 'ab', '12');
    expect(rendered).toContain(`subject: "${value}"`);
  });

  it('preserves a literal quoted on in source manifests', () => {
    const rendered = renderPromotion(config.replace('<SUBJECT>', '"on"'), '', 'ab', '12');
    expect(rendered).toContain('subject: "on"');
  });

  it('substitutes nested strings and arrays while preserving actual numbers and nulls', () => {
    const rendered = renderPromotion('apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\nspec:\n  replicas: 0\n  other: null\n  args: ["https://<HOST>", "<MISSING>"]\n', 'HOST=host.test\n', 'ab', '12');
    expect(rendered).toContain('replicas: 0');
    expect(rendered).toContain('other: null');
    expect(rendered).toContain('https://host.test');
    expect(rendered).toContain('<MISSING>');
  });

  it.each(['broken: [', config + 'data: duplicate\n', '---\n', 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: forbidden\n'])('rejects invalid YAML or objects before output', (source) => {
    expect(() => renderPromotion(source, '', 'ab', '12')).toThrow();
  });

  it('keeps the managed database network-policy port numeric', () => {
    const source = 'apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata:\n  name: database\nspec:\n  egress:\n    - ports:\n        - port: <DATABASE_PORT>\n';
    expect(renderPromotion(source, 'DATABASE_PORT=5432\n', 'ab', '12')).toContain('port: 5432');
    expect(() => renderPromotion(source, 'DATABASE_PORT=65536\n', 'ab', '12')).toThrow();
  });

  it('rejects a malformed parameter line', () => {
    expect(() => renderPromotion(config, 'not-a-parameter', 'ab', '12')).toThrow('invalid parameter line');
  });
});
