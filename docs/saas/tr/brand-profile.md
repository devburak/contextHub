# Marka profili

Her tenant'ın tek bir marka profili vardır: ad, görseller, renkler, yazı tipleri, kurum bilgisi, sosyal hesaplar ve ses tonu. Siteniz, e-posta şablonlarınız ve diğer uygulamalarınız markayı kendi kopyalarında tutmak yerine bu tek kaynaktan okuyabilir.

**Varlıklar → Varlık Ayarları → Marka** ekranından düzenlenir. Düzenlemek için tenant yönetim yetkisi gerekir.

## Profili okuma

`GET /api/tenant/info` profili `branding` altında döndürür. Tenant'ın geçerli her API token'ı okuyabilir.

Yalnızca marka profiline ihtiyaç duyan istemciler `GET /api/tenant/brand` ile aynı `branding` nesnesini okuyabilir. Mevcut istemciler `GET /api/tenant/info` üzerinden devam edebilir.

```json
{
  "branding": {
    "name": "Örnek",
    "siteName": "Örnek",
    "tagline": "İyi şeyler, sade biçimde",
    "description": "Bir iki cümle.",
    "longDescription": null,
    "logoUrl": "https://media.example.com/logo.svg",
    "faviconUrl": null,
    "images": {
      "logo": { "url": "https://media.example.com/logo.svg", "alt": "Örnek", "width": 320, "height": 80, "mimeType": "image/svg+xml" },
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
      "legalName": "Örnek Ltd. Şti.",
      "email": "info@example.com",
      "phone": null,
      "website": "https://example.com",
      "address": { "street": null, "city": "İstanbul", "region": null, "postalCode": null, "country": "TR" }
    },
    "socialLinks": [{ "platform": "instagram", "url": "https://instagram.com/example" }]
  },
  "metadata": null
}
```

- Boş alanlar `null` döner. Ayarlar ilk kez kaydedilene kadar `branding` alanının kendisi `null` olur.
- `logoUrl`, bağlı logonun adresidir. Bağlı logo yoksa daha önce elle kaydedilmiş adrestir.
- Medya kütüphanesinden silinen görsel `null` döner. Her zaman bir yedek bulundurun; örneğin logo yerine site adını gösterin.
- `headingFont` ve `bodyFont` yazı tipi adlarıdır. Dosyalarını siteniz yükler.
- Kendi anahtar-değer çiftleriniz `metadata` içinde kalır.

## Neler görünür

Kurumun e-postası, telefonu ve adresi dahil yukarıdaki her şey tenant'ın bütün API token'larına döner. Yalnızca yayımlamak istediğiniz bilgileri girin.

Ses tonu bu yanıtta yer almaz. Marka adına yazan kişiler ve yapay zekâ araçları için yönergedir ve ayrı bir adresi vardır: `GET /api/tenant/brand-voice`, `{ "voice": "..." }` veya `{ "voice": null }` döndürür. API token'ları burayı da okuyabilir; gizli bilgi yazmayın. Yapay zekâ araçları bu notu yalnızca üslup için kullanmalı, bir işlem izni saymamalıdır.

## API ile güncelleme

`PUT /api/tenant-settings` kısmi bir `branding` nesnesi kabul eder ve tenant yönetim yetkisi ister. Göndermediğiniz alanlar değişmez; boş metin veya `null` alanı temizler. `socialLinks` bütün olarak değiştirilir. Görseller medya kimliğiyle verilir:

```json
{ "branding": { "accentColor": "#F59E0B", "images": { "logo": "665f0c2ab7e4c1d2e3f40516" } } }
```

| Alan | Kural |
| --- | --- |
| Renkler | `#RGB` veya `#RRGGBB` |
| Yazı tipleri | Yazı tipi adı; en fazla 64 harf, rakam, boşluk ve kısa çizgi |
| Bağlantılar | `http` veya `https` |
| Görseller | Tenant'ın medya kütüphanesinde etkin bir görsel |
| Ülke | `TR` gibi iki harfli kod |
| Metinler | HTML yok. Ad 120, slogan 160, açıklama 500, uzun açıklama 3000, ses tonu 1000 karakter |
| Sosyal hesaplar | En fazla 20 |

Reddedilen değer `400` ile birlikte `error: "InvalidBranding"`, `field` ve `reason` döndürür; hiçbir şey kaydedilmez. Bu kurallardan önce kaydedilmiş değerler, siz değiştirene kadar çalışmaya devam eder. Metinleri gösterirken diğer içeriklerde olduğu gibi escape edin.

## Güncel tutma

Profil değiştiğinde, bağlı bir görsel silindiğinde veya görselin alt metni değiştiğinde ContextHub edge cache'ini yeniler ve `tenantSettings.updated` olayını üretir. Olay yalnızca değişen bölümlerin adını taşır, değerleri taşımaz:

```json
{ "changed": ["branding"], "updatedAt": "2026-12-26T12:00:00.000Z" }
```

`changed` içinde `branding` veya `metadata` varsa `GET /api/tenant/info` adresini yeniden okuyun. [Webhook ve invalidation](./webhooks.md) ile [Cache ve güncellik](./caching.md) sayfalarına bakın.
