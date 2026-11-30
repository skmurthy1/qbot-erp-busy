import type { CardTemplate, MarketingAsset } from '@/types/marketing';
import { uid } from '@/lib/id';
import {
  MediaStorageError,
  deleteMediaBlob,
  getMediaBlob,
  putMediaBlob,
} from './assetStore';

export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];

export interface MediaImportResult {
  assets: MarketingAsset[];
  errors: string[];
}

function isImage(file: File): boolean {
  return IMAGE_TYPES.includes(file.type);
}

function isVideo(file: File): boolean {
  return VIDEO_TYPES.includes(file.type);
}

async function imageSize(blob: Blob): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return null;
  }
}

async function makeImageThumb(blob: Blob, max = 640): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) {
      bitmap.close();
      return null;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
  } catch {
    return null;
  }
}

interface VideoMeta {
  width: number;
  height: number;
  durationMs: number;
  thumb: Blob | null;
}

async function videoMeta(file: File): Promise<VideoMeta | null> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;
  video.playsInline = true;
  video.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Video metadata timed out.')), 5000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error('Video could not be read.'));
      };
    });

    const width = video.videoWidth;
    const height = video.videoHeight;
    const durationMs = Math.round(video.duration * 1000);

    let thumb: Blob | null = null;
    try {
      video.currentTime = Math.min(0.2, Math.max(0, video.duration / 2));
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => reject(new Error('Seek timed out.')), 3000);
        video.onseeked = () => {
          window.clearTimeout(timeout);
          resolve();
        };
      });
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 640 / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      if (context) {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        thumb = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
      }
    } catch {
      thumb = null;
    }

    return { width, height, durationMs, thumb };
  } catch {
    return null;
  } finally {
    video.src = '';
    URL.revokeObjectURL(url);
  }
}

export async function importMediaFiles(files: File[] | FileList): Promise<MediaImportResult> {
  const list = Array.from(files);
  const assets: MarketingAsset[] = [];
  const errors: string[] = [];
  const createdAt = new Date().toISOString();

  for (const file of list) {
    if (!isImage(file) && !isVideo(file)) {
      errors.push(`${file.name}: use PNG, JPEG, WebP, MP4 or WebM.`);
      continue;
    }
    if (file.size > MAX_MEDIA_BYTES) {
      errors.push(`${file.name}: files must be 25 MB or smaller.`);
      continue;
    }

    const id = uid('asset');
    const kind: MarketingAsset['kind'] = isVideo(file) ? 'video' : 'image';
    const thumbKey = `thumb:${id}`;

    try {
      await putMediaBlob(id, file);
    } catch (error) {
      const message =
        error instanceof MediaStorageError && error.code === 'quota'
          ? 'Browser storage is full. Delete an asset and try again.'
          : 'Could not save the file to the local media library.';
      errors.push(`${file.name}: ${message}`);
      continue;
    }

    let width: number | null = null;
    let height: number | null = null;
    let durationMs: number | undefined;
    let thumb: Blob | null = null;

    if (kind === 'image') {
      const size = await imageSize(file);
      width = size?.width ?? null;
      height = size?.height ?? null;
      thumb = await makeImageThumb(file);
    } else {
      const meta = await videoMeta(file);
      width = meta?.width ?? null;
      height = meta?.height ?? null;
      durationMs = meta?.durationMs;
      thumb = meta?.thumb ?? null;
    }

    let savedThumb: string | undefined;
    if (thumb) {
      try {
        await putMediaBlob(thumbKey, thumb);
        savedThumb = thumbKey;
      } catch {
        savedThumb = undefined;
      }
    }

    assets.push({
      id,
      name: file.name,
      kind,
      mime: file.type,
      bytes: file.size,
      width,
      height,
      durationMs,
      tags: ['upload'],
      thumbKey: savedThumb,
      createdAt,
    });
  }

  return { assets, errors };
}

export async function saveGeneratedAsset(
  blob: Blob,
  name: string,
  template: CardTemplate,
  width: number,
  height: number,
): Promise<MarketingAsset> {
  const id = uid('asset');
  const thumbKey = `thumb:${id}`;
  await putMediaBlob(id, blob);

  let savedThumb: string | undefined;
  const thumb = await makeImageThumb(blob, 720);
  if (thumb) {
    try {
      await putMediaBlob(thumbKey, thumb);
      savedThumb = thumbKey;
    } catch {
      savedThumb = undefined;
    }
  }

  return {
    id,
    name,
    kind: 'generated',
    mime: 'image/png',
    bytes: blob.size,
    width,
    height,
    tags: ['generated', template],
    template,
    thumbKey: savedThumb,
    createdAt: new Date().toISOString(),
  };
}

export async function deleteAssetBlobs(asset: MarketingAsset): Promise<void> {
  if (asset.srcUrl) return;
  await deleteMediaBlob(asset.id).catch(() => undefined);
  if (asset.thumbKey) {
    await deleteMediaBlob(asset.thumbKey).catch(() => undefined);
  }
}

export async function downloadAsset(asset: MarketingAsset): Promise<void> {
  let url = asset.srcUrl ?? '';
  let revoke = false;
  if (!url) {
    const blob = await getMediaBlob(asset.id);
    if (!blob) throw new Error('The file is no longer in the local media library.');
    url = URL.createObjectURL(blob);
    revoke = true;
  }
  const link = document.createElement('a');
  link.href = url;
  link.download = asset.name || 'nexora-asset';
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (revoke) URL.revokeObjectURL(url);
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
