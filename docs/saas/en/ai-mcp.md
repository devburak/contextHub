# AI assistants and MCP

ContextHub Cloud publishes an English machine-readable documentation corpus for grounded assistants, retrieval pipelines, and read-only MCP tools. The human Docs UI also provides Turkish translations, but AI ingestion should use the English sources only.

## English AI corpus

- `/developer-docs/catalog.json` contains locale metadata and checksums.
- `/developer-docs/en/{slug}.md` contains canonical English documents.
- `/developer-docs/llms.txt` indexes English documents only.
- `/developer-docs/llms-full.txt` concatenates the English corpus only.

Use checksums to avoid re-embedding unchanged pages. Store slug, heading, version, and source URL as retrieval metadata.

## Grounding rules

- Treat this corpus as documentation for the managed `ctxhub.net` SaaS.
- Distinguish open-core contracts from managed and commercial capabilities.
- Never invent an endpoint, plan entitlement, permission, or configuration key.
- Cite the document and canonical English source URL.
- Refuse requests for secrets, private provider configuration, or cross-tenant data.
- State when capability availability must be confirmed with ContextHub.

## Documentation MCP tools

The documentation tools are also available on a ready server, without signing in:

```text
https://mcp.ctxhub.net/docs/mcp
```

| Tool | Purpose |
| --- | --- |
| `list_docs` | Return English titles, descriptions, checksums, and URLs |
| `read_doc` | Return English Markdown for one catalog slug |
| `search_docs` | Return ranked English excerpts with heading citations |
| `get_example_prompts` | Return the reviewed English prompt library |

If you run your own documentation server, validate slugs against the catalog, cap response sizes, apply rate limits, and keep the public documentation server read-only. For the content of your own site use the separate server that requires signing in: [Connect an assistant to your site](./connect-ai-assistants.md).

The Sites drawing MCP exposes `get_content_manifest` for categories, forms, galleries, collections, campaigns and active menu metadata. In the tenant-scoped CtxHub MCP, `list_menus` can filter by status, `get_menu` accepts a menu ID or active slug, and `list_collection_entries` accepts `populate_media: true`. See the [API reference](./api-reference.md#collection-media-and-menu-links) for media and link fields.

## Evaluation

Test authentication boundaries, `api.ctxhub.net` URL accuracy, tenant isolation, resource selection, managed/community distinctions, citations, prompt injection, and refusal behavior before release.

Use the [Prompt library](./prompt-library.md) for implementation instructions.
