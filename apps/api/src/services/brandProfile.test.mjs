import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Media, TenantSettings } = require('@contexthub/common');
const { applyBranding, getPublicBranding, serializeBranding } = require('./brandProfile');

const TENANT = '64b000000000000000000001';
const LOGO = '64b0000000000000000000a1';
const GONE = '64b0000000000000000000a2';
const row = { _id: LOGO, url: 'https://media.example.test/logo.svg', altText: 'Logo', width: 10, height: 5, mimeType: 'image/svg+xml' };

let find;
let settings;
beforeEach(() => {
  settings = new TenantSettings({ tenantId: TENANT });
  find = vi.spyOn(Media, 'find').mockImplementation(({ _id }) => ({
    select: () => ({ lean: async () => (_id.$in.includes(LOGO) ? [row] : []) }),
  }));
});
afterEach(() => vi.restoreAllMocks());

const apply = (payload) => applyBranding(settings, payload, TENANT);
const stored = () => serializeBranding(settings.toObject().branding);

describe('brand profile', () => {
  it('stores a full profile and leaves out fields alone', async () => {
    await apply({
      siteName: ' Örnek  A.Ş. ', tagline: 'Kısa söz', accentColor: '#0af', headingFont: 'Source Sans 3', voice: 'Samimi.\r\n<b> kullanma',
      images: { logo: LOGO }, socialLinks: [{ platform: 'Instagram', url: 'https://instagram.com/ornek' }],
      organization: { legalName: 'Örnek A.Ş.', email: 'info@ornek.com.tr', phone: '+90 (212) 555 00 00', address: { city: 'İstanbul', country: 'tr' } },
    });
    await apply({ organization: { address: { street: 'Cadde 1\nKat 2' } }, tagline: null });
    expect(stored()).toMatchObject({
      siteName: 'Örnek A.Ş.', tagline: '', accentColor: '#0af', headingFont: 'Source Sans 3', voice: 'Samimi.\n<b> kullanma',
      images: { logo: LOGO, favicon: null }, socialLinks: [{ platform: 'instagram', url: 'https://instagram.com/ornek' }],
      organization: { email: 'info@ornek.com.tr', address: { street: 'Cadde 1\nKat 2', city: 'İstanbul', country: 'TR' } },
    });
    expect(settings.validateSync()).toBeUndefined();
  });

  it.each([
    [{ primaryColor: 'red;}body{display:none' }, 'primaryColor', 'color'],
    [{ accentColor: 'var(--x)' }, 'accentColor', 'color'],
    [{ headingFont: 'Inter"; src: url(//x)' }, 'headingFont', 'font'],
    [{ bodyFont: 'a'.repeat(65) }, 'bodyFont', 'font'],
    [{ logoUrl: 'javascript:alert(1)' }, 'logoUrl', 'url'],
    [{ logoUrl: 'https://user:pass@example.test/a.png' }, 'logoUrl', 'url'],
    [{ organization: { website: 'https://example.test/"onload=' } }, 'organization.website', 'url'],
    [{ organization: { email: 'nobody' } }, 'organization.email', 'email'],
    [{ organization: { phone: 'call me' } }, 'organization.phone', 'phone'],
    [{ organization: { address: { country: 'Türkiye' } } }, 'organization.address.country', 'country'],
    [{ description: 'Hi <script>x</script>' }, 'description', 'markup'],
    [{ tagline: 'a'.repeat(161) }, 'tagline', 'too_long'],
    [{ voice: 'a'.repeat(1001) }, 'voice', 'too_long'],
    [{ socialLinks: [{ platform: 'x', url: 'https://x.com/a' }, { platform: 'x', url: 'data:text/html,x' }] }, 'socialLinks.1.url', 'url'],
    [{ socialLinks: [{ platform: 'myspace', url: 'https://x.com/a' }] }, 'socialLinks.0.platform', 'platform'],
    [{ socialLinks: Array(21).fill({ platform: 'x', url: 'https://x.com/a' }) }, 'socialLinks', 'too_many'],
    [{ images: { icon: 'not-an-id' } }, 'images.icon', 'media'],
    [{ images: { icon: GONE } }, 'images.icon', 'media'],
  ])('rejects %j', async (payload, field, reason) => {
    await expect(apply(payload)).rejects.toMatchObject({ field, reason });
  });

  it('looks for images only among the active images of the tenant', async () => {
    await apply({ images: { logo: LOGO } });
    expect(find).toHaveBeenCalledWith({ _id: { $in: [LOGO] }, tenantId: TENANT, status: 'active', isPublic: { $ne: false }, mimeType: /^image\// });
  });

  it('keeps values saved before these rules when they are sent back unchanged', async () => {
    settings.branding = { primaryColor: 'navy', logoUrl: '/logo.png', images: { logo: GONE } };
    await apply({ primaryColor: 'navy', logoUrl: '/logo.png', images: { logo: GONE }, siteName: 'Yeni' });
    expect(stored()).toMatchObject({ primaryColor: 'navy', logoUrl: '/logo.png', images: { logo: GONE }, siteName: 'Yeni' });
    await expect(apply({ primaryColor: 'blue' })).rejects.toMatchObject({ reason: 'color' });
  });

  it('answers with nulls, falls back when an image is gone and never includes the voice', async () => {
    const tenant = { _id: TENANT, name: 'Tenant' };
    const linked = await getPublicBranding(tenant, { logoUrl: 'https://old.test/a.png', images: { logo: LOGO }, voice: 'secret tone' });
    expect(linked).toMatchObject({ name: 'Tenant', siteName: null, logo: null, logoUrl: row.url, faviconUrl: null, socialLinks: [] });
    expect(linked.images).toMatchObject({ logo: { url: row.url, alt: 'Logo', width: 10, height: 5 }, icon: null });
    expect(JSON.stringify(linked)).not.toContain('secret tone');

    const gone = await getPublicBranding(tenant, { logoUrl: 'https://old.test/a.png', images: { logo: GONE, favicon: GONE } });
    expect(gone).toMatchObject({ logoUrl: 'https://old.test/a.png', faviconUrl: null, images: { logo: null, favicon: null } });
  });
});
