const dns = require('node:dns/promises');
const fs = require('node:fs/promises');
const { sign } = require('node:crypto');
const { eligible } = require('./mediaPresentation');
const { problem } = require('./mediaDomainCloudflare');

const template = '/v2/domainTemplates/providers/ctxhub.net/services/media';
const provider = 'https://api.cloudflare.com/client/v4/dns/domainconnect';
const consent = 'https://dash.cloudflare.com/domainconnect';
let supportCheck;
let expires = 0;

async function templateSupported() {
  if (!supportCheck || Date.now() >= expires) {
    expires = Date.now() + 60000;
    supportCheck = fetch(provider + template, { redirect: 'error', signal: AbortSignal.timeout(2500) })
      .then(response => response.status === 200).catch(() => false);
  }
  return supportCheck;
}

// Find the actual delegation, including zones such as example.org.tr and
// delegated subzones. DNS answers never select the service receiving the signature.
async function findCloudflareZone(hostname, resolver = dns) {
  const labels = hostname.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const domain = labels.slice(i).join('.');
    let ns;
    try { ns = await resolver.resolveNs(domain); }
    catch (error) {
      if (['ENODATA', 'ENOTFOUND'].includes(error.code)) continue;
      return null;
    }
    if (!ns.length) continue;
    if (!i) return null;
    if (!ns.every(name => /\.ns\.cloudflare\.com\.?$/i.test(name))) {
      // Cloudflare also supports branded authoritative nameservers.
      const discovery = await resolver.resolveTxt('_domainconnect.' + domain).catch(() => []);
      if (!discovery.some(row => row.join('') === 'api.cloudflare.com/client/v4/dns/domainconnect')) return null;
    }
    return { domain, host: labels.slice(0, i).join('.') };
  }
  return null;
}

async function available(tenant) {
  if (!process.env.CF_DOMAIN_CONNECT_KEY_FILE || !eligible(tenant) || tenant.mediaDomain?.phase !== 'dns'
    || !/^ctxhub-[a-f0-9]{48}$/.test(tenant.mediaDomain.proof) || !await templateSupported()) return null;
  return findCloudflareZone(tenant.mediaDomain.hostname);
}

function signedUrl(zone, proof, privateKey) {
  const params = new URLSearchParams({ domain: zone.domain, host: zone.host, verification: proof.slice('ctxhub-'.length),
    redirect_uri: 'https://ctxhub.net/varliklar/medya' });
  const signature = sign('RSA-SHA256', Buffer.from(params.toString()), privateKey);
  params.set('key', 'v1');
  params.set('sig', signature.toString('base64'));
  return consent + template + '/apply?' + params.toString();
}

async function connect(tenant) {
  const zone = await available(tenant);
  if (!zone) throw problem(409, 'Cloudflare ile bağlantı bu alan adı için şu anda kullanılamıyor.');
  const key = await fs.readFile(process.env.CF_DOMAIN_CONNECT_KEY_FILE);
  return { url: signedUrl(zone, tenant.mediaDomain.proof, key) };
}
module.exports = { available, connect, signedUrl, findCloudflareZone };
