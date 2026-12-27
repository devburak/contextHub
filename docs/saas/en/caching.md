# Caching and freshness

Use layered caching in your application to serve eligible content faster and reduce API traffic. The ContextHub edge cache reduces response times for calls that reach ContextHub. A standard API response served from that cache uses one request unit.

## Recommended order

```text
request/render deduplication -> 30–60s application cache -> ContextHub Edge Gateway
```

Start by deduplicating identical requests within a render or server request. Cache eligible responses in your application and use Redis or another shared cache when multiple instances need the same results. A response that your own cache serves without calling ContextHub does not use an API request unit. Use a bounded TTL and invalidate affected entries with verified webhooks.

For public assets and pages that are safe to share, you can also cache the rendered result on your CDN. Keep tenant-specific or authenticated results in a server-side cache that preserves their access boundaries. See [Quotas and usage](./quotas.md) for metering and rate-limit behavior.

## Cache key

Include every representation input:

```text
tenant + method + normalized path + normalized query + locale + representation version
```

An API token must not become part of a loggable cache key. Derive a stable tenant namespace after authentication.

## Safe candidates

- Published content list and slug detail reads. Send `status=published`: the ContextHub edge cache does not store content lists without it.
- Public collection lists, detail records, and bounded DSL queries.
- Menus and public form definitions.
- Public tenant branding and non-personalized placement definitions.

## Never cache

- Mutations and form submissions.
- Admin sessions, authentication, or CSRF responses.
- Preview, draft, scheduled, or permission-sensitive content.
- Responses containing `Set-Cookie`.
- Personalized placement decisions in a shared cache.
- Unbounded errors or rate-limit responses.

## Invalidation

Invalidate content ID, old/new slug, listing, search, menu, collection, and placement keys affected by a verified webhook. If exact dependency tracking is unavailable, purge a bounded tenant namespace rather than the global cache.

Record `HIT`, `MISS`, `STALE`, and `BYPASS`, plus age and origin duration. Redact tokens and customer content from cache diagnostics.

Continue with [Webhooks and invalidation](./webhooks.md).
