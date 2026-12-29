import { afterEach, expect, it, vi } from 'vitest';
import secretUtils from './secretUtils.js';

afterEach(() => vi.unstubAllEnvs());

it('reads settings saved in the enc:v1 format', () => {
  vi.stubEnv('SMTP_SECRET_KEY', 'test-settings-encryption-key');
  const original = 'synthetic staging settings secret';
  const encrypted = secretUtils.encryptSecret(original);
  expect(encrypted).toMatch(/^enc:v1:/);
  expect(secretUtils.decryptSecret(encrypted)).toBe(original);
});

it('keeps existing plaintext settings readable', () => {
  expect(secretUtils.decryptSecret('synthetic legacy setting')).toBe('synthetic legacy setting');
});
