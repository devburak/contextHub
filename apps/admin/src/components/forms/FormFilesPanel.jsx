import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowDownTrayIcon, ChevronDownIcon, EyeIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import { getFormFileStats, getResponseFileDownload, listFormFiles } from '../../lib/api/forms';
import {
  FILE_CATEGORY_LABELS,
  describeFileError,
  describeFileState,
  describeScanStatus,
  formatBytes,
} from './formFileUtils';

const formatDay = (value) => (value
  ? new Date(value).toLocaleDateString('tr-TR', { year: 'numeric', month: 'short', day: 'numeric' })
  : '-');

function StatCard({ label, bucket, hint }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4">
      <p className="text-xs font-medium text-gray-500">{label}</p>
      <p className="mt-1 text-xl font-semibold text-gray-900">{bucket?.count ?? 0}</p>
      <p className="text-xs text-gray-500">{formatBytes(bucket?.bytes ?? 0)}{hint ? ` · ${hint}` : ''}</p>
    </div>
  );
}

const inputClass = 'block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200';

/**
 * The "Files" tab of a form: what it has received, how much space that takes,
 * and the files themselves.
 */
export default function FormFilesPanel({ formId, tenantId, onOpenResponse }) {
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState(null);

  // Search once typing pauses.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const statsQuery = useQuery({
    queryKey: ['formFileStats', { formId, tenantId }],
    queryFn: () => getFormFileStats({ id: formId }),
    enabled: Boolean(formId && tenantId),
  });

  const filesQuery = useQuery({
    queryKey: ['formFiles', { formId, tenantId, status, category, search, page }],
    queryFn: () => listFormFiles({ id: formId, page, limit: 20, filters: { status, category, search } }),
    enabled: Boolean(formId && tenantId),
    keepPreviousData: true,
  });

  const stats = statsQuery.data;
  const files = filesQuery.data?.items || [];
  const pagination = filesQuery.data?.pagination || { page: 1, pages: 1, total: 0 };

  const handleDownload = async (file) => {
    setDownloadError('');
    setDownloading(file.uploadId);
    try {
      const link = await getResponseFileDownload({ formId, responseId: file.responseId, uploadId: file.uploadId });
      const anchor = document.createElement('a');
      anchor.href = link.url;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (error) {
      setDownloadError(describeFileError(error, 'Dosya indirilemedi. Lütfen tekrar deneyin.'));
    } finally {
      setDownloading(null);
    }
  };

  const categoryBreakdown = stats
    ? Object.entries(stats.availableByCategory || {})
      .filter(([, bucket]) => bucket.count > 0)
      .map(([key, bucket]) => `${FILE_CATEGORY_LABELS[key] || key}: ${bucket.count} (${formatBytes(bucket.bytes)})`)
    : [];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Toplam alınan" bucket={stats?.total} />
        <StatCard
          label="Saklanan"
          bucket={stats?.available}
          hint={stats?.nextDeletionAt ? `ilk silinme ${formatDay(stats.nextDeletionAt)}` : undefined}
        />
        <StatCard label="Medyaya taşınan" bucket={stats?.promoted} />
        <StatCard label="Silinen" bucket={stats?.removed} />
      </div>
      {categoryBreakdown.length > 0 && (
        <p className="text-xs text-gray-500">Saklanan dosyalar: {categoryBreakdown.join(' · ')}</p>
      )}

      <div className="grid grid-cols-1 gap-3 rounded-lg border border-gray-200 bg-white p-4 md:grid-cols-3">
        <div className="relative">
          <label htmlFor="files-search" className="sr-only">Dosya adı ara</label>
          <input
            id="files-search"
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Dosya adı ara"
            maxLength={100}
            className={clsx(inputClass, 'pl-9')}
          />
          <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        </div>
        <div className="relative">
          <label htmlFor="files-status" className="sr-only">Durum</label>
          <select
            id="files-status"
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            className={clsx(inputClass, 'appearance-none pr-9')}
          >
            <option value="">Tüm durumlar</option>
            <option value="available">Saklanan</option>
            <option value="promoted">Medyaya taşınan</option>
            <option value="removed">Silinen</option>
          </select>
          <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        </div>
        <div className="relative">
          <label htmlFor="files-category" className="sr-only">Tür</label>
          <select
            id="files-category"
            value={category}
            onChange={(event) => { setCategory(event.target.value); setPage(1); }}
            className={clsx(inputClass, 'appearance-none pr-9')}
          >
            <option value="">Tüm türler</option>
            {Object.entries(FILE_CATEGORY_LABELS).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
          <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
        </div>
      </div>

      {downloadError && <p className="text-sm text-red-600" role="alert">{downloadError}</p>}

      {filesQuery.isLoading ? (
        <p className="py-8 text-center text-sm text-gray-500">Dosyalar yükleniyor...</p>
      ) : filesQuery.isError ? (
        <p className="py-8 text-center text-sm text-red-600">Dosyalar yüklenemedi.</p>
      ) : files.length === 0 ? (
        <div className="rounded-lg border border-gray-200 bg-white py-10 text-center text-sm text-gray-500">
          {status || category || search ? 'Filtrelere uygun dosya bulunamadı.' : 'Bu forma henüz dosya gönderilmemiş.'}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
              <tr>
                <th scope="col" className="px-4 py-3">Dosya</th>
                <th scope="col" className="px-4 py-3">Alan</th>
                <th scope="col" className="px-4 py-3">Alındı</th>
                <th scope="col" className="px-4 py-3">Durum</th>
                <th scope="col" className="px-4 py-3">Silinecek</th>
                <th scope="col" className="px-4 py-3 text-right">İşlemler</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {files.map((file) => {
                const availability = describeFileState(file);
                const scan = describeScanStatus(file.scanStatus);
                return (
                  <tr key={file.uploadId} className="hover:bg-gray-50">
                    <td className="max-w-xs px-4 py-3">
                      <p className="truncate font-medium text-gray-900" title={file.filename}>{file.filename}</p>
                      <p className="text-xs text-gray-500">
                        {FILE_CATEGORY_LABELS[file.category] || file.category} · {formatBytes(file.size)}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-gray-600">{file.fieldName}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-gray-600">{formatDay(file.receivedAt)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        <span className={clsx('rounded px-1.5 py-0.5 text-xs font-medium', availability.className)}>
                          {availability.label}
                        </span>
                        {availability.available && (
                          <span className={clsx('rounded px-1.5 py-0.5 text-xs font-medium', scan.className)}>{scan.label}</span>
                        )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-gray-600">
                      {availability.available ? formatDay(file.retainUntil) : '-'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-3">
                        {availability.available && (
                          <button
                            type="button"
                            onClick={() => handleDownload(file)}
                            disabled={downloading !== null}
                            className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-900 disabled:opacity-50"
                            title="İndir"
                          >
                            <ArrowDownTrayIcon className="h-4 w-4" />
                            <span className="sr-only">İndir</span>
                          </button>
                        )}
                        {file.responseId && (
                          <button
                            type="button"
                            onClick={() => onOpenResponse?.(file.responseId)}
                            className="inline-flex items-center gap-1 text-gray-600 hover:text-gray-900"
                            title="Yanıtı aç"
                          >
                            <EyeIcon className="h-4 w-4" />
                            <span className="sr-only">Yanıtı aç</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {pagination.pages > 1 && (
        <div className="flex items-center justify-between text-sm text-gray-600">
          <span>{pagination.total} dosya · sayfa {pagination.page}/{pagination.pages}</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setPage((value) => Math.max(1, value - 1))}
              disabled={page <= 1}
              className="rounded-md border border-gray-300 bg-white px-3 py-1 disabled:opacity-50"
            >
              Önceki
            </button>
            <button
              type="button"
              onClick={() => setPage((value) => Math.min(pagination.pages, value + 1))}
              disabled={page >= pagination.pages}
              className="rounded-md border border-gray-300 bg-white px-3 py-1 disabled:opacity-50"
            >
              Sonraki
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
