// Sending notes out of the app, and picking a file to bring notes in, on each platform:
// - phones: expo-print makes the PDF, and files go out through the system's share sheet
//   (expo-sharing), so the student picks WhatsApp, Drive, Files…; text and links use React
//   Native's own Share.
// - web: the browser's print dialog (where "Save as PDF" is), downloads, and the Web Share API
//   or else the clipboard.
//
// expo-print and expo-sharing are native modules that came with this feature. An app installed
// before it can get this code in an over-the-air update without them, so they are looked for
// first, and the student is asked to update the app instead of it crashing.
import { requireOptionalNativeModule } from 'expo';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform, Share } from 'react-native';

import { MAX_IMPORT_BYTES } from '@/lib/studyme-file';

/** Thrown on a phone whose installed app is older than sharing files. */
export class AppUpdateNeededError extends Error {
  constructor() {
    super('This version of the app can’t share files yet. Update StudyMeAI to the newest version, then try again.');
    this.name = 'AppUpdateNeededError';
  }
}

const hasNativeModule = (name: string) => requireOptionalNativeModule(name) != null;

/** A fresh file in the app's cache, named as the student will see it. */
function cacheFile(name: string): File {
  const folder = new Directory(Paths.cache, 'shared');
  folder.create({ idempotent: true, intermediates: true });
  const file = new File(folder, name);
  if (file.exists) file.delete();
  return file;
}

async function shareFile(file: File, mimeType: string, dialogTitle: string, UTI?: string): Promise<void> {
  if (!hasNativeModule('ExpoSharing')) throw new AppUpdateNeededError();
  const Sharing = await import('expo-sharing');
  // On iOS a type would add its own extension to the name (Notes.studyme.json), so only a PDF says one.
  await Sharing.shareAsync(file.uri, { mimeType: Platform.OS === 'ios' && !UTI ? undefined : mimeType, dialogTitle, UTI });
}

/** A page (lib/note-html.ts) as a PDF: shared from a phone; printed from the browser, which can save it as a PDF. */
export async function sharePdf(html: string, fileName: string): Promise<void> {
  if (Platform.OS === 'web') return printOnWeb(html);
  if (!hasNativeModule('ExpoPrint') || !hasNativeModule('ExpoSharing')) throw new AppUpdateNeededError();
  const Print = await import('expo-print');
  // A4 in points. iOS takes the margins from here, Android from the page's @page rule.
  const { uri } = await Print.printToFileAsync({ html, width: 595, height: 842, margins: { top: 45, right: 42, bottom: 50, left: 42 } });
  const pdf = cacheFile(fileName);
  await new File(uri).move(pdf);
  await shareFile(pdf, 'application/pdf', fileName, 'com.adobe.pdf');
}

/** Text as a file (a StudyMe file): shared from a phone, downloaded in the browser. */
export async function shareTextFile(content: string, fileName: string, mimeType: string): Promise<void> {
  if (Platform.OS === 'web') return downloadOnWeb(content, fileName, mimeType);
  if (!hasNativeModule('ExpoSharing')) throw new AppUpdateNeededError();
  const file = cacheFile(fileName);
  file.create();
  await file.write(content);
  await shareFile(file, mimeType, fileName);
}

/** Text to another app (a message, an email). In a browser that can't share, it is copied instead. */
export async function shareText(text: string, title: string): Promise<'shared' | 'copied'> {
  if (Platform.OS === 'web') return shareOnWeb({ title, text }, text);
  await Share.share({ message: text, title }, { dialogTitle: title, subject: title });
  return 'shared';
}

/** A link to another app. In a browser that can't share, it is copied instead. */
export async function shareLink(url: string, title: string): Promise<'shared' | 'copied'> {
  if (Platform.OS === 'web') return shareOnWeb({ title, url }, url);
  // Android shares one piece of text, so the title goes with the link.
  await Share.share(Platform.OS === 'ios' ? { url, message: title } : { message: `${title}\n${url}`, title }, {
    dialogTitle: title,
    subject: title,
  });
  return 'shared';
}

export async function copyText(text: string): Promise<void> {
  await Clipboard.setStringAsync(text);
}

/** A file the student picks to import, read as text; null when they cancel. */
export async function pickImportFile(): Promise<{ name: string; text: string } | null> {
  const result = await DocumentPicker.getDocumentAsync({
    // Android names a .studyme file's type in many ways, so any file is offered there.
    type: Platform.OS === 'web' ? ['.studyme', '.json', '.md', '.markdown', '.txt', 'application/json', 'text/plain', 'text/markdown'] : '*/*',
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];
  if ((asset.size ?? 0) > MAX_IMPORT_BYTES) throw new Error('This file is too big to import.');
  const text =
    Platform.OS === 'web'
      ? await (asset.file ? asset.file.text() : fetch(asset.uri).then((res) => res.text()))
      : await new File(asset.uri).text();
  return { name: asset.name, text };
}

// --- The web ---------------------------------------------------------------------------

async function shareOnWeb(data: { title: string; text?: string; url?: string }, copy: string): Promise<'shared' | 'copied'> {
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (!navigator.canShare || navigator.canShare(data))) {
    try {
      await navigator.share(data);
      return 'shared';
    } catch (error) {
      // Closed by the student: nothing more to do. Not allowed (e.g. a desktop browser without a
      // share target): copy instead.
      if (error instanceof Error && error.name === 'AbortError') return 'shared';
    }
  }
  await Clipboard.setStringAsync(copy);
  return 'copied';
}

function downloadOnWeb(content: string, fileName: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Prints a page from a frame the student doesn't see, so the app stays as it is. The page is
 * from this site (srcdoc) and loads only data: images, so the web app's isolation headers allow it.
 */
function printOnWeb(html: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    // Off screen but full size, so the page lays out as it will print.
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;';
    let done = false;
    const remove = () => {
      if (!done) {
        done = true;
        frame.remove();
      }
    };
    frame.onload = () => {
      const page = frame.contentWindow;
      if (!page) {
        remove();
        reject(new Error('The page could not be made ready to print.'));
        return;
      }
      page.addEventListener('afterprint', () => setTimeout(remove, 500));
      // A moment for the images to be laid out before the print preview is made.
      setTimeout(() => {
        try {
          page.focus();
          page.print();
          resolve();
        } catch (error) {
          remove();
          reject(error instanceof Error ? error : new Error('Printing is not available here.'));
        }
        // Some browsers never say printing ended: the frame goes after a while anyway.
        setTimeout(remove, 10 * 60_000);
      }, 250);
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}
