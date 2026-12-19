const base = 'https://api.cloudflare.com/client/v4';
function problem(statusCode, message, mediaDomainCode = 'MediaDomainRequestFailed') {
  return Object.assign(new Error(message), { statusCode, mediaDomainCode });
}

async function cf(path, method = 'GET', body) {
  const token = process.env.CF_MEDIA_DOMAIN_TOKEN;
  const zone = process.env.CF_ZONE_ID;
  if (!token || !zone) throw problem(503, 'Cloudflare medya bağlantısı yapılandırılmamış.');
  const response = await fetch(base + '/zones/' + zone + path, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000),
  });
  const data = await response.json();
  if (!response.ok || data.success === false) {
    throw problem(502, 'Cloudflare işlemi tamamlanamadı (' + response.status + ', ' + (data.errors?.[0]?.code || method) + ').');
  }
  return data.result;
}

const phase = '/rulesets/phases/http_request_transform/entrypoint';
const connectors = '/cloud_connector/rules';
const hostnamePath = '/custom_hostnames';
const ssl = { method: 'txt', type: 'dv', settings: { min_tls_version: '1.2' } };

async function provision(tenant, save) {
  const domain = tenant.mediaDomain;
  const host = domain.hostname;
  const slug = tenant.slug;
  if (!/^[a-z0-9_-]+$/i.test(slug)) throw problem(409, 'Varlık klasörü otomatik yönlendirme için uygun değil.');
  const hostFilter = 'http.host eq ' + JSON.stringify(host);
  const name = 'ctxhub_media_' + tenant._id;
  const rewrite = {
    ref: name, description: name, enabled: true, action: 'rewrite',
    expression: hostFilter,
    action_parameters: { uri: { path: { expression: 'concat(' + JSON.stringify('/' + slug) + ', http.request.uri.path)' } } },
  };
  const connector = {
    description: name, enabled: true, provider: 'cloudflare_r2',
    parameters: { host: new URL(process.env.R2_PUBLIC_DOMAIN).hostname },
    expression: '(' + hostFilter + ' and starts_with(http.request.uri.path, ' + JSON.stringify('/' + slug + '/') + '))',
  };
  // Reserve the host before changing its edge configuration. Persist intent before
  // POST so an interrupted response can be recovered by an exact hostname lookup.
  const matches = await cf(hostnamePath + '?hostname=' + encodeURIComponent(host));
  let custom = matches.find(item => item.hostname === host);
  if (custom && !domain.createIntent && domain.cfId !== custom.id) throw problem(409, 'Alan adı Cloudflare üzerinde başka bir bağlantıda kayıtlı.');
  if (custom && domain.cfId && domain.cfId !== custom.id) throw problem(409, 'Cloudflare alan adı kaydı değişti.');
  if (!domain.createIntent) await save({ createIntent: true });
  const ruleset = await cf(phase);
  const existing = ruleset.rules?.find(r => r.ref === name);
  if (!existing) await cf('/rulesets/' + ruleset.id + '/rules', 'POST', rewrite);
  else if (!existing.enabled || existing.expression !== rewrite.expression ||
    existing.action_parameters?.uri?.path?.expression !== rewrite.action_parameters.uri.path.expression) {
    throw problem(409, 'Cloudflare yol kuralı beklenen yapılandırmayla uyuşmuyor.');
  }

  const rules = await cf(connectors);
  const old = rules.find(r => r.description === name);
  if (!old) await cf(connectors, 'PUT', [...rules, connector]);
  else if (!old.enabled || old.expression !== connector.expression || old.provider !== connector.provider || old.parameters?.host !== connector.parameters.host) {
    throw problem(409, 'Cloud Connector kuralı beklenen yapılandırmayla uyuşmuyor.');
  }
  // Install routing before publishing the hostname. TXT validation lets every
  // request path use the tenant prefix, including unmatched validation paths.
  if (!custom) custom = await cf(hostnamePath, 'POST', { hostname: host, ssl });
  const dnsRecords = (custom.ssl?.validation_records || []).filter(r => r.txt_name && r.txt_value)
    .map(r => ({ type: 'TXT', name: r.txt_name, value: r.txt_value }));
  if (custom.ownership_verification?.type === 'txt' && custom.status !== 'active') {
    const { name, value } = custom.ownership_verification;
    dnsRecords.push({ type: 'TXT', name, value });
  }
  await save({ cfId: custom.id, dnsRecords, phase: 'certificate' });
  return custom.status === 'active' && custom.ssl?.status === 'active';
}

async function disconnect(tenant) {
  const domain = tenant.mediaDomain;
  if (!domain?.createIntent && !domain?.cfId) return;
  const name = 'ctxhub_media_' + tenant._id;
  const hostTest = 'http.host eq ' + JSON.stringify(domain.hostname);
  const custom = (await cf(hostnamePath + '?hostname=' + encodeURIComponent(domain.hostname))).find(r => r.hostname === domain.hostname);
  if (custom && domain.cfId && domain.cfId !== custom.id) throw problem(409, 'Cloudflare alan adı kaydı değişti.');
  if (custom) await cf(hostnamePath + '/' + custom.id, 'DELETE');
  const rules = await cf(connectors);
  const owned = rule => (rule.description === name || (domain.connectorId && rule.id === domain.connectorId)) && rule.expression.includes(hostTest);
  if (rules.some(owned)) await cf(connectors, 'PUT', rules.filter(r => !owned(r)));
  const ruleset = await cf(phase);
  const rule = ruleset.rules?.find(r => (r.ref === name || (domain.rewriteId && r.id === domain.rewriteId)) && r.expression.includes(hostTest));
  if (rule) await cf('/rulesets/' + ruleset.id + '/rules/' + rule.id, 'DELETE');
}
module.exports = { problem, provision, disconnect };
