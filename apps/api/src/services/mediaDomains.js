const dns = require('node:dns/promises');
const { randomBytes, randomUUID } = require('node:crypto');
const { isIP } = require('node:net');
const { Tenant, User, Membership } = require('@contexthub/common');
const { sendNotificationEmail } = require('../utils/mailUtils');
const { eligible } = require('./mediaPresentation');
const { problem, provision, provisionSharedPath, disconnect } = require('./mediaDomainCloudflare');
const { purgeTenantCache } = require('./edgeCachePurgeService');
const contentMarkdown = require('./contentMarkdown/queue');

const target = 'media-domains.ctxhub.net';
const fields = 'slug status plan +mediaHostname +mediaDomain';
const load = id => Tenant.findById(id).select(fields).lean();

function normalizeHost(value) {
  const host = String(value || '').trim().toLowerCase();
  const labels = host.split('.');
  if (host.length > 240 || labels.length < 3 || isIP(host) || !/^[a-z]{2,63}$/.test(labels.at(-1))
    || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    || host.endsWith('.ctxhub.net')) throw problem(400, 'Geçerli bir medya alt alan adı girin.');
  return host;
}

function describe(tenant) {
  const d = tenant.mediaDomain;
  return { eligible: eligible(tenant), hostname: d?.hostname || null, activeHostname: tenant.mediaHostname || null,
    prefix: d?.prefix || null, phase: d?.phase || 'none', records: d && !d.parentTenantId ? [
      { type: 'CNAME', name: d.hostname, value: target },
      ...(d.dnsRecords || []),
      ...(d.proof ? [{ type: 'TXT', name: '_ctxhub-media.' + d.hostname, value: d.proof }] : []),
    ] : [] };
}

async function dnsRecords(lookup) {
  try { return await lookup; } catch (error) {
    if (['ENOTFOUND', 'ENODATA'].includes(error.code)) return [];
    throw problem(503, 'DNS sunucusuna ulaşılamadı. Tekrar deneyin.', 'MediaDomainDnsUnavailable');
  }
}

async function verifyDns(domain, resolver = dns) {
  const [cnames, txt] = await Promise.all([
    dnsRecords(resolver.resolveCname(domain.hostname)),
    dnsRecords(resolver.resolveTxt('_ctxhub-media.' + domain.hostname)),
  ]);
  const cnameOK = cnames.some(s => s.toLowerCase().replace(/\.$/, '') === target);
  const txtOK = txt.some(row => row.join('') === domain.proof);
  if (!cnameOK && !txtOK) throw problem(409, 'CNAME ve TXT kayıtları bekleniyor.', 'MediaDomainDnsPending');
  if (!cnameOK) throw problem(409, 'CNAME kaydı bekleniyor.', 'MediaDomainCnamePending');
  if (!txtOK) throw problem(409, 'TXT kaydı bekleniyor.', 'MediaDomainTxtPending');
}

// Connector updates replace the zone's entire list. Serialize writers across
// API processes. Each provider call has a bounded timeout below the lease.
async function exclusive(fn) {
  const locks = Tenant.db.collection('media_domain_locks');
  const owner = randomUUID();
  try {
    await locks.updateOne({ _id: 'zone', $or: [{ expires: { $lte: new Date() } }, { owner }] },
      { $set: { owner, expires: new Date(Date.now() + 240000) } }, { upsert: true });
  } catch (e) {
    if (e.code === 11000) throw problem(409, 'Başka bir alan adı işlemi sürüyor. Biraz sonra tekrar deneyin.');
    throw e;
  }
  try { return await fn(); } finally { await locks.deleteOne({ _id: 'zone', owner }); }
}

async function purge(id) {
  // Markdown files contain media addresses, so they follow the hostname too.
  contentMarkdown.relatedChanged(id);
  try { await purgeTenantCache(id); } catch { console.warn('[media domains] Tenant cache purge failed', String(id)); }
}

async function removeBinding(tenant) {
  const id = tenant._id;
  const domain = tenant.mediaDomain;
  await Tenant.updateOne({ _id: id }, { $unset: { mediaHostname: 1 }, $set: { 'mediaDomain.phase': 'removing' } });
  await purge(id);
  if (!domain.parentTenantId) {
    const children = await Tenant.find({ 'mediaDomain.parentTenantId': String(id) }).select(fields).lean();
    for (const child of children) await removeBinding(child);
  }
  await disconnect(tenant);
  if (domain.parentTenantId) await Tenant.updateOne({ _id: domain.parentTenantId, 'mediaDomain.hostname': domain.hostname },
    { $pull: { 'mediaDomain.reservedPrefixes': domain.prefix } });
  await Tenant.updateOne({ _id: id }, { $unset: { mediaDomain: 1 } });
}

// Operator-only delegation. Both tenant IDs and a known existing object are
// required; owners cannot claim a path on somebody else's hostname via the API.
async function shareMediaPath(parentId, childId, prefix, verifyOrigin) {
  if (String(parentId) === String(childId) || !/^[a-z][a-z0-9-]{0,62}$/.test(prefix) || typeof verifyOrigin !== 'function') {
    throw problem(400, 'Geçersiz medya yolu.');
  }
  return exclusive(async () => {
    const [parent, child] = await Promise.all([load(parentId), load(childId)]);
    const host = parent?.mediaHostname;
    if (!eligible(parent) || !eligible(child) || !host || parent.mediaDomain?.phase !== 'active' || parent.mediaDomain.parentTenantId
      || !/^[a-z0-9_-]+$/i.test(child.slug)) throw problem(409, 'Paylaşım için etkin iki varlık ve doğrulanmış bir kök alan adı gerekir.');
    const binding = { hostname: host, prefix, parentTenantId: String(parentId), phase: 'mounting' };
    if (child.mediaDomain && (child.mediaDomain.parentTenantId !== binding.parentTenantId || child.mediaDomain.prefix !== prefix
      || child.mediaDomain.hostname !== host || child.mediaDomain.phase === 'removing')) throw problem(409, 'Varlığın başka bir bağlantısı var.');
    if (await Tenant.exists({ _id: { $ne: childId }, 'mediaDomain.hostname': host, 'mediaDomain.prefix': prefix })) {
      throw problem(409, 'Medya yolu başka bir varlığa bağlı.');
    }
    if (!child.mediaDomain) await Tenant.updateOne({ _id: childId }, { $set: { mediaDomain: binding } });
    await Tenant.updateOne({ _id: parentId }, { $addToSet: { 'mediaDomain.reservedPrefixes': prefix } });
    await provisionSharedPath(child, host, prefix);
    await verifyOrigin();
    const result = await Tenant.updateOne({ _id: childId, plan: child.plan, status: 'active', 'mediaDomain.parentTenantId': String(parentId) },
      { $set: { mediaHostname: host, 'mediaDomain.phase': 'active' } });
    if (!result.matchedCount) throw problem(409, 'Varlığın aboneliği değişti.');
    await Promise.all([purge(parentId), purge(childId)]);
    return describe(await load(childId));
  });
}

async function change(id, action, value) {
  return exclusive(async () => {
    const tenant = await load(id);
    if (!tenant) throw problem(404, 'Varlık bulunamadı.');
    if (action === 'reconcile') {
      if (eligible(tenant) && tenant.mediaDomain?.phase !== 'removing') return;
      action = 'remove';
    }
    if (action !== 'remove' && !eligible(tenant)) throw problem(403, 'Medya alan adı ücretli hesaplarda kullanılabilir.');
    const d = tenant.mediaDomain;
    if (action === 'start') {
      const hostname = normalizeHost(value);
      if (d && d.hostname !== hostname) throw problem(409, 'Önce mevcut alan adı bağlantısını kaldırın.');
      if (!d) await Tenant.updateOne({ _id: id }, { $set: { mediaDomain: {
        hostname, proof: 'ctxhub-' + randomBytes(24).toString('hex'), phase: 'dns',
      } } });
    } else if (action === 'remove' && d) {
      if (action === 'remove' && eligible(tenant) && d.reservedPrefixes?.length && d.phase !== 'removing') {
        throw problem(409, 'Bu alan adını kullanan alt yolları önce ilgili varlıklardan kaldırın.');
      }
      await removeBinding(tenant);
    } else if (action === 'verify') {
      if (d?.parentTenantId) return describe(tenant);
      if (!d || d.phase === 'removing') throw problem(409, 'Önce alan adı bağlantısını hazırlayın.');
      if (tenant.mediaHostname === d.hostname) return describe(tenant);
      await verifyDns(d);
      const conflict = await Tenant.exists({ _id: { $ne: id }, $or: [
        { 'mediaDomain.hostname': d.hostname, 'mediaDomain.claimed': true }, { mediaHostname: d.hostname },
      ] });
      if (conflict) throw problem(409, 'Alan adı başka bir varlığa bağlı.');
      const save = async patch => {
        await Tenant.updateOne({ _id: id }, { $set: Object.fromEntries(Object.entries(patch).map(([k,v]) => ['mediaDomain.' + k, v])) });
        Object.assign(d, patch);
      };
      await save({ claimed: true });
      if (await provision(tenant, save)) {
        const active = await Tenant.updateOne({ _id: id, plan: tenant.plan, status: 'active' },
          { $set: { mediaHostname: d.hostname, 'mediaDomain.phase': 'active' } });
        if (!active.matchedCount) throw problem(409, 'Abonelik değişti. Durumu yeniden kontrol edin.');
        await purge(id);
      }
    }
    return describe(await load(id));
  });
}

async function emailInstructions(id) {
  const tenant = await load(id);
  if (!eligible(tenant) || !tenant.mediaDomain || tenant.mediaDomain.parentTenantId) throw problem(403, 'Önce ücretli bir varlık için alan adı ekleyin.');
  const last = new Date(Date.now() - 5 * 60000);
  const claimed = await Tenant.updateOne({ _id: id, 'mediaDomain.hostname': tenant.mediaDomain.hostname,
    $or: [{ 'mediaDomain.mailAt': { $exists: false } }, { 'mediaDomain.mailAt': { $lte: last } }] },
    { $set: { 'mediaDomain.mailAt': new Date() } });
  if (!claimed.modifiedCount) throw problem(429, 'Tekrar göndermek için beş dakika bekleyin.');
  const owners = await Membership.find({ tenantId: id, role: 'owner', status: 'active' }).select('userId').lean();
  const users = await User.find({ _id: { $in: owners.map(m => m.userId) } }).select('email language').lean();
  const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const records = describe(tenant).records.map(r => '<p><code>' + [r.type, r.name, r.value].map(escape).join(' &nbsp; ') + '</code></p>').join('');
  const results = await Promise.allSettled(users.filter(u => u.email).map(u => {
    const en = u.language === 'en';
    const instructions = en ? 'Add the following records at your DNS provider. Use DNS only for the CNAME. Then select Verify in Asset settings → Media files.'
      : 'DNS sağlayıcınızda aşağıdaki kayıtları ekleyin. CNAME için proxy özelliğini kapatın. Ardından Varlık ayarları → Medya dosyaları sekmesinde Doğrula düğmesine basın.';
    return sendNotificationEmail(u.email, en ? 'ContextHub media domain setup' : 'ContextHub medya alan adı kurulumu', '<p>' + instructions + '</p>' + records, id);
  }));
  if (!results.length || results.some(r => r.status !== 'fulfilled')) throw problem(502, 'E-posta tüm varlık sahiplerine ulaştırılamadı.');
  return { recipients: results.length };
}

// Recover interrupted removals and revoke edge bindings after a downgrade.
async function reconcile() {
  const rows = await Tenant.find({ 'mediaDomain.hostname': { $exists: true }, $or: [
    { plan: 'free' }, { status: { $ne: 'active' } }, { 'mediaDomain.phase': 'removing' },
  ] }).select('_id').limit(20).lean();
  for (const row of rows) {
    try { await change(row._id, 'reconcile'); } catch (err) { if (err.statusCode !== 409) console.warn('[media domains] Cleanup pending', String(row._id)); }
  }
}
module.exports = { shareMediaPath, load, describe, change, emailInstructions, reconcile, normalizeHost, verifyDns };
