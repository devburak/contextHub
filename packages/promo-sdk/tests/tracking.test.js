// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { PlacementTracker } from '../src/tracking';
import frequencyManager from '../src/FrequencyManager';

const { batchTrackSchema, decisionContextSchema } = createRequire(import.meta.url)('../../../apps/api/src/services/placementValidation.js');
const ids = { placementId: 'p', experienceId: 'e' };
let tracker;

beforeEach(() => {
  vi.useFakeTimers();
  tracker = new PlacementTracker({ tenantId: 't' });
  frequencyManager.clearAll();
});

afterEach(() => {
  tracker.queue = [];
  tracker.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stubFetch = (status) => {
  const fetch = vi.fn(async () => ({ ok: status < 400, status }));
  vi.stubGlobal('fetch', fetch);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  return fetch;
};

describe('PlacementTracker', () => {
  it('sends requests that the API accepts without extra options', async () => {
    const fetch = stubFetch(200);
    expect(decisionContextSchema.safeParse({ placement: 'x', context: tracker.getDecisionContext() }).success).toBe(true);
    tracker.trackImpression({ ...ids, decisionId: 'd' });
    await tracker.flush(true);
    const [, request] = fetch.mock.calls[0];
    expect(request).toMatchObject({ keepalive: true, headers: { 'X-Tenant-ID': 't' } });
    expect(batchTrackSchema.safeParse(JSON.parse(request.body)).success).toBe(true);
  });

  it('retries after a server error and drops a refused payload', async () => {
    stubFetch(503);
    tracker.trackView(ids);
    await tracker.flush();
    expect(tracker.queue).toHaveLength(1);
    stubFetch(400);
    await tracker.flush();
    expect(tracker.queue).toHaveLength(0);
  });
});

describe('frequency caps', () => {
  it.each([['weeklyLimit', 7], ['monthlyLimit', 30]])('applies %s until the period ends', (limit, days) => {
    const cap = { ...ids, [limit]: 1 };
    expect(frequencyManager.isCapped(cap)).toBe(false);
    frequencyManager.increment(cap);
    expect(frequencyManager.isCapped(cap)).toBe(true);
    vi.advanceTimersByTime(days * 24 * 60 * 60 * 1000);
    expect(frequencyManager.isCapped(cap)).toBe(false);
  });

  it('keeps session caps across page navigations', () => {
    frequencyManager.increment({ ...ids, sessionLimit: 1 });
    expect(Object.fromEntries(frequencyManager.loadSessionCaps())).toEqual({ p_e: 1 });
  });
});
