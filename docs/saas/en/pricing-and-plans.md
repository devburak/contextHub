# Pricing and plans

ContextHub Cloud subscriptions are priced **per tenant**. A tenant normally represents
one site, product surface, or language edition. Plans do not bundle an arbitrary number
of sites, and quota is not pooled between tenants.

Published prices below are the standard USD catalog for billing addresses outside
Türkiye. Taxes, the currency charged, and the final payable amount are shown before
purchase in the secure checkout. Customers with a Türkiye billing address are charged
the separately published fixed TRY catalog price instead of a card-time currency
conversion.

| Plan | Monthly | Annual | Users / owners | Storage | API request units | Purchase |
| --- | ---: | ---: | --- | ---: | ---: | --- |
| Free | $0 | $0 | 1 user / 1 owner; invitations disabled | 500 MB | 10,000 / month | [Start free](/signup?returnTo=%2Fvarliklar%2Fyeni%3Fplan%3Dfree%26interval%3Dmonth) |
| Pro | $12 | $132 | 5 users / 2 owners | 5 GB | 150,000 / month | [Choose plan](/login?returnTo=%2Ffaturalandirma%3Fplan%3Dpro%26interval%3Dmonth) |
| Pro Max | $45 | $450 | Unlimited users / 5 owners | 50 GB | 500,000 / month | [Choose plan](/login?returnTo=%2Ffaturalandirma%3Fplan%3Dpromax%26interval%3Dmonth) |
| Enterprise | Custom quote | Custom quote | Contract limits | Contract limits | Contract or usage-based limits | [Request a quote](mailto:support@ctxhub.net?subject=ContextHub%20Enterprise%20quote) |

Annual prices are billed once per annual period. Enterprise is not a free plan and is
not available through self-service checkout; price, service levels, quota, and any
usage-based terms are stated in a signed quote or contract.

Türkiye TRY prices include VAT. Taxes applicable to international purchases are
calculated and disclosed during checkout.

## Included capabilities

| Capability | Free | Pro | Pro Max | Enterprise |
| --- | --- | --- | --- | --- |
| Tenant-scoped content, collections, media, menus, forms, roles, and API delivery | Included | Included | Included | Included |
| User invitations | Not available | Up to plan limit | Up to plan limit | Contract limit |
| Semantic Search and related-content management | — | Included | Included | Included or contract-configured |
| [Managed tenant backup](./tenant-backup.md) to Google Drive or S3-compatible storage | — | Included | Included | Included or contract-configured |
| Priority/commercial support and negotiated service levels | — | — | — | By contract |

Semantic Search is an entitlement of every paid subscription. It does not create a
separate site allowance.

## What is a request unit?

| Operation | Units |
| --- | ---: |
| Standard API request made with an API token or anonymously | 1 |
| Successful semantic search query made with an API token | 5 |
| Signed-in request from the admin panel | 0 |
| API response served from the edge cache | 1 |
| File or image served from the media domain | 0 |

The ContextHub edge cache reduces response times. A standard API response served
from it uses one request unit, including eligible public menu, form, collection,
and placement reads. For predictable usage, use [layered caching in your application](./caching.md).
Responses your own cache serves without calling ContextHub do not use API request units.

When a monthly quota is exhausted, endpoints that enforce it can return `429`.
The admin panel and public menu and placement reads remain available.

We review request pricing in light of usage and the cost of delivering the service.
Current fees, quotas, and any usage-based charges are governed by the applicable plan
or agreement.

## Buying and renewal

- The billing screen shows the selected tenant, billing period, currency, tax treatment,
  renewal date, and collecting party before checkout.
- A paid plan is activated only after a verified provider event or an authorized
  Enterprise provisioning record. Creating a tenant cannot select a paid plan directly.
- Fixed packages do not create automatic PAYG or overage charges unless an Enterprise
  agreement explicitly enables them.
- See [Terms and conditions](./terms-of-service.md),
  [Privacy policy and notice](./privacy-notice.md),
  [Delivery, cancellation, and refund terms](./cancellation-and-refunds.md), and, for
  consumer transactions in Türkiye, the [Distance selling agreement](./distance-sales-agreement.md)
  before purchase.

For a written Enterprise proposal, procurement questions, or billing support, contact
`support@ctxhub.net`.
