import { epicSchema, type Epic } from './epic.js';

export const epicFixture = (number: number, patch: Partial<Epic> = {}): Epic => epicSchema.parse({
  id: `018f1234-5678-7000-8000-0000000001${String(number).padStart(2, '0')}`, tenantId: 'tenant', workspaceId: '018f1234-5678-7000-8000-000000000002',
  ref: `E-${number}`, name: `Epic ${number}`, description: '', state: 'planned',
  ownerActorId: null, startOn: null, targetOn: null, color: 'blue', rank: 'V0V', startedAt: null, completedAt: null, cancelledAt: null,
  createdByActorId: '018f1234-5678-7000-8000-000000000005', updatedByActorId: '018f1234-5678-7000-8000-000000000005',
  createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z', deletedAt: null, version: 1,
  ...patch,
});
