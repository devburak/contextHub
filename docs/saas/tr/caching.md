# Cache ve güncellik

Uygun içerikleri daha hızlı sunmak ve API trafiğini azaltmak için uygulamanızda katmanlı önbellekleme kullanın. ContextHub edge önbelleği, ContextHub'a ulaşan isteklerin yanıt süresini kısaltır. Bu önbellekten sunulan standart API yanıtı bir istek birimi kullanır.

## Önerilen sıra

```text
request/render deduplication -> 30–60sn uygulama cache'i -> ContextHub Edge Gateway
```

Bir sayfa işlenirken veya tek bir sunucu isteği sırasında oluşan aynı çağrıları birleştirin. Uygun yanıtları uygulamanızda önbelleğe alın. Birden fazla uygulama örneği aynı sonuçları kullanıyorsa Redis veya başka bir paylaşımlı önbellek kullanın. Kendi önbelleğinizden ContextHub'a istek göndermeden sunduğunuz yanıtlar API kotasına yansımaz. Önbellek süresini sınırlayın ve etkilenen kayıtları doğrulanmış webhook'larla yenileyin.

Herkese açık ve paylaşılması güvenli sayfaları ve dosyaları kendi CDN'inizde de önbelleğe alabilirsiniz. Tenant'a veya oturuma özgü yanıtları, erişim sınırlarını koruyan sunucu tarafı önbellekte saklayın. Ölçüm ve limitler için [Kotalar ve kullanım](./quotas.md) sayfasına bakın.

## Cache anahtarı

Temsili değiştiren bütün girdileri ekleyin:

```text
tenant + method + normalize path + normalize query + locale + representation version
```

API token loglanabilir cache key'in parçası olmamalıdır. Authentication sonrasında kararlı tenant namespace üretin.

## Güvenli adaylar

- Published content liste ve slug detay okumaları. `status=published` gönderin; ContextHub edge cache'i bu parametre olmadan istenen içerik listelerini saklamaz.
- Public collection liste, detay ve sınırlandırılmış DSL query'leri.
- Menüler ve public form definition'ları.
- Public tenant branding ve kişiselleştirilmemiş placement definition'ları.

## Asla cache'lemeyin

- Mutation ve form submission.
- Admin session, authentication ve CSRF cevapları.
- Preview, draft, scheduled veya permission hassas içerik.
- `Set-Cookie` içeren cevaplar.
- Kişiselleştirilmiş placement decision'ları.
- Sınırlandırılmamış error veya rate-limit cevapları.

## Invalidation

Doğrulanmış webhook'un etkilediği content ID, eski/yeni slug, liste, search, menu, collection ve placement key'lerini temizleyin. Kesin dependency takibi yoksa global cache yerine sınırlı tenant namespace'i purge edin.

`HIT`, `MISS`, `STALE`, `BYPASS`, age ve origin duration kaydedin. Token ve müşteri içeriğini cache diagnostic'lerinden çıkarın.

[Webhook ve invalidation](./webhooks.md) ile devam edin.
