# ContextHub Plugin API

Bu belge public runtime plugin sozlesmesinin normatif ozetidir. Plugin kaynaklari
guvenilir deploy girdisidir; request veya tenant ayarindan modul yolu kabul edilmez.

## Yukleme

`CTXHUB_PLUGINS`, plugin manifest dosyalarinin mutlak yollarini JSON dizi olarak alir:

```env
CTXHUB_PLUGINS=["/opt/ctxhub/plugins/example/plugin.manifest.json"]
```

Bos veya tanimsiz deger community runtime davranisini degistirmez. Host tum
manifestleri boot sirasinda dogrular; surum, route, permission, feature veya consumer
cakismasinda process fail-fast durur.

## Runtime surumu

Guncel public extension contract'i:

- API version: `1`
- API revision: `16`
- Admin API version/revision: `1/4`
- Domain event schema version: `1`

Major `version` kirici degisikliklerde, `revision` ayni major icindeki geriye uyumlu
eklemelerde artar. Plugin manifesti ihtiyac duydugu minimum revision'i `apiRevision`
ile bildirir.

## Entrypoint

Manifest `entrypoints.api` ile ESM veya CJS modulunu gosterir. Modul en az
`registerApi` export etmelidir. Manifest consumer bildiriyorsa `registerConsumers` da
zorunludur:

```js
export async function registerApi(app, context) {}

export async function registerConsumers(context) {
  context.events.register('example-consumer', {
    types: ['content.updated'],
    batchSize: 100,
    maxAttempts: 8,
    initialPosition: 'latest',
    retry: {
      baseDelayMs: 1000,
      maxDelayMs: 300000,
      multiplier: 2,
    },
    async handle(events) {},
  })
}
```

API ve consumer process'leri ayni manifesti ayri ayri yukler. Process-ici kayitlar
paylasilmaz.

## Context

Context dondurulmus, dar ve versioned bir yuzeydir:

```js
{
  version,
  revision,
  plugin: { name, version },
  events,
  sources,
  auth,
  entitlements,
  settings,
  secrets, // only with tenant.secrets.manage
  apiTokens, // only with tenant.api-tokens.issue
  sessions, // only with user.sessions.read, only in the API process
  siteTokens, // only with tenant.site-tokens.manage, only in the API process
  accountDeletion, // only with user.deletion.review
  userNotices, // only with user.notify
  ownerNotices, // only with tenant.owners.notify
  menus, // only with tenant.menus.edit, only in the API process
  log,
}
```

`context.sources` API revision 2 ile eklenmistir:

```js
await context.sources.getContentSnapshot({ tenantId, contentId })
await context.sources.getCollectionEntrySnapshot({
  tenantId,
  collectionKey,
  entryId,
})
```

Her iki metod da tenant sinirini sorguda uygular, kaynak yoksa `null` doner ve lifecycle
status'unu filtrelemez. Plugin `published/draft/archived` kararini kendi yetkili
politikasiyla verir. Content snapshot kategori/etiket etiketlerini ve custom field
definition metadata'sini; collection snapshot normalize `data` ve enum `dataLabels`
alanlarini tasir. Raw Mongoose model, Mongo client veya credential aciga cikmaz.

Source facade salt okunurdur. Plugin kaynak Content/CollectionEntry kayitlarini bu
yuzeyden olusturamaz, guncelleyemez veya silemez.

`context.auth` ve `context.settings` API revision 3 ile eklenmistir. Auth facade
yalniz manifestte bildirilen izinler icin session/JWT guard'i uretir; tenant ve user
kimligini dogrulanmis request context'inden verir. Settings facade plugin adiyla
namespace edilmis, tenant-scoped JSON ayarlarini optimistic revision kontroluyle
okur/yazar. Raw model veya baska plugin namespace'i aciga cikmaz.

API revision 4 `context.entitlements` facade'ini ekler. Plugin yalniz manifestinde
bildirdigi feature key'ler icin guard uretebilir; aktif tenant planinda feature yoksa
route `403 FeatureNotEntitled` doner. Commercial feature key'leri public core'da sabitlenmez.

API revision 5, varsayilan plugin yuzeyini genisletmeden manifest capability'leri
ekler. `tenant.backup.export` capability'sini acikca bildiren trusted plugin su salt
okunur metodlari alir:

```js
context.sources.streamTenantBackupRecords({ tenantId })
context.sources.listTenantBackupFiles({ tenantId })
context.sources.openTenantBackupFile({ tenantId, key })
```

Export edilen veritabani kayitlari Mongo Extended JSON bicimindedir. Her sorgu
`tenantId` filtresini uygular; media key'i hem tenant-scoped Media kaydiyla hem de
tenant slug prefix'iyle dogrulanir. Facade baska tenant kaydi veya storage key'i
gorurse islemi fail-closed sonlandirir.

`tenant.secrets.manage`, plugin'e `context.secrets` kasasini verir. Secret deger AES-256-GCM
ile sifrelenir ve tenant ID + plugin adi + key authenticated additional data (AAD)
olarak baglanir. `tenant.settings.enumerate` yalniz plugin'in kendi setting key'i olan
tenant ID'lerini listeler; baska plugin namespace'ini goremez. Bu uc capability
manifestte yoksa ilgili metodlar context'e hic eklenmez.

API revision 6, hosted tenant restore icin `tenant.backup.restore` capability'sini
ekler. Bu capability yalniz trusted backup plugin'ine tenant-scoped database ve media
yazma facade'i verir:

```js
context.restore.getTenant({ tenantId })
context.restore.findPopulatedCollections({ tenantId, collections })
context.restore.checkIdentity({ collection, id, tenantId })
context.restore.upsert({ collection, id, tenantId, document })
context.restore.delete({ collection, id, tenantId })
context.restore.getMediaTarget({ tenantId })
context.restore.putFile({ tenantId, key, body, contentType, contentLength })
context.restore.deleteFile({ tenantId, key })
```

Facade yalniz allowlist'teki tenant-owned CMS koleksiyonlarini kabul eder. Tenant,
User, Membership, Role, token, billing ve operasyonel kayitlar yazilamaz; user referansi
iceren dokumanlar core tarafinda da fail-closed reddedilir. Media key'i hedef tenant
slug prefix'i ile eslesmelidir. Mongo veya R2 credential'i plugin'e aciga cikmaz.

API revision 7, `tenant.sources.index` capability'si ile `context.indexing` facade'ini
ekler (`allocateSequence`, `scanSources`).

API revision 8:

- Backup export'una ve `context.restore` allowlist'ine `tenanttextfiles` (`llms.txt`,
  `llms-full.txt`) eklenir. Bu kayitlar `_id` ile degil dosya adiyla eslesir; public
  kopya restore'dan sonra core worker'i tarafindan yeniden yazilir.
- Export, kayitlarin yalniz restore'da veya referans olarak kullanilan alanlarini tasir.
- Plugin modulu istege bagli `purgeTenant(context, { tenantId })` export edebilir.
  `pnpm cron:tenant-purge`, saklama suresi dolan tenant'in kayitlarini silmeden once bu
  fonksiyonu cagirir. Plugin MongoDB disinda tuttugu veriyi burada siler. Fonksiyon
  tekrar calistirilabilir olmalidir: hata verirse o tenant'in hicbir kaydi silinmez,
  sonuc `extension_purge_failed` olur ve sonraki calisma yeniden dener. Cron process'i
  API ile ayni plugin manifest ve plugin ortam degiskenlerini almalidir.
  Yuklu veya zorunlu tutulan `semantic-search` eklentisinde bu fonksiyon yoksa
  cron, tenant kayitlarina dokunmadan durur.

API revision 9, `tenant.api-tokens.issue` capability'si ile `context.apiTokens`
facade'ini ekler:

```js
const { id, token, expiresAt } = await context.apiTokens.issue(request, {
  name, role, scopes, canPublish, expiresInDays,
})
```

Token yalniz dogrulanmis bir owner oturumunun kendi tenant'i icin uretilir; API token'i
ile veya baska bir rolle cagrilamaz. Rol en fazla `editor`, scope `read`/`write`, sure
1-365 gundur; `canPublish` acikca verilir. Deger yalniz bu cevapta doner. Token panelin
token listesinde gorunur ve oradan silinir.

Yayinlama yetkisi olmayan (`canPublish: false`) token, yazma route'larina varsayilan
olarak erisemez. Ziyaretcinin gordugu hicbir seyi degistirmeyen bir plugin route'u
bunu Fastify route config'inde bildirir: `config: { allowsDraftWrites: true }`.

API revision 10, `user.sessions.read` capability'si ile `context.sessions` facade'ini
ekler. Plugin bununla panel oturumunu kendi sunucusuna tasir:

```js
app.post('/open', { preHandler: context.sessions.guard }, async (request) => {
  const { reference, tenantId } = context.sessions.open(request)
})
const session = await context.sessions.read(reference, { tenantId })
// null | { user, expiresAt, tenants: [{ id, name, slug, plan, permissions, writable }] }
```

`guard`, aktif tenant'i ne olursa olsun giris yapmis her kullaniciyi kabul eder.
`reference` imzalidir ve panel API'sinde oturum yerine gecmez. Tenant degistirince
bozulmaz; cikis, hesabin kapanmasi veya panel oturumunun suresinin dolmasiyla `read`
`null` doner. `permissions` yalniz plugin'in kendi manifest izinlerini tasir ve her
cagrida guncel rolden okunur.

Ayni revision'da manifest su istege bagli alanlari alir:

- `permissionGroup`: `{ label, permissions: { izin: etiket } }`. Izinler panelin Roller
  sayfasinda bu adla gorunur ve ozel rollere verilebilir.
- `rolePermissions`: `{ admin: [...], editor: [...] }`. Plugin yukluyken sistem rollerine
  eklenir; ozel roller degismez.
- `roles`: `[{ key, name, description, baseRole, permissions }]`. Yeni bir sistem rolu.
  `baseRole` rolunun seviyesini ve izinlerini alir, `owner` olamaz.

Bu alanlar yalniz `permissions` icinde bildirilen izinleri kullanabilir.

API revision 11, `tenant.site-tokens.manage` capability'si ile `context.siteTokens`
facade'ini ekler. `user.sessions.read` capability'sini de ister. Bir kisiye degil bir
web sitesine ait API token'lari icindir:

```js
const issued = await context.siteTokens.issue({
  session, tenantId, reference, permission, uses, name,
}) // null | { id, token, uses }
const changed = await context.siteTokens.setUses({ session, tenantId, reference, permission, uses })
const { revoked } = await context.siteTokens.revoke({ tenantId, reference })
```

- `session`, `context.sessions.open` ile alinan referanstir; oturum bittiyse sonuc `null`
  olur. Kisi, plugin'in bildirdigi `permission` iznine sahip olmalidir.
- `reference` plugin'in site kimligidir. Yeni token ayni `reference` icin oncekini bitirir.
- Token'in suresi yoktur ve onu baslatan kisinin hesabina bagli degildir. Panelin token
  listesinde gorunmez, yalniz plugin degistirir ve bitirir.
- Token her zaman yayindaki icerigi, kategori, etiket, galeri ve marka bilgisini okur.
  `GET /api/placements` ona yalniz aktif placement'larin adini ve gorunum turlerini,
  `GET /api/menus` yalniz aktif menuleri, ogeleri olmadan verir.
  `uses` bunu genisletir: `forms:submit` form gonderir, bir plugin izni ise o izni isteyen
  route'u acar. Kisi kendisinde olmayan bir plugin iznini veremez.
- Site sunucusu form gonderirken ziyaretcinin adresini `X-Visitor-IP`, tarayici bilgisini
  `User-Agent` ve `Accept-Language` ile iletir. Gonderim sinirlari boylece ziyaretci basina
  isler. `X-Visitor-IP` baska token'larda dikkate alinmaz.
- Hatalarin `code` alani `EXTENSION_SITE_TOKEN_` ile baslar: `INVALID`, `FORBIDDEN`,
  `USE_NOT_HELD`, `NOT_FOUND`, `USE_UNAVAILABLE`.

Bu token'lar yalniz bunu bildiren route'lara erisir. Bir plugin route'u bunu Fastify route
config'inde yapar: `config: { tokenUse: 'plugin.permission' }`.

API revision 12, `context.sessions.read` cagrisina `grantable` secenegini ekler ve
`tenant.site-tokens.manage` capability'sini ister. Plugin, kisinin hangi izinleri bir site
token'ina verebilecegini token istemeden once ogrenir:

```js
const session = await context.sessions.read(reference, { grantable: ['other-plugin.permission'] })
session.tenants[0].grantable // kisinin sahip oldugu izinler; yuklu olmayan plugin'inki cikmaz
```

Ayni revision site token'larina `media:list` kullanimini ekler: `GET /api/media` bu
token'a yalniz aktif ve herkese acik gorselleri, saklama bilgisi olmadan dondurur. Medya
kutuphanesinde yayinlanmamis iceriklerin gorselleri de bulundugu icin `published:read`
bunu kapsamaz. Veren kiside `media:view` izni olmalidir.

API revision 13, `tenant.owners.notify` capability'si ile `context.ownerNotices`
facade'ini ekler. Plugin, tenant sahiplerine hesaplariyla ilgili bir e-posta yollar:

```js
const { recipients, delivered } = await context.ownerNotices.send({
  tenantId,
  messages: {
    tr: { subject, paragraphs: ['...'], action: { label: 'Planlari gor', path: '/faturalandirma' } },
    en: { subject, paragraphs: ['...'] },
  },
})
```

- Metni plugin yazar, alicilari core secer: aktif sahipler ve farkliysa fatura e-postasi.
  Plugin hicbir adresi gormez. Herkese kendi dilindeki metin gider.
- `paragraphs` duz metindir. `action` istege baglidir ve yalniz panelin bir sayfasina gider.
- Ayni bildirimin iki kez gitmemesi plugin'in sorumlulugudur.

API revision 14, `tenant.menus.edit` capability'si ile `context.menus` facade'ini ekler.
`user.sessions.read` capability'sini de ister. Plugin'in sunucusu bir kisinin adina menu
okur ve duzenler:

```js
const listed = await context.menus.list({ session, tenantId, permission })
// null | { canCreate, canUpdate, menus: [{ id, name, slug, location, status, version, items }] }
await context.menus.save({ session, tenantId, permission, menuId, version, items })
await context.menus.create({ session, tenantId, permission, name, location, items, copyOf })
```

- Kiside plugin'in bildirdigi `permission` ile birlikte panelin istedigi menu izni
  (`menus:view`, `menus:update`, `menus:create`) olmalidir. Oturum bittiyse sonuc `null` olur.
- `items` ic ice listedir: `{ id?, title, badge?, link?, children? }`. `link`, `{ type: 'custom', url, newTab? }`
  ya da `{ type: 'category' | 'content' | 'entry', id, newTab? }` olur. `id` tasiyan ogenin verilmeyen
  alanlari (ikon, gorunurluk, baglanti) oldugu gibi kalir, listede olmayan oge silinir.
- `version`, duzenlenen menunun surumudur. Menu bu arada degistiyse kaydedilmez.
- `copyOf` verilirse `items` icindeki kimlikler o menununkilerdir ve yeni menuye kopyalanir.
- Hatalarin `code` alani `EXTENSION_MENU_` ile baslar: `INVALID`, `FORBIDDEN`, `NOT_FOUND`,
  `CHANGED`, `READ_ONLY`.

API revision 15, `user.deletion.review` capability'si ile `context.accountDeletion` facade'ini
ekler. Kisi hesabini silmeden once plugin, hesapla birlikte neyin kaybedilecegini soyler:

```js
context.accountDeletion.register(async ({ userId }) => null | {
  tr: { title, paragraphs: ['...'], acknowledgement: 'Kaybedecegimi anladim.' },
  en: { title, paragraphs: ['...'], acknowledgement: 'I understand.' },
})
```

- `null` donerse uyari gosterilmez. Donen metin hesap silme penceresinde kendi onay kutusuyla
  cikar ve onaylanmadan hesap silinmez. Kontrolu API de yapar.
- Onay gorulen metne baglidir. Metin bu arada degistiyse kisi yeni metni gorur ve yeniden onaylar.
- Fonksiyon hata verirse hesap silinmez, kisi sonra yeniden dener.
- Hesap silinince plugin'in kendi kayitlarina dokunulmaz.

API revision 16, `user.notify` capability'si ile `context.userNotices` facade'ini ekler. Plugin,
bir kisiye kendisiyle ilgili bir e-posta yollar:

```js
const { delivered } = await context.userNotices.send({ userId, messages: { tr, en } })
```

`messages`, `context.ownerNotices` ile aynidir. Plugin adresi gormez. Hesap aktif degilse
`delivered: false` doner. Gonderim hatasi plugin'e iletilir, yeniden denemek plugin'in isidir.

API revision 17, bir API token'ina plugin izinlerinin adiyla verilmesini ve o token'in
plugin'in kendi sunucusuna tasinmasini ekler:

```js
context.apiTokens.grantable(['studio.view'])          // yuklu plugin'lerin izinleri
await context.apiTokens.issue(request, { ..., permissions: ['studio.view'] })

app.get('/open-token', { preHandler: context.sessions.tokenGuard }, async (request) =>
  context.sessions.openToken(request))                // null | { reference, tenantId }
```

`openToken`, token'a plugin'in hicbir izni adiyla verilmemisse `null` doner; rolunden gelen
izin sayilmaz. `reference` birkac dakika gecerlidir ve yalniz `sessions.read` kabul eder.
`read` her cagrida token'i ve onu olusturan kisinin guncel rolunu denetler: yalniz token'in
tenant'i ve ikisinde de bulunan izinler doner, token silinince `null` doner.

Admin API revision 3, community fallback'li `virtual:ctxhub-plugins` girisini,
plugin page/menu kaydina ek olarak tenant tab, content-search ve content-editor panel
katkilarini ve bunlarin fail-fast kontrolunu ekler. Hosted composition
commercial admin kaynagini local workspace'ten verir; private npm registry gerekmez.

Admin API revision 4, Profil sayfasina sekme ekleyen `profileTabs` katkisini ekler:

```js
profileTabs: [{
  id: 'example',                 // adreste #example olarak gorunur
  label: (language) => 'Ornek',
  order: 10,
  load: async () => data,        // null donerse ya da hata verirse sekme gorunmez
  Content,                       // { data, reload, user, memberships, language }
  Summary,                       // istege bagli, { data, language }; basliktaki dugmenin icerigi
  Icon,                          // istege bagli, className alir
}]
```

Sekme, kisi bazinda yuklenir ve Uyelikler'den once yer alir. `/profile?tab=example` da sekmeyi acar.

## Istek birimi

Tenant kotasi istek birimiyle sayilir. Varsayilan maliyet 1'dir. Pahali bir route,
maliyetini Fastify route config'inde 1-100 arasi tamsayi olarak bildirir:

```js
app.post('/query', { preHandler, config: { usageUnits: 5 } }, handler)
```

Bildirilen maliyet yalniz basarili (`< 400`) API token veya anonim isteklere uygulanir;
hatali yanit 1 birimdir. Admin oturumu ile yapilan istekler ve `401` yanitlari sayilmaz.
Gecersiz deger 1 kabul edilir. Bu alani tanimayan eski core surumleri degeri yok sayar.

## Guvenlik siniri

- Manifest yollarini yalniz deploy composition belirler.
- Pluginler guvenilir uygulama kodudur; host bir guvenlik sandbox'i degildir.
- Private plugin core ic servis/model dosyalarini import etmemeli, yalniz context
  facade'larini kullanmalidir.
- Secret degerleri manifest, Git, log veya public health cevabina yazilmaz.
- Manifest permission guard'i revision 3, plan feature entitlement guard'i revision
  4'tedir. Authenticated commercial route'lar hem permission hem entitlement uygular.
- Public tenant aramasi ayrica opt-in, public entitlement ve rate limit tamamlanana
  kadar kapali kalir.
