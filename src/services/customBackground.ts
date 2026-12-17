import * as FileSystem from 'expo-file-system/legacy';
import { fixDataUriMime } from '../utils/dataUri';

const CUSTOM_BG_DIR = 'custom_bg/';
const DATA_URI_RE = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i;

function bgDirPath(): string | null {
  const base = FileSystem.documentDirectory;
  return base ? `${base}${CUSTOM_BG_DIR}` : null;
}

export function extensionFromMimeOrUri(mimeHint?: string, uri?: string): string {
  const mime = String(mimeHint || '')
    .trim()
    .toLowerCase();
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  if (mime.includes('bmp')) return 'bmp';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';

  const cleanUri = String(uri || '')
    .split('?')[0]
    .split('#')[0]
    .toLowerCase();
  if (cleanUri.endsWith('.png')) return 'png';
  if (cleanUri.endsWith('.webp')) return 'webp';
  if (cleanUri.endsWith('.gif')) return 'gif';
  if (cleanUri.endsWith('.bmp')) return 'bmp';
  return 'jpg';
}

async function cleanupOldBackgroundFiles(dir: string, keepName: string): Promise<void> {
  try {
    const names = await FileSystem.readDirectoryAsync(dir);
    await Promise.all(
      names
        .filter((name) => name !== keepName && name.startsWith('bg_'))
        .map((name) =>
          FileSystem.deleteAsync(`${dir}${name}`, { idempotent: true }).catch(() => {}),
        ),
    );
  } catch {}
}

export async function saveCustomBackgroundFromUri(
  sourceUri: string,
  mimeHint?: string,
): Promise<string> {
  const cleanSource = String(sourceUri || '').trim();
  if (!cleanSource) {
    throw new Error('背景图片路径无效');
  }
  const dir = bgDirPath();
  if (!dir) {
    throw new Error('本地文档目录不可用');
  }
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const ext = extensionFromMimeOrUri(mimeHint, cleanSource);
  const fileName = `bg_${Date.now()}.${ext}`;
  const dest = `${dir}${fileName}`;
  await FileSystem.copyAsync({ from: cleanSource, to: dest });
  await cleanupOldBackgroundFiles(dir, fileName);
  return dest;
}

export async function migrateLegacyDataUriBackground(dataUri: string): Promise<string | null> {
  const normalized = fixDataUriMime(String(dataUri || '').trim());
  if (!normalized.startsWith('data:')) return null;
  const match = DATA_URI_RE.exec(normalized);
  if (!match) return null;
  const dir = bgDirPath();
  if (!dir) return null;

  const mime = match[1];
  const base64Body = match[2].replace(/\s+/g, '');
  if (!base64Body) return null;

  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  const ext = extensionFromMimeOrUri(mime);
  const fileName = `bg_${Date.now()}.${ext}`;
  const dest = `${dir}${fileName}`;
  await FileSystem.writeAsStringAsync(dest, base64Body, {
    encoding: FileSystem.EncodingType.Base64,
  });
  await cleanupOldBackgroundFiles(dir, fileName);
  return dest;
}

export async function deleteCustomBackgroundFiles(): Promise<void> {
  const dir = bgDirPath();
  if (!dir) return;
  await FileSystem.deleteAsync(dir, { idempotent: true }).catch(() => {});
}
