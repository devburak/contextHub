import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import storage from './formUploadStorage.js';

beforeEach(() => {
  vi.stubEnv('R2_S3_ENDPOINT', 'https://test-account.r2.cloudflarestorage.com/site-media');
  vi.stubEnv('R2_BUCKET', 'site-media');
  vi.stubEnv('R2_ACCESS_KEY', 'test-public-access');
  vi.stubEnv('R2_SECRET_KEY', 'test-public-secret');
  vi.stubEnv('R2_PRIVATE_BUCKET', 'private-forms');
  vi.stubEnv('R2_PRIVATE_ACCESS_KEY', 'test-private-access');
  vi.stubEnv('R2_PRIVATE_SECRET_KEY', 'test-private-secret');
});

afterEach(() => {
  storage.resetForTests();
  vi.unstubAllEnvs();
});

describe('private form upload storage', () => {
  it.each([
    ['R2_PRIVATE_BUCKET', ''],
    ['R2_PRIVATE_ACCESS_KEY', ''],
    ['R2_PRIVATE_SECRET_KEY', ''],
    ['R2_PRIVATE_ACCESS_KEY', 'test-public-access'],
    ['R2_PRIVATE_BUCKET', 'site-media']
  ])('rejects incomplete or shared storage for %s', async (name, value) => {
    vi.stubEnv(name, value);
    expect(storage.isConfigured()).toBe(false);
    await expect(storage.presignUpload({
      key: 'forms/draft', contentType: 'application/pdf', contentLength: 128
    })).rejects.toThrow('Private form upload storage is not configured');
  });

  it('signs links for the private bucket with its own access key', async () => {
    expect(storage.isConfigured()).toBe(true);
    const upload = await storage.presignUpload({
      key: 'forms/draft', contentType: 'application/pdf', contentLength: 128
    });
    const download = await storage.presignDownload({
      key: 'forms/draft', filename: 'submission.pdf', contentType: 'application/pdf'
    });

    for (const link of [upload, download]) {
      const url = new URL(link.url);
      expect(url.origin).toBe('https://test-account.r2.cloudflarestorage.com');
      expect(url.pathname).toBe('/private-forms/forms/draft');
      expect(url.searchParams.get('X-Amz-Credential')).toMatch(/^test-private-access\//);
    }
    expect(new URL(upload.url).searchParams.get('X-Amz-Expires')).toBe('300');
    expect(new URL(download.url).searchParams.get('X-Amz-Expires')).toBe('60');
  });
});
