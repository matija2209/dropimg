import React, { useState } from 'react';
import { Check, Copy, Film, Layers } from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatDimensions, formatSize, type ImageRendition, type VariantName } from '../lib/images';

export interface BatchItem {
  id: string;
  altName: string | null;
  mediaType: 'image' | 'video';
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  rawUrl: string;
  directUrl: string;
  pageUrl: string;
  markdown: string;
  variants: Partial<Record<VariantName, ImageRendition>>;
}

export interface UploadBatch {
  id: string;
  label: string | null;
  createdAt: string;
  count: number;
  pageUrl: string;
  apiUrl: string;
  items: BatchItem[];
}

export function agentHandoffText(batch: Pick<UploadBatch, 'id' | 'pageUrl' | 'count' | 'label'>): string {
  return (
    `I uploaded ${batch.count} file(s) to DropImg${batch.label ? ` ("${batch.label}")` : ''} as one batch.\n` +
    `Batch id: ${batch.id}\n` +
    `Link: ${batch.pageUrl}\n` +
    `Use the DropImg MCP tool get_upload_batch with this batch id to get all of them.`
  );
}

export const BatchResult: React.FC<{ batch: UploadBatch; footer?: React.ReactNode }> = ({ batch, footer }) => {
  const [copied, setCopied] = useState<string | null>(null);

  const copy = (text: string, id: string) => {
    void navigator.clipboard.writeText(text);
    setCopied(id);
    setTimeout(() => setCopied(null), 2000);
  };

  const actions = [
    { id: 'link', label: 'Batch link', value: batch.pageUrl },
    { id: 'agent', label: 'Message for an agent', value: agentHandoffText(batch) },
    { id: 'urls', label: 'All URLs', value: batch.items.map((item) => item.rawUrl).join('\n') },
    { id: 'markdown', label: 'All Markdown', value: batch.items.map((item) => item.markdown).join('\n') },
  ];

  return (
    <div className="w-full max-w-6xl flex flex-col gap-4">
      <div className="rounded-2xl border border-gray-200 bg-white p-6 shadow-lg dark:border-gray-700 dark:bg-gray-800">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
              <Layers size={20} className="text-blue-600" />
              {batch.label || 'Upload batch'}
            </div>
            <div className="mt-1 text-sm text-gray-500 dark:text-gray-400">
              {batch.count} file{batch.count === 1 ? '' : 's'} · batch id{' '}
              <code className="rounded bg-gray-100 px-1.5 py-0.5 text-gray-800 dark:bg-gray-900 dark:text-gray-200">{batch.id}</code>
            </div>
          </div>
        </div>

        <div className="mt-5 grid gap-3 md:grid-cols-2">
          {actions.map((action) => (
            <div key={action.id}>
              <label className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">{action.label}</label>
              <div className="flex gap-2">
                {action.id === 'agent' || action.id === 'urls' || action.id === 'markdown' ? (
                  <textarea
                    readOnly
                    rows={3}
                    value={action.value}
                    className="flex-1 resize-none rounded border border-gray-200 bg-gray-50 p-2 font-mono text-xs text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                  />
                ) : (
                  <input
                    readOnly
                    value={action.value}
                    className="flex-1 rounded border border-gray-200 bg-gray-50 p-2 text-sm text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                  />
                )}
                <button
                  onClick={() => copy(action.value, action.id)}
                  className="self-start rounded bg-blue-600 p-2 text-white transition hover:bg-blue-700"
                  aria-label={`Copy ${action.label}`}
                >
                  {copied === action.id ? <Check size={18} /> : <Copy size={18} />}
                </button>
              </div>
            </div>
          ))}
        </div>
        {footer && <div className="mt-5 border-t border-gray-200 pt-4 dark:border-gray-700">{footer}</div>}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {batch.items.map((item) => {
          const preview =
            item.mediaType === 'video'
              ? item.variants.poster?.url
              : item.variants.card?.url || item.variants.thumbnail?.url || item.directUrl;
          return (
            <div
              key={item.id}
              className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800"
            >
              <Link to={`/i/${item.id}`} className="flex aspect-video items-center justify-center bg-gray-100 dark:bg-gray-900">
                {preview ? (
                  <img src={preview} alt={item.altName || item.id} className="h-full w-full object-contain" loading="lazy" />
                ) : (
                  <Film size={32} className="text-gray-400" />
                )}
              </Link>
              <div className="space-y-2 p-3">
                <div className="truncate text-sm font-medium text-gray-900 dark:text-white">{item.altName || item.id}</div>
                <div className="flex flex-wrap gap-x-3 text-xs text-gray-500 dark:text-gray-400">
                  <span>{formatSize(item.size)}</span>
                  {formatDimensions(item.width, item.height) && <span>{formatDimensions(item.width, item.height)}</span>}
                </div>
                <div className="flex gap-2">
                  <input
                    readOnly
                    value={item.rawUrl}
                    className="min-w-0 flex-1 rounded border border-gray-200 bg-gray-50 p-1.5 text-xs text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-white"
                  />
                  <button
                    onClick={() => copy(item.rawUrl, item.id)}
                    className="rounded bg-blue-600 p-1.5 text-white transition hover:bg-blue-700"
                    aria-label="Copy URL"
                  >
                    {copied === item.id ? <Check size={16} /> : <Copy size={16} />}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
