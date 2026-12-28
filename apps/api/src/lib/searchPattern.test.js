import { describe, expect, it } from 'vitest';
import { containsText } from './searchPattern.js';

// The database runs the pattern; V8 reads the same syntax.
function matches(search, text) {
  const { $regex, $options } = containsText(search);
  return new RegExp($regex, $options).test(text);
}

describe('containsText', () => {
  it.each([
    ['istanbul', 'İstanbul'],
    ['istanbul', 'ISTANBUL'],
    ['İstanbul', 'istanbul'],
    ['İSTANBUL', 'Istanbul'],
    ['ışık', 'IŞIK'],
    ['IŞIK', 'ışık'],
    ['SIK', 'sık'],
    ['SIK', 'sik'],
    ['iris', 'IRIS'],
    ['çöğüş', 'ÇÖĞÜŞ'],
    ['привет', 'ПРИВЕТ'],
  ])('finds %s in %s', (search, text) => {
    expect(matches(search, `… ${text} …`)).toBe(true);
  });

  it('keeps ı and i apart when the searcher typed them in lower case', () => {
    expect(matches('sık', 'sik')).toBe(false);
    expect(matches('sık', 'SİK')).toBe(false);
    expect(matches('sik', 'sık')).toBe(false);
  });

  it('accepts the separate dot that lowercasing İ produces', () => {
    const lowercased = 'İstanbul'.toLowerCase();
    expect(lowercased).toHaveLength(9);
    expect(matches(lowercased, 'İstanbul')).toBe(true);
    expect(matches(lowercased, 'istanbul')).toBe(true);
    expect(matches('istanbul', lowercased)).toBe(true);
  });

  it('treats regex characters as plain text', () => {
    expect(matches('i.i', 'iii')).toBe(false);
    expect(matches('a+b[i]', 'A+B[İ]')).toBe(true);
    expect(matches('\\d', '5')).toBe(false);
  });

  it('accepts a missing value', () => {
    expect(containsText(undefined)).toEqual({ $regex: '', $options: 'i' });
  });
});
