// Picking, keeping and opening files attached to cards.
// On a phone, files are copied into the app's own storage (so they stay even if the
// original is deleted). On web there is no file storage, so files are kept as data: URLs.
import { randomUUID } from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths, UploadType } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import type { AttachmentKind } from '@/data/types';

/** A file chosen by the user, not saved yet. */
export type PickedFile = { kind: AttachmentKind; uri: string; name: string; mimeType: string | null };

export async function pickImage(): Promise<PickedFile | null> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
  if (result.canceled || result.assets.length === 0) return null;
  const asset = result.assets[0];
  return {
    kind: 'image',
    uri: asset.uri,
    name: asset.fileName ?? 'Image',
    mimeType: asset.mimeType ?? 'image/jpeg',
  };
}

export async function pickPdf(): Promise<PickedFile | null> {
  return pickDocument('pdf', 'application/pdf');
}

/** Photos from the library, in the order they were tapped (up to `limit`); [] when cancelled. */
export async function pickImages(limit: number): Promise<PickedFile[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: true,
    selectionLimit: Math.max(1, limit),
    orderedSelection: true,
    quality: 0.85,
    // HEIC photos on iPhones come as JPEG.
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  if (result.canceled) return [];
  return result.assets.map((asset, i) => ({
    kind: 'image',
    uri: asset.uri,
    name: asset.fileName ?? `Photo ${i + 1}.jpg`,
    mimeType: asset.mimeType ?? 'image/jpeg',
  }));
}

/** Asking for the camera was refused: the message says how to allow it. */
export class CameraBlockedError extends Error {}

/** A photo taken with the camera now; null when cancelled. Asks to use the camera first. */
export async function takePhoto(): Promise<PickedFile | null> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) {
    throw new CameraBlockedError("StudyMeAI isn't allowed to use the camera. Allow it in your phone's settings, or choose photos instead.");
  }
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 });
  if (result.canceled || result.assets.length === 0) return null;
  const asset = result.assets[0];
  return { kind: 'image', uri: asset.uri, name: asset.fileName ?? 'Photo.jpg', mimeType: asset.mimeType ?? 'image/jpeg' };
}

/** PDFs from the phone's files; [] when cancelled. */
export async function pickPdfs(): Promise<PickedFile[]> {
  const result = await DocumentPicker.getDocumentAsync({ type: 'application/pdf', multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return [];
  return result.assets.map((asset) => ({ kind: 'pdf', uri: asset.uri, name: asset.name, mimeType: asset.mimeType ?? 'application/pdf' }));
}

export async function pickAudioFile(): Promise<PickedFile | null> {
  return pickDocument('audio', 'audio/*');
}

/** A file that can't be attached: only images, PDFs and audio can (as the server takes). */
export class UnsupportedFileError extends Error {}

/** What kind of attachment a file is, by its type or else its name; null for one that can't be attached. */
export function attachmentKindOf(file: { name: string; mimeType: string | null }): AttachmentKind | null {
  const type = (file.mimeType ?? '').toLowerCase();
  if (type === 'application/pdf') return 'pdf';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('audio/')) return 'audio';
  const extension = /\.([a-z0-9]{1,5})$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  if (extension === 'pdf') return 'pdf';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic'].includes(extension)) return 'image';
  if (['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'webm', 'flac'].includes(extension)) return 'audio';
  return null;
}

/** Any file that can be attached (an image, a PDF or audio) from the phone's files; null when cancelled. */
export async function pickAnyFile(): Promise<PickedFile | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: ['image/*', 'application/pdf', 'audio/*'], copyToCacheDirectory: true });
  if (result.canceled || result.assets.length === 0) return null;
  const asset = result.assets[0];
  const kind = attachmentKindOf({ name: asset.name, mimeType: asset.mimeType ?? null });
  if (!kind) throw new UnsupportedFileError('Only images, PDFs and audio files can be attached to a note.');
  return { kind, uri: asset.uri, name: asset.name, mimeType: asset.mimeType ?? null };
}

async function pickDocument(kind: AttachmentKind, type: string): Promise<PickedFile | null> {
  const result = await DocumentPicker.getDocumentAsync({ type, copyToCacheDirectory: true });
  if (result.canceled || result.assets.length === 0) return null;
  const asset = result.assets[0];
  return { kind, uri: asset.uri, name: asset.name, mimeType: asset.mimeType ?? null };
}

const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
};

function extensionFor(file: Pick<PickedFile, 'name' | 'uri' | 'mimeType'>): string {
  const fromName = /\.([a-z0-9]{1,5})$/i.exec(file.name)?.[1] ?? /\.([a-z0-9]{1,5})$/i.exec(file.uri)?.[1];
  return (fromName ?? EXTENSIONS[file.mimeType ?? ''] ?? 'bin').toLowerCase();
}

/** Copies a picked or recorded file somewhere permanent and returns its new URI. */
export async function keepFile(file: Pick<PickedFile, 'name' | 'uri' | 'mimeType'>): Promise<string> {
  if (Platform.OS === 'web') return toDataUrl(file.uri);

  const folder = new Directory(Paths.document, 'attachments');
  folder.create({ idempotent: true, intermediates: true });
  const target = new File(folder, `${randomUUID()}.${extensionFor(file)}`);
  await new File(file.uri).copy(target);
  return target.uri;
}

/** A kept file's size in bytes; 0 when it can't be read. */
export function fileSize(uri: string): number {
  // On web the file is a data: URL, where every 4 characters hold 3 bytes.
  if (Platform.OS === 'web') return Math.round((uri.length - uri.indexOf(',') - 1) * 0.75);
  try {
    return new File(uri).size;
  } catch {
    return 0;
  }
}

/** Deletes a kept file. Missing files are ignored. */
export function removeFile(uri: string): void {
  if (Platform.OS === 'web') return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Already gone: nothing to do.
  }
}

/** Opens a file (e.g. a PDF) in the phone's viewer, or a new browser tab on web. */
export async function openFile(uri: string, mimeType: string | null, title: string): Promise<void> {
  if (Platform.OS === 'web') {
    // Browsers block opening data: URLs directly, so open a blob: URL made from it.
    const blob = await (await fetch(uri)).blob();
    window.open(URL.createObjectURL(blob), '_blank');
    return;
  }
  await new File(uri).preview({ title, mimeType: mimeType ?? undefined });
}

/** The file's type, guessed from its name or kind when it wasn't recorded (e.g. voice notes). */
export function mimeTypeFor(file: { uri: string; name: string; kind: string; mimeType: string | null }): string {
  if (file.mimeType) return file.mimeType;
  if (file.uri.startsWith('data:')) {
    const fromDataUrl = /^data:([^;,]+)/.exec(file.uri)?.[1];
    if (fromDataUrl) return fromDataUrl;
  }
  const extension = (/\.([a-z0-9]{1,5})$/i.exec(file.name)?.[1] ?? /\.([a-z0-9]{1,5})$/i.exec(file.uri)?.[1] ?? '').toLowerCase();
  const fromExtension = Object.entries(EXTENSIONS).find(([, ext]) => ext === extension)?.[0];
  if (fromExtension) return fromExtension;
  return file.kind === 'pdf' ? 'application/pdf' : file.kind === 'audio' ? 'audio/mp4' : 'image/jpeg';
}

/** A kept file's bytes, for uploading. */
export async function readFileBlob(uri: string): Promise<Blob> {
  if (Platform.OS === 'web') return (await fetch(uri)).blob();
  return new File(uri);
}

/** PUTs a kept file to an upload link. */
export async function putFile(url: string, uri: string, mimeType: string): Promise<void> {
  const headers = { 'Content-Type': mimeType };
  if (Platform.OS === 'web') {
    const res = await fetch(url, { method: 'PUT', headers, body: await readFileBlob(uri) });
    if (!res.ok) throw new Error(`Upload failed (${res.status}).`);
    return;
  }
  const result = await new File(uri).upload(url, { httpMethod: 'PUT', uploadType: UploadType.BINARY_CONTENT, headers });
  if (result.status < 200 || result.status >= 300) throw new Error(`Upload failed (${result.status}).`);
}

/** Downloads a file from the account and keeps it like an attached one; returns its uri. */
export async function downloadToDevice(url: string, file: { id: string; name: string; mimeType: string | null }): Promise<string> {
  if (Platform.OS === 'web') {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Download failed (${res.status}).`);
    return blobToDataUrl(await res.blob());
  }
  const folder = new Directory(Paths.document, 'attachments');
  folder.create({ idempotent: true, intermediates: true });
  const target = new File(folder, `${file.id}.${extensionFor({ name: file.name, uri: '', mimeType: file.mimeType })}`);
  const saved = await File.downloadFileAsync(url, target, { idempotent: true });
  return saved.uri;
}

/** A kept file's contents as base64, for putting it in an exported StudyMe file. */
export async function readFileBase64(uri: string): Promise<string> {
  const dataUrl = uri.startsWith('data:') ? uri : Platform.OS === 'web' ? await toDataUrl(uri) : null;
  if (dataUrl !== null) return dataUrl.slice(dataUrl.indexOf(',') + 1);
  return new File(uri).base64();
}

/** Keeps a file that came in an imported StudyMe file (its contents in base64); returns its uri. */
export async function keepBase64File(file: { id: string; name: string; mimeType: string | null; data: string }): Promise<string> {
  const data = file.data.replace(/\s+/g, '');
  if (Platform.OS === 'web') return `data:${file.mimeType || 'application/octet-stream'};base64,${data}`;
  const folder = new Directory(Paths.document, 'attachments');
  folder.create({ idempotent: true, intermediates: true });
  const target = new File(folder, `${file.id}.${extensionFor({ name: file.name, uri: '', mimeType: file.mimeType })}`);
  target.create({ overwrite: true });
  await target.write(data, { encoding: 'base64' });
  return target.uri;
}

/** Keeps a file whose contents are in memory (a picture from an AnkiDroid file); returns its uri. */
export async function keepBytes(file: { name: string; mimeType: string; bytes: Uint8Array }): Promise<string> {
  if (Platform.OS === 'web') return blobToDataUrl(new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: file.mimeType }));
  const folder = new Directory(Paths.document, 'attachments');
  folder.create({ idempotent: true, intermediates: true });
  const target = new File(folder, `${randomUUID()}.${extensionFor({ name: file.name, uri: '', mimeType: file.mimeType })}`);
  target.create({ overwrite: true });
  await target.write(file.bytes);
  return target.uri;
}

/** A kept image as a data: URL, for a page made from its note (a PDF); '' when it is too big. */
export async function imageDataUrl(uri: string, mimeType: string | null, maxBytes = 8 * 1024 * 1024): Promise<string> {
  if (!uri) return '';
  if (uri.startsWith('data:')) return uri;
  if (Platform.OS === 'web') return toDataUrl(uri);
  const file = new File(uri);
  if (!file.exists || file.size > maxBytes) return '';
  return `data:${mimeType || 'image/jpeg'};base64,${await file.base64()}`;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function toDataUrl(uri: string): Promise<string> {
  if (uri.startsWith('data:')) return uri;
  return blobToDataUrl(await (await fetch(uri)).blob());
}
