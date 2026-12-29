# NGINX maintenance on 19 November 2026

The maintenance records cover the Core API proxy and the managed frontend proxy. This is a record of the checks performed during that maintenance window.

| Area | Recorded checks |
| --- | --- |
| Core API proxy | The package and running binary matched the maintenance target. The proxy service was active. Both protocol probes negotiated HTTP/1.1, both API probes returned HTTP 200, and the origin authorization check returned the expected result. |
| Frontend proxy | The package and module set were verified together. Public page checks returned HTTP 200. |
| Localized frontend pages | The Turkish and English checks both passed after the rollout, including the regression checks for the archive and content routes. |

The team verified the active services after the rollout. The original evidence and host-specific maintenance scripts are retained with the internal operations records.
