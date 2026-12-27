# Asistanı sitenize bağlayın

Claude, ChatGPT veya MCP destekleyen başka bir asistanı ContextHub Cloud sitenize bağlayabilirsiniz. Asistan içeriklerinizi okur, taslak hazırlar ve izin verirseniz yayınlar. Bütün planlarda kullanılabilir.

```text
https://mcp.ctxhub.net/mcp
```

Bağlantıyı yalnızca sitenin sahibi (`owner`) kurabilir. Önce bir deneme sitesiyle veya **Yalnız okusun** seçeneğiyle başlamanızı öneririz.

## Claude

1. [Bağlayıcılar](https://claude.ai/customize/connectors) sayfasında **Add**, ardından **Add custom connector** seçin.
2. Yukarıdaki adresi yapıştırıp devam edin. Giriş yöntemi OAuth olarak görünmelidir; ek bilgi girmeniz gerekmez.
3. Bağlayıcıyı ekleyip **Connect** düğmesine basın.
4. Sohbette **+** menüsündeki **Connectors** bölümünden bağlayıcıyı açın.

Team ve Enterprise planlarında bağlayıcıyı önce organizasyon sahibi ekler, sonra herkes kendi hesabıyla bağlanır. Güncel adımlar için [Claude yardım sayfasına](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) bakın.

Claude Code için:

```bash
claude mcp add --transport http ctxhub https://mcp.ctxhub.net/mcp
```

Ardından Claude Code içinde `/mcp` yazıp `ctxhub` için giriş yapın.

## ChatGPT

1. Web'de [Plugins](https://chatgpt.com/plugins) sayfasını açın, artı düğmesinden **Add custom MCP server** seçin.
2. Bir ad verin, **Server URL** alanına yukarıdaki adresi yazın ve kimlik doğrulama için **OAuth** seçin.
3. Uyarıyı okuyup onaylayın ve oluşturun.
4. Sohbette `@` yazarak eklediğiniz bağlantıyı seçin.

ChatGPT'nin özel sunucularda taslak yazmasına izin vermesi ChatGPT planınıza bağlıdır; bazı planlar yalnızca okur. Güncel durum için [ChatGPT yardım sayfasına](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) bakın.

## Onay sayfası

Bağlanırken ContextHub paneli açılır. Gerekirse giriş yapın, siteyi seçin ve asistanın ne yapabileceğine karar verin:

| Seçenek | Asistan ne yapabilir? |
| --- | --- |
| Yalnız okusun | İçerik, kategori, etiket, medya, koleksiyon, menü ve form listelerini görür |
| Okusun ve taslak hazırlasın | Ayrıca içerik taslağı oluşturur ve düzenler; yayındaki hiçbir şeyi değiştiremez |
| Okusun, yazsın ve yayınlasın | Ayrıca yayınlar ve yayındaki içeriği değiştirir |

Varsayılan seçenek taslaktır. Bağlantı yalnızca düğmede adı yazan site için geçerlidir; başka bir site için ayrıca bağlanın. Asistan içerik silemez, dosya yükleyemez ve form yanıtlarını göremez.

Yalnızca bağlantıyı az önce siz başlattıysanız onaylayın. Uygulamanın adını ve erişimin gönderileceği adresi kontrol edin.

## Deneyin

- "Son beş yazımı listele."
- "Şu notlardan bir blog yazısı taslağı hazırla: ..."
- "Taslaktaki başlığı kısalt ve özet ekle."

Taslaklar panelde **İçerikler** bölümünde görünür. Yayınlamadan önce okuyun; asistanlar hata yapabilir.

## Bağlantıyı kesme

Bağlantı 90 gün sürer, sonra yeniden bağlanmanız gerekir. Daha önce kesmek için **Varlık Ayarları → API Token Yönetimi** bölümünde adı "Asistan" ile başlayan token'ı silin. Bağlantıyı yalnızca asistan uygulamasından kaldırmak bu token'ı silmez.

## Kota ve veri

- Asistanın istekleri aylık API kotanızdan sayılır. Bkz. [Kotalar](./quotas.md).
- Asistanın okuduğu içerik, kullandığınız asistan hizmetine gönderilir ve onun koşullarına tabidir.

## Sorun giderme

| Durum | Ne yapmalı? |
| --- | --- |
| "Asistanı yalnız sitenin sahibi bağlayabilir" | Sahibi olduğunuz bir site seçin veya bağlamayı site sahibinden isteyin |
| İsteğin süresi doldu | Onay sayfası 10 dakika geçerlidir; bağlanmayı asistandan yeniden başlatın |
| Asistan yazamıyor veya yayınlayamıyor | Bağlantıyı kesin ve gereken seçenekle yeniden bağlanın |
| Asistan yeniden giriş istiyor | Token silinmiş veya 90 gün dolmuş olabilir; yeniden bağlanın |

Kendi uygulamanızı geliştiriyorsanız [AI asistanları ve MCP](./ai-mcp.md) sayfasına bakın.
