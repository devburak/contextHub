import { useId } from 'react';
import {
  ArrowRight, Book, Calendar, Clock, Download, ExternalLink, FileText, Heart, HelpCircle, Home, Image, Info,
  Languages, Link, Mail, MapPin, Phone, Play, Search, Share2, Star, Tag, User, Users,
} from 'lucide-react';

/** Web sitelerinin tanıdığı ikon adları. Çizimi sitenin teması seçer. */
const ICONS = [
  ['home', 'Ana sayfa', Home], ['info', 'Bilgi', Info], ['phone', 'Telefon', Phone], ['mail', 'E-posta', Mail],
  ['location', 'Konum', MapPin], ['calendar', 'Takvim', Calendar], ['clock', 'Saat', Clock], ['user', 'Kişi', User],
  ['users', 'Kişiler', Users], ['book', 'Kitap', Book], ['document', 'Belge', FileText], ['image', 'Görsel', Image],
  ['play', 'Video', Play], ['search', 'Arama', Search], ['tag', 'Etiket', Tag], ['star', 'Yıldız', Star],
  ['heart', 'Kalp', Heart], ['help', 'Yardım', HelpCircle], ['language', 'Dil', Languages], ['download', 'İndirme', Download],
  ['share', 'Paylaşım', Share2], ['link', 'Bağlantı', Link], ['externalLink', 'Dış bağlantı', ExternalLink], ['arrowRight', 'Ok', ArrowRight],
];

const FILE_LIMIT = 20_000;

/** Menü öğesinin ikonu: hazır listeden ya da özel SVG. */
export default function MenuIconFields({ item, onChange }) {
  const id = useId();
  const icon = item.icon || '';
  const iconSvg = item.iconSvg || '';
  const readFile = async (event) => {
    const file = event.target.files?.[0];
    if (file && file.size <= FILE_LIMIT) onChange({ iconSvg: await file.text() });
    event.target.value = '';
  };

  return (
    <fieldset className="space-y-3">
      <legend className="block text-sm font-medium text-gray-700 mb-2">İkon</legend>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-pressed={!icon && !iconSvg}
          onClick={() => onChange({ icon: '', iconSvg: '' })}
          className={`h-9 rounded-lg border px-3 text-sm ${!icon && !iconSvg ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-300 text-gray-600'}`}
        >
          Yok
        </button>
        {ICONS.map(([name, label, Icon]) => {
          const selected = icon === name && !iconSvg;
          return (
            <button
              key={name}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={selected}
              onClick={() => onChange({ icon: name, iconSvg: '' })}
              className={`flex h-9 w-9 items-center justify-center rounded-lg border ${selected ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-gray-300 text-gray-600'}`}
            >
              <Icon size={18} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {icon && !ICONS.some(([name]) => name === icon) && (
        <p className="text-xs text-gray-500">Kayıtlı ikon adı: {icon}</p>
      )}

      <details open={Boolean(iconSvg)}>
        <summary className="cursor-pointer text-sm text-gray-700">Kendi SVG ikonum</summary>
        <div className="mt-2 space-y-2">
          <label htmlFor={`${id}-svg`} className="sr-only">SVG kodu</label>
          <textarea
            id={`${id}-svg`}
            rows={3}
            value={iconSvg}
            onChange={(event) => onChange({ iconSvg: event.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono text-xs"
            placeholder="<svg viewBox=&quot;0 0 24 24&quot;>...</svg>"
          />
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <input type="file" accept=".svg,image/svg+xml" aria-label="SVG dosyası seç" onChange={readFile} />
            {iconSvg && (
              // Görsel olarak açılan SVG'de betik çalışmaz.
              <img src={`data:image/svg+xml,${encodeURIComponent(iconSvg)}`} alt="İkon önizlemesi" className="h-8 w-8 rounded border border-gray-200 p-1" />
            )}
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={Boolean(item.iconKeepColors)} onChange={(event) => onChange({ iconKeepColors: event.target.checked })} />
            İkon kendi renklerini korusun
          </label>
          <p className="text-xs text-gray-500">
            Tek renkli, sade bir çizim seçin. Kaydederken yalnız çizimin kendisi tutulur, en çok 4 KB. Hazır ikon yerine bu görünür.
          </p>
        </div>
      </details>
    </fieldset>
  );
}
