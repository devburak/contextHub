import {
  Bars3BottomLeftIcon,
  AtSymbolIcon,
  PhoneIcon,
  HashtagIcon,
  CalendarIcon,
  DocumentArrowUpIcon,
  StarIcon,
  EyeSlashIcon,
  ListBulletIcon,
  CheckCircleIcon,
  RectangleGroupIcon,
  QueueListIcon,
} from '@heroicons/react/24/outline';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

const fieldTypes = [
  {
    type: 'text',
    label: 'Metin',
    icon: Bars3BottomLeftIcon,
    description: 'Tek satırlık metin girişi',
  },
  {
    type: 'textarea',
    label: 'Uzun Metin',
    icon: QueueListIcon,
    description: 'Çok satırlı metin alanı',
  },
  {
    type: 'email',
    label: 'E-posta',
    icon: AtSymbolIcon,
    description: 'E-posta adresi girişi',
  },
  {
    type: 'phone',
    label: 'Telefon',
    icon: PhoneIcon,
    description: 'Telefon numarası girişi',
  },
  {
    type: 'number',
    label: 'Sayı',
    icon: HashtagIcon,
    description: 'Sayısal değer girişi',
  },
  {
    type: 'date',
    label: 'Tarih',
    icon: CalendarIcon,
    description: 'Tarih seçici',
  },
  {
    type: 'select',
    label: 'Açılır Liste',
    icon: ListBulletIcon,
    description: 'Tek seçimli açılır menü',
  },
  {
    type: 'radio',
    label: 'Radyo Buton',
    icon: CheckCircleIcon,
    description: 'Tek seçimli buton grubu',
  },
  {
    type: 'checkbox',
    label: 'Onay Kutusu',
    icon: CheckCircleIcon,
    description: 'Çoklu seçim kutuları',
  },
  {
    type: 'file',
    icon: DocumentArrowUpIcon,
  },
  {
    type: 'rating',
    label: 'Derecelendirme',
    icon: StarIcon,
    description: 'Yıldız puanlama',
  },
  {
    type: 'hidden',
    label: 'Gizli Alan',
    icon: EyeSlashIcon,
    description: 'Görünmeyen veri alanı',
  },
  {
    type: 'section',
    label: 'Bölüm Başlığı',
    icon: RectangleGroupIcon,
    description: 'Form bölümü ayırıcı',
  },
];

export default function FieldPalette({ onFieldAdd, fileUploadStatus, fileUploadStatusError }) {
  const { t } = useTranslation();
  const planAllowed = fileUploadStatus?.planAllowed;

  return (
    <div className="p-4">
      <h3 className="text-sm font-semibold text-gray-900 mb-4">Alan Türleri</h3>
      <div className="space-y-2">
        {fieldTypes.map((fieldType) => {
          const Icon = fieldType.icon;
          const isFile = fieldType.type === 'file';
          const disabled = isFile && planAllowed !== true;
          const upgradeRequired = isFile && planAllowed === false;
          let description = fieldType.description;
          if (isFile) {
            if (upgradeRequired) description = t('formFields.file.upgradeDescription');
            else if (planAllowed) description = t('formFields.file.description');
            else description = t(fileUploadStatusError ? 'formFields.file.unavailable' : 'formFields.file.checking');
          }
          return (
            <div key={fieldType.type}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onFieldAdd(fieldType.type)}
                className="flex w-full items-start rounded-lg border-2 border-gray-200 p-3 text-left transition-colors enabled:hover:border-indigo-500 enabled:hover:bg-indigo-50 disabled:cursor-not-allowed disabled:bg-gray-100"
              >
                <Icon aria-hidden="true" className="h-5 w-5 flex-shrink-0 text-gray-400" />
                <span className="ml-3 min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-sm font-medium text-gray-900">
                      {isFile ? t('formFields.file.label') : fieldType.label}
                    </span>
                    {upgradeRequired && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
                        {t('tenantTabs.upgrade_required')}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block text-xs text-gray-600">{description}</span>
                </span>
              </button>
              {upgradeRequired && (
                <Link to="/faturalandirma" className="ml-3 mt-1 inline-block text-xs font-medium text-indigo-700 underline">
                  {t('formFields.file.viewPlans')}
                </Link>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-6 p-4 bg-blue-50 rounded-lg">
        <h4 className="text-xs font-semibold text-blue-900 mb-2">💡 İpucu</h4>
        <p className="text-xs text-blue-700">
          Forma alan eklemek için yukarıdaki alan türlerinden birine tıklayın.
        </p>
      </div>
    </div>
  );
}
