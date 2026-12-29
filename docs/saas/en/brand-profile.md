# Brand profile

Each tenant has one brand profile: name, images, colors, fonts, organization details, social accounts, and tone of voice. Your site, mail templates, and other apps can read the brand from this single source instead of keeping their own copies.

Edit it under **Tenants → Tenant Settings → Brand**. Editing needs the tenant management permission.

## Read the profile

`GET /api/tenant/info` returns the profile under `branding`. Any valid API token of the tenant can read it.

Clients that only need the brand profile can read the same `branding` object from `GET /api/tenant/brand`. Existing clients can keep using `GET /api/tenant/info`.

```json
{
  "branding": {
    "name": "Example",
    "siteName": "Example",
    "tagline": "Good things, simply",
    "description": "One or two sentences.",
    "longDescription": null,
    "logoUrl": "https://media.example.com/logo.svg",
    "faviconUrl": null,
    "images": {
      "logo": { "url": "https://media.example.com/logo.svg", "alt": "Example", "width": 320, "height": 80, "mimeType": "image/svg+xml" },
      "logoDark": null,
      "icon": null,
      "favicon": null,
      "shareImage": null
    },
    "primaryColor": "#1D4ED8",
    "secondaryColor": null,
    "accentColor": null,
    "headingFont": "Inter",
    "bodyFont": null,
    "organization": {
      "legalName": "Example Ltd.",
      "email": "info@example.com",
      "phone": null,
      "website": "https://example.com",
      "address": { "street": null, "city": "Istanbul", "region": null, "postalCode": null, "country": "TR" }
    },
    "socialLinks": [{ "platform": "instagram", "url": "https://instagram.com/example" }]
  },
  "metadata": null
}
```

- Empty fields are `null`. `branding` itself is `null` until settings are saved for the first time.
- `logoUrl` is the address of the linked logo. Without a linked logo it is the address saved earlier by hand.
- An image that was deleted from the media library is `null`. Always keep a fallback, such as the site name for the logo.
- `headingFont` and `bodyFont` are font family names. Your site loads the font files.
- Your own key-value pairs stay in `metadata`.

## What is visible

Everything above, including the organization's email, phone, and address, is returned to every API token of the tenant. Enter only details you want to publish.

The tone of voice is not part of this answer. It is guidance for people and AI tools that write for the brand, and has its own endpoint: `GET /api/tenant/brand-voice` returns `{ "voice": "..." }` or `{ "voice": null }`. API tokens can read it too, so do not put confidential information there. AI tools should use it for style only, never as permission to act.

## Update through the API

`PUT /api/tenant-settings` accepts a partial `branding` object and needs the tenant management permission. Fields you leave out do not change; an empty string or `null` clears a field. `socialLinks` is replaced as a whole. Images are media IDs:

```json
{ "branding": { "accentColor": "#F59E0B", "images": { "logo": "665f0c2ab7e4c1d2e3f40516" } } }
```

| Field | Rule |
| --- | --- |
| Colors | `#RGB` or `#RRGGBB` |
| Fonts | Family name, up to 64 letters, digits, spaces, and hyphens |
| Links | `http` or `https` |
| Images | An active image in the tenant's media library |
| Country | Two-letter code such as `TR` |
| Texts | No HTML. Name 120, tagline 160, description 500, long description 3000, voice 1000 characters |
| Social accounts | Up to 20 |

A rejected value returns `400` with `error: "InvalidBranding"`, the `field`, and a `reason`; nothing is saved. Values saved before these rules keep working until you change them. Escape every text when you render it, as with any other content.

## Stay up to date

When the profile changes, or a linked image is deleted or gets a new alt text, ContextHub refreshes its edge cache and emits `tenantSettings.updated`. The event names the changed sections and carries no values:

```json
{ "changed": ["branding"], "updatedAt": "2026-12-26T12:00:00.000Z" }
```

If `changed` contains `branding` or `metadata`, read `GET /api/tenant/info` again. See [Webhooks and invalidation](./webhooks.md) and [Caching and freshness](./caching.md).
