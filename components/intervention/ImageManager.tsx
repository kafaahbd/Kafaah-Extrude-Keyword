import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, RefreshCw, Trash2 } from 'lucide-react';
import { MEDIA_LIMITS } from '../../shared/constants';
import type { MediaAsset } from '../../shared/types';
import { mediaRepository } from '../../storage/media-repository';
import { ConfirmDialog } from '../ui/ConfirmDialog';

interface ImageManagerProps {
  images: MediaAsset[];
  selectedImageId?: string;
  onSelectImage: (imageId: string | undefined) => Promise<void>;
  onImagesChanged: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const ImageManager: React.FC<ImageManagerProps> = ({
  images,
  selectedImageId,
  onSelectImage,
  onImagesChanged,
}) => {
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replacingId, setReplacingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MediaAsset | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const createdUrls: string[] = [];

    const loadPreviews = async () => {
      const nextMap: Record<string, string> = {};
      for (const img of images) {
        const loaded = await mediaRepository.getMedia(img.id);
        if (loaded && active) {
          const url = URL.createObjectURL(loaded.blob);
          createdUrls.push(url);
          nextMap[img.id] = url;
        }
      }
      if (active) {
        setPreviewUrls(nextMap);
      }
    };

    void loadPreviews();

    return () => {
      active = false;
      for (const url of createdUrls) {
        URL.revokeObjectURL(url);
      }
    };
  }, [images]);

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setBusy(true);
    setStatusMessage(null);
    try {
      const result = await mediaRepository.saveImage(file);
      if (!result.ok || !result.asset) {
        setStatusMessage({
          type: 'error',
          text: result.error ?? 'Failed to save image.',
        });
        return;
      }

      await onImagesChanged();
      await onSelectImage(result.asset.id);
      setStatusMessage({
        type: 'success',
        text: `Saved and activated "${result.asset.name}".`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReplace = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    const targetId = replacingId;
    setReplacingId(null);
    if (!file || !targetId) {
      return;
    }

    setBusy(true);
    setStatusMessage(null);
    try {
      const result = await mediaRepository.replaceImage(targetId, file);
      if (!result.ok || !result.asset) {
        setStatusMessage({
          type: 'error',
          text: result.error ?? 'Failed to replace image.',
        });
        return;
      }

      await onImagesChanged();
      if (selectedImageId === targetId) {
        await onSelectImage(result.asset.id);
      }
      setStatusMessage({
        type: 'success',
        text: `Replaced with "${result.asset.name}".`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) {
      return;
    }

    setBusy(true);
    try {
      await mediaRepository.deleteMedia(target.id);
      if (selectedImageId === target.id) {
        await onSelectImage(undefined);
      }
      await onImagesChanged();
      setStatusMessage({
        type: 'success',
        text: `Removed "${target.name}".`,
      });
    } finally {
      setBusy(false);
    }
  };

  const maxMb = Math.round(MEDIA_LIMITS.MAX_IMAGE_BYTES / (1024 * 1024));

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-900">
            Reminder images
          </h4>
          <p className="mt-0.5 text-xs text-slate-500">
            Stored locally in IndexedDB. Supports PNG, JPEG, and WebP up to {maxMb} MB.
          </p>
        </div>

        <input
          ref={uploadInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => void handleUpload(e)}
          className="hidden"
        />
        <input
          ref={replaceInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => void handleReplace(e)}
          className="hidden"
        />

        <button
          type="button"
          disabled={busy}
          onClick={() => uploadInputRef.current?.click()}
          className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-teal-800 disabled:opacity-50"
        >
          <ImagePlus className="h-4 w-4" aria-hidden="true" />
          <span>Upload image</span>
        </button>
      </div>

      {statusMessage && (
        <p
          role={statusMessage.type === 'error' ? 'alert' : 'status'}
          className={`text-xs font-medium ${
            statusMessage.type === 'error' ? 'text-red-600' : 'text-teal-700'
          }`}
        >
          {statusMessage.text}
        </p>
      )}

      {images.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 py-8 text-center">
          <p className="text-xs font-medium text-slate-700">
            No reminder images uploaded
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Upload a PNG, JPEG, or WebP image to display inside the blocking screen.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {images.map((asset) => {
            const isSelected = asset.id === selectedImageId;
            const previewUrl = previewUrls[asset.id];

            return (
              <div
                key={asset.id}
                className={`flex flex-col justify-between rounded-lg border p-3 transition-colors ${
                  isSelected
                    ? 'border-teal-700 bg-teal-50/30'
                    : 'border-slate-200 bg-white'
                }`}
              >
                <div>
                  <div className="flex h-32 items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-slate-50 p-2">
                    {previewUrl ? (
                      <img
                        src={previewUrl}
                        alt={asset.name}
                        className="max-h-full max-w-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-slate-400">Loading preview...</span>
                    )}
                  </div>

                  <p className="mt-2 truncate text-xs font-semibold text-slate-900">
                    {asset.name}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
                    {asset.mimeType} · {formatBytes(asset.size)}
                  </p>
                </div>

                <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void onSelectImage(isSelected ? undefined : asset.id)
                    }
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                      isSelected
                        ? 'bg-teal-700 text-white hover:bg-teal-800'
                        : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {isSelected ? 'Active reminder' : 'Select'}
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setReplacingId(asset.id);
                        replaceInputRef.current?.click();
                      }}
                      aria-label={`Replace ${asset.name}`}
                      className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setDeleteTarget(asset)}
                      aria-label={`Remove ${asset.name}`}
                      className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Remove saved image?"
        description={`This will permanently delete "${deleteTarget?.name ?? ''}" from local extension storage.`}
        confirmLabel="Remove image"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
};
