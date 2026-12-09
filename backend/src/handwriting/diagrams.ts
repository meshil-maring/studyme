import { randomUUID } from 'node:crypto';

import { ROLE, tidyDiagrams } from '../ai/actions.ts';
import { AiError, type ChatMessage, type ContentPart } from '../ai/model.ts';
import type { Db } from '../db/client.ts';
import { files } from '../db/schema.ts';
import type { Env } from '../env.ts';
import type { ImageFetcher } from '../files/fetch-image.ts';
import { checkImage } from '../files/images.ts';
import { storageRefusal } from '../files/quota.ts';
import { fileKey } from '../files/routes.ts';
import type { FileStorage } from '../files/storage.ts';
import { DIAGRAM_STYLE } from '../mcp/formatting.ts';
import type { DiagramResult, PageDiagram, ResultFile } from './modes.ts';
import { unfenceText } from './text.ts';

// Step 5: the drawings on the pages. Each keeps the student's own drawing (cut out of the photo)
// where it was, and gets a clean one next to it: first a reference picture from Wikimedia Commons,
// credited to whoever provides it; if none fits, the AI redraws the student's drawing as SVG. Both
// are labelled for what they are, so neither passes for the student's own work.

/** Drawings per import that get a reference picture or a redrawing (each costs a search or an AI request). */
export const MAX_DIAGRAMS = 4;
export const DRAW_MAX_TOKENS = 12_000;

export type WebImage = {
  title: string;
  /** The picture itself, on upload.wikimedia.org. */
  imageUrl: string;
  /** Its page on Wikimedia Commons, with its author and licence. */
  pageUrl: string;
  author: string;
  license: string;
  description: string;
};

/** Finds pictures for a few words, best first. Tests pass one that doesn't use the network. */
export type DiagramSearch = (query: string) => Promise<WebImage[]>;

export const WEB_PROVIDER = 'Wikimedia Commons';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const IMAGE_HOST = 'upload.wikimedia.org';

/** An https link to a page on Wikimedia (a picture's page on Commons), which the note credits. */
export function isWikimediaPage(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && (hostname === 'wikimedia.org' || hostname.endsWith('.wikimedia.org'));
  } catch {
    return false;
  }
}

type CommonsAnswer = {
  query?: {
    pages?: {
      title?: string;
      index?: number;
      imageinfo?: {
        thumburl?: string;
        descriptionurl?: string;
        mime?: string;
        extmetadata?: Record<string, { value?: string } | undefined>;
      }[];
    }[];
  };
};

/** Text from the bits of HTML Commons gives authors and descriptions in. */
export function htmlText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Searches Wikimedia Commons, whose pictures are free to use with credit. `userAgent` names this
 * server, as Wikimedia asks of every program that uses its API.
 */
export function commonsSearch(userAgent: string, fetcher: typeof fetch = fetch): DiagramSearch {
  return async (query) => {
    const params = new URLSearchParams({
      action: 'query',
      format: 'json',
      formatversion: '2',
      generator: 'search',
      gsrsearch: query,
      gsrnamespace: '6', // files
      gsrlimit: '10',
      prop: 'imageinfo',
      iiprop: 'url|mime|extmetadata',
      iiurlwidth: '1200',
      iiextmetadatafilter: 'Artist|LicenseShortName|ObjectName|ImageDescription',
    });
    let body: CommonsAnswer | null = null;
    try {
      const res = await fetcher(`${COMMONS_API}?${params}`, {
        headers: { 'User-Agent': userAgent, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return [];
      body = (await res.json()) as CommonsAnswer;
    } catch {
      return [];
    }
    const pages = [...(body?.query?.pages ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return pages.flatMap((page) => {
      const info = page.imageinfo?.[0];
      // An SVG's thumbnail is a PNG drawn from it, so it can be shown like any picture.
      if (!info?.thumburl || !info.descriptionurl || !/^image\/(png|jpeg|webp|svg\+xml)$/.test(info.mime ?? '')) return [];
      // The credit links to the picture's page on Wikimedia, and nowhere else.
      if (!isWikimediaPage(info.descriptionurl)) return [];
      const meta = info.extmetadata ?? {};
      const name = (page.title ?? '').replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '');
      return [
        {
          title: (htmlText(meta.ObjectName?.value ?? '') || name).slice(0, 150),
          imageUrl: info.thumburl,
          pageUrl: info.descriptionurl,
          author: htmlText(meta.Artist?.value ?? '').slice(0, 120),
          license: htmlText(meta.LicenseShortName?.value ?? '').slice(0, 60),
          description: htmlText(meta.ImageDescription?.value ?? '').slice(0, 300),
        },
      ];
    });
  };
}

/** The search the server uses: Wikimedia Commons, unless HANDWRITING_WEB_DIAGRAMS is off. */
export function defaultDiagramSearch(env: Pick<Env, 'baseURL' | 'handwriting'>): DiagramSearch | null {
  return env.handwriting.webDiagrams ? commonsSearch(`StudyMeAI/1.0 (handwriting import; ${env.baseURL})`) : null;
}

/** Words that say nothing about what a picture shows. */
const GENERIC = new Set(
  'diagram diagrams labelled labeled label labels picture image drawing chart graph figure sketch simple basic structure showing shows with from the and for of'.split(' '),
);

/** A picture whose title or description has the search's own words (at least two of them, or its only one). */
export function fitsSearch(query: string, image: WebImage): boolean {
  const words = [...new Set(query.toLowerCase().match(/\p{L}{3,}/gu) ?? [])].filter((w) => !GENERIC.has(w));
  if (words.length === 0) return false;
  const haystack = `${image.title} ${image.description}`.toLowerCase();
  return words.filter((w) => haystack.includes(w)).length >= Math.min(2, words.length);
}

export type StoreDeps = { db: Db; storage: FileStorage };

/**
 * Stores bytes an import made (a drawing cut from a page, a reference picture) as one of the
 * user's files, like an upload, removed at `expiresAt` unless a note keeps it. Null when it doesn't
 * fit in the user's plan storage: the import goes on without it.
 */
export async function storeImportFile(
  { db, storage }: StoreDeps,
  userId: string,
  bytes: Uint8Array,
  mimeType: string,
  { expiresAt, sourceUrl = null }: { expiresAt: string; sourceUrl?: string | null },
): Promise<{ fileId: string; key: string } | null> {
  const fileId = randomUUID();
  const key = fileKey(userId, fileId);
  if (await storageRefusal(db, userId, bytes.length, key)) return null;
  await storage.put(key, bytes, mimeType);
  try {
    await db.insert(files).values({ key, userId, size: bytes.length, mimeType, uploadedAt: new Date().toISOString(), expiresAt, sourceUrl });
  } catch (error) {
    await storage.remove(key).catch(() => undefined);
    throw error;
  }
  return { fileId, key };
}

/**
 * The first picture from the search that fits the drawing, downloaded (only from Wikimedia's own
 * image server, through the same safe downloader as image links) and stored. Null when none fits
 * or none could be fetched.
 */
export async function findWebPicture(
  deps: StoreDeps & { search: DiagramSearch; fetchImage: ImageFetcher; maxImageBytes: number },
  userId: string,
  diagram: PageDiagram,
  expiresAt: string,
): Promise<{ file: ResultFile; credit: NonNullable<DiagramResult['credit']> } | null> {
  const query = diagram.search.trim();
  if (!query) return null;
  const found = (await deps.search(query).catch(() => [])).filter((image) => fitsSearch(query, image));
  for (const image of found.slice(0, 3)) {
    let url: URL;
    try {
      url = new URL(image.imageUrl);
    } catch {
      continue;
    }
    if (url.protocol !== 'https:' || url.hostname !== IMAGE_HOST || !/^https:\/\//.test(image.pageUrl)) continue;
    try {
      const fetched = await deps.fetchImage(url.toString(), { maxBytes: deps.maxImageBytes, timeoutMs: 15_000 });
      const checked = checkImage(fetched.bytes, deps.maxImageBytes);
      const stored = await storeImportFile(deps, userId, fetched.bytes, checked.type, { expiresAt, sourceUrl: image.pageUrl });
      if (!stored) return null;
      const author = image.author || 'unknown author';
      const license = image.license || 'see its page';
      return {
        file: {
          ...stored,
          mimeType: checked.type,
          name: `${image.title.slice(0, 60) || 'Reference picture'}.${checked.type.split('/')[1].replace('jpeg', 'jpg')}`,
          caption: `Reference picture: ${image.title}. Provided by ${WEB_PROVIDER} (${author}, ${license}).`,
          altText: image.description || image.title,
          sourceUrl: image.pageUrl,
        },
        credit: { provider: WEB_PROVIDER, author, license, url: image.pageUrl },
      };
    } catch {
      // Too big, not a picture, or unreachable: try the next one.
    }
  }
  return null;
}

/** Asks the AI to redraw one drawing as SVG, looking at the student's own drawing when it was cut out. */
export function drawingMessages(diagram: PageDiagram, crop: Uint8Array | null): ChatMessage[] {
  const content: ContentPart[] = [
    {
      type: 'text',
      text:
        `The drawing, as described: ${diagram.description}` +
        (diagram.labels.length > 0 ? `\nIts labels: ${diagram.labels.join('; ')}` : '') +
        (crop ? '\nHere is the drawing from the student\'s page:' : ''),
    },
  ];
  if (crop) content.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${Buffer.from(crop).toString('base64')}`, detail: 'high' } });
  return [
    {
      role: 'system',
      content:
        `${ROLE}\n\nYou redraw a drawing from a student's handwritten notes as a clean, labelled SVG diagram for ` +
        'their digital note. Draw only what their drawing shows, with their labels and their words: never add ' +
        'parts, labels or facts that are not in it. If a label can\'t be read, leave it out.\n\n' +
        DIAGRAM_STYLE +
        '\n\nAnswer with only the diagram: a line ":::diagram <a short caption>", then the <svg>…</svg>, then a line ":::".',
    },
    { role: 'user', content },
  ];
}

/** The SVG in the AI's drawing, cleaned (no scripts or links); an AiError when there is none. */
export function parseDrawing(answer: string): string {
  const svg = /<svg[\s>][\s\S]*?<\/svg>/i.exec(tidyDiagrams(unfenceText(answer)))?.[0];
  if (!svg) throw new AiError('The AI did not draw the diagram.', 502, true);
  return svg;
}

/** Where a drawing is described in words, when there is no picture to show for it. */
export const describedDrawing = (diagram: PageDiagram) => `*[Drawing on page ${diagram.page}: ${diagram.description}]*`;

/** What takes the place of a drawing's [[DIAGRAM 2.1]] mark in the note. */
export function diagramMarkup(
  diagram: PageDiagram,
  parts: { crop: ResultFile | null; web: ResultFile | null; svg: string | null },
): string {
  const lines: string[] = [];
  if (parts.crop) lines.push(`:::image ${parts.crop.fileId}`);
  if (parts.web) lines.push(`:::image ${parts.web.fileId}`);
  else if (parts.svg) {
    lines.push(`:::diagram Redrawn by AI from the drawing on page ${diagram.page}: check it against the page`, parts.svg, ':::');
  }
  if (lines.length === 0) lines.push(describedDrawing(diagram));
  return lines.join('\n');
}

/** The drawing cut out of the student's photo, as a file of the note. */
export const cropFile = (diagram: PageDiagram): ResultFile | null =>
  diagram.crop
    ? {
        fileId: diagram.crop.fileId,
        key: diagram.crop.key,
        mimeType: 'image/jpeg',
        name: `Drawing from page ${diagram.page}.jpg`,
        caption: `Your drawing (page ${diagram.page})`,
        altText: diagram.description,
        sourceUrl: null,
      }
    : null;
