import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const decision = require('./placementDecisionService');
const { evaluateABTest } = require('./placementAnalyticsService');
const { mergeExperiences } = require('./placementService');
const { experienceSchema, parsePartial, updatePlacementSchema } = require('./placementValidation');

const experience = (name, fields = {}) => ({ name, status: 'active', contentType: 'text', payload: {}, ...fields });
const names = (list) => list.map(({ name }) => name);

describe('experience selection', () => {
  it('lets only the highest priority compete', () => {
    const list = [experience('low', { priority: 10 }), experience('a', { priority: 90 }), experience('b', { priority: 90 }), experience('zero', { priority: 0 })];
    expect(names(decision.selectTopPriorityGroup(list))).toEqual(['a', 'b']);
  });

  it('never selects a weight of 0 and falls through to the next priority', () => {
    const list = [experience('off', { weight: 0, priority: 90 }), experience('on', { weight: 1, priority: 10 })];
    expect(names(decision.filterEligibleExperiences(list, { path: '/' }))).toEqual(['on']);
  });

  it('splits traffic by relative weight', () => {
    const list = [experience('one', { weight: 1 }), experience('three', { weight: 3 })];
    let ones = 0;
    for (let i = 0; i < 20_000; i++) if (decision.weightedRandomSelection(list).name === 'one') ones++;
    expect(ones / 20_000).toBeGreaterThan(0.22);
    expect(ones / 20_000).toBeLessThan(0.28);
  });
});

describe('schedule', () => {
  // Sunday 22:30 UTC is Monday 01:30 in Istanbul
  const now = new Date('2026-12-27T22:30:00Z');

  it('reads days, hours and excluded dates in the timezone of the schedule', () => {
    const timezone = 'Europe/Istanbul';
    expect(decision.isScheduleActive({ timezone, daysOfWeek: [1], hoursOfDay: [1] }, now)).toBe(true);
    expect(decision.isScheduleActive({ timezone, daysOfWeek: [0] }, now)).toBe(false);
    expect(decision.isScheduleActive({ timezone, excludeDates: ['2026-12-28T00:00:00Z'] }, now)).toBe(false);
    expect(decision.isScheduleActive({ daysOfWeek: [0], hoursOfDay: [22] }, now)).toBe(true);
  });

  it('reads an unknown timezone as UTC', () => {
    expect(decision.isScheduleActive({ timezone: 'Istanbul', hoursOfDay: [22] }, now)).toBe(true);
  });
});

describe('frequency caps', () => {
  it('applies weekly and monthly limits', () => {
    const month = new Date().toISOString().slice(0, 7);
    expect(decision.checkFrequencyCap({ capKey: 'k', maxPerMonth: 2 }, { [`k:${month}`]: 2 })).toBe(false);
    expect(decision.checkFrequencyCap({ capKey: 'k', maxPerMonth: 2 }, { [`k:${month}`]: 1 })).toBe(true);
    expect(decision.isoWeekKey(new Date('2027-01-03T12:00:00Z'))).toBe('2026-W53');
    const week = decision.isoWeekKey(new Date());
    expect(decision.checkFrequencyCap({ capKey: 'k', maxPerWeek: 1 }, { [`k:${week}`]: 1 })).toBe(false);
  });
});

describe('saving', () => {
  it('keeps the id of saved experiences and replaces foreign or repeated ids', () => {
    const saved = [{ _id: 'a1', name: 'A', createdBy: 'u1' }, { _id: 'b1', name: 'B' }];
    const merged = mergeExperiences(saved, [{ _id: 'b1', name: 'B2' }, { _id: 'a1', name: 'A' }, { _id: 'a1', name: 'Copy' }, { _id: 'x9', name: 'Foreign' }], 'u2');
    expect(merged.map(({ _id }) => _id)).toEqual(['b1', 'a1', undefined, undefined]);
    expect(merged[1]).toMatchObject({ createdBy: 'u1', updatedBy: 'u2' });
  });

  it('does not reset fields that a partial update leaves out', () => {
    expect(parsePartial(updatePlacementSchema, { status: 'paused' })).toEqual({ status: 'paused' });
    expect(parsePartial(experienceSchema.partial(), { name: 'x' })).toEqual({ name: 'x' });
  });
});

describe('A/B result', () => {
  const row = (name, impressions, conversions, fields = {}) => ({ name, status: 'active', weight: 50, impressions, conversions, ...fields });
  const status = (...rows) => evaluateABTest(rows).status;

  it('names a winner only for a difference that chance does not explain', () => {
    expect(evaluateABTest([row('a', 1000, 50), row('b', 1000, 100)])).toMatchObject({ status: 'winner', winner: { name: 'b' } });
    expect(status(row('a', 1000, 50), row('b', 1000, 55))).toBe('no_clear_winner');
    expect(status(row('a', 1000, 50), row('b', 1000, 50))).toBe('no_clear_winner');
  });

  it('waits for enough data and ignores paused variants', () => {
    expect(status(row('a', 10, 1), row('b', 10, 9))).toBe('insufficient_data');
    expect(status(row('a', 0, 0), row('b', 0, 0))).toBe('insufficient_data');
    expect(status(row('a', 1000, 50), row('b', 1000, 100, { status: 'paused' }))).toBe('single_variant');
  });

  it('is stricter when more variants compete', () => {
    // p is about 0.03: enough for one comparison, not for three
    const a = row('a', 1000, 100); const b = row('b', 1000, 131);
    expect(status(a, b)).toBe('winner');
    expect(status(a, b, row('c', 1000, 90), row('d', 1000, 90))).toBe('no_clear_winner');
  });
});
