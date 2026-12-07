import { initKf8File, initMobiFile } from '@lingo-reader/mobi-parser';
import {
  buildEpubPackage,
  createEmptyProject,
  DEFAULT_LIMITS,
  detectImageFormat,
  escapeXmlText,
  imageToDataUri,
  importRawFilesIntoProject,
  type RawInputFile,
  type SupportedLanguage,
} from '../epub-engine';
import { createSampleCoverArtworkPng } from '../epub-cover';
import {
  buildMobiFromChapters,
  slugifyEbookFileName,
  type MobiChapterInput,
  type MobiImageInput,
} from './mobi-writer';

const textDecoder = new TextDecoder('utf-8', { fatal: false });
const textEncoder = new TextEncoder();

export const AZW3_LIMITS = {
  maxBytes: 50 * 1024 * 1024, // 50 MB
} as const;

export type KindleSourceFormat = 'azw3-kf8' | 'mobi';
export type Azw3OutputFormat = 'epub' | 'mobi' | 'html';

export interface KindleHeaderInspection {
  isValidPalmDb: boolean;
  pdbType: string;
  pdbCreator: string;
  numRecords: number;
  encryptionType: number;
  isDrmProtected: boolean;
  mobiVersion: number;
  isKf8: boolean;
  hasBoundary: boolean;
  firstImageIndex: number;
  coverOffset: number | null;
}

export interface ParsedKindleChapter {
  id: string;
  title: string;
  html: string;
  wordCount: number;
}

export interface ParsedKindleImage {
  path: string;
  bytes: Uint8Array;
  mediaType: 'image/jpeg' | 'image/png';
  isCover: boolean;
}

export interface ParsedKindleBook {
  sourceFileName: string;
  sourceSize: number;
  format: KindleSourceFormat;
  title: string;
  author: string;
  language: string;
  publisher: string;
  description: string;
  identifier: string;
  chapters: ParsedKindleChapter[];
  images: ParsedKindleImage[];
  coverImage: ParsedKindleImage | null;
  warnings: string[];
}

export interface Azw3ConversionResult {
  ok: boolean;
  outputFormat: Azw3OutputFormat;
  bytes?: Uint8Array;
  fileName?: string;
  mimeType?: string;
  error?: string;
  report: {
    title: string;
    author: string;
    sourceFormat: KindleSourceFormat;
    chapterCount: number;
    imageCount: number;
    hasCover: boolean;
    outputBytes: number;
    warnings: string[];
  };
}

/**
 * Pre-scans PalmDB + PalmDOC + MOBI + EXTH binary headers directly without external libraries.
 * Detects DRM encryption, KF8/AZW3 vs MOBI 6, and EXTH CoverOffset (including offset 0).
 */
export function inspectKindleBinaryHeader(bytes: Uint8Array): KindleHeaderInspection {
  if (bytes.length < 96) {
    return {
      isValidPalmDb: false,
      pdbType: '',
      pdbCreator: '',
      numRecords: 0,
      encryptionType: 0,
      isDrmProtected: false,
      mobiVersion: 0,
      isKf8: false,
      hasBoundary: false,
      firstImageIndex: 0xffffffff,
      coverOffset: null,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pdbType = textDecoder.decode(bytes.subarray(60, 64));
  const pdbCreator = textDecoder.decode(bytes.subarray(64, 68));
  const numRecords = view.getUint16(76, false);
  const isValidPalmDb =
    (pdbType === 'BOOK' && pdbCreator === 'MOBI') ||
    (pdbType === 'TEXt' && pdbCreator === 'REAd');

  if (!isValidPalmDb || numRecords < 1 || 78 + numRecords * 8 > bytes.length) {
    return {
      isValidPalmDb: false,
      pdbType,
      pdbCreator,
      numRecords,
      encryptionType: 0,
      isDrmProtected: false,
      mobiVersion: 0,
      isKf8: false,
      hasBoundary: false,
      firstImageIndex: 0xffffffff,
      coverOffset: null,
    };
  }

  const getRecordRange = (idx: number): [number, number] => {
    const start = view.getUint32(78 + idx * 8, false);
    const end =
      idx + 1 < numRecords ? view.getUint32(78 + (idx + 1) * 8, false) : bytes.length;
    return [start, Math.min(end, bytes.length)];
  };

  const [r0Start, r0End] = getRecordRange(0);
  const rec0 = bytes.subarray(r0Start, r0End);
  if (rec0.length < 16) {
    return {
      isValidPalmDb: false,
      pdbType,
      pdbCreator,
      numRecords,
      encryptionType: 0,
      isDrmProtected: false,
      mobiVersion: 0,
      isKf8: false,
      hasBoundary: false,
      firstImageIndex: 0xffffffff,
      coverOffset: null,
    };
  }

  const r0View = new DataView(rec0.buffer, rec0.byteOffset, rec0.byteLength);
  const encryptionType = r0View.getUint16(12, false);
  let mobiVersion = 0;
  let firstImageIndex = 0xffffffff;
  let coverOffset: number | null = null;
  let hasBoundary = false;

  if (rec0.length >= 132 && textDecoder.decode(rec0.subarray(16, 20)) === 'MOBI') {
    const mobiHeaderLen = r0View.getUint32(20, false);
    mobiVersion = r0View.getUint32(36, false);
    firstImageIndex = r0View.getUint32(108, false);
    const exthFlags = r0View.getUint32(128, false);

    if ((exthFlags & 0x40) !== 0) {
      const exthStart = 16 + mobiHeaderLen;
      if (
        exthStart + 12 <= rec0.length &&
        textDecoder.decode(rec0.subarray(exthStart, exthStart + 4)) === 'EXTH'
      ) {
        const exthCount = r0View.getUint32(exthStart + 8, false);
        let pos = exthStart + 12;
        for (let i = 0; i < exthCount && pos + 8 <= rec0.length; i += 1) {
          const recType = r0View.getUint32(pos, false);
          const recLen = r0View.getUint32(pos + 4, false);
          if (recLen < 8 || pos + recLen > rec0.length) break;
          if (recType === 121 && recLen >= 12) {
            const boundary = r0View.getUint32(pos + 8, false);
            if (boundary > 0 && boundary < 0xffffffff) {
              hasBoundary = true;
            }
          } else if (recType === 201 && recLen >= 12) {
            const val = r0View.getUint32(pos + 8, false);
            if (val < 0xffffffff) coverOffset = val;
          } else if (recType === 203 && recLen >= 12 && coverOffset === null) {
            const val = r0View.getUint32(pos + 8, false);
            if (val < 0xffffffff) coverOffset = val;
          }
          pos += recLen;
        }
      }
    }
  }

  return {
    isValidPalmDb: true,
    pdbType,
    pdbCreator,
    numRecords,
    encryptionType,
    isDrmProtected: encryptionType !== 0,
    mobiVersion,
    isKf8: mobiVersion >= 8 || hasBoundary,
    hasBoundary,
    firstImageIndex,
    coverOffset,
  };
}

/**
 * Extracts a raw image record directly from a PalmDB container by `firstImageIndex + offset`.
 * Provides lossless cover recovery even when `coverOffset === 0`.
 */
function extractPalmDbImageRecord(
  bytes: Uint8Array,
  header: KindleHeaderInspection,
  offset: number
): ParsedKindleImage | null {
  if (header.firstImageIndex >= header.numRecords) return null;
  const recordIdx = header.firstImageIndex + offset;
  if (recordIdx < 1 || recordIdx >= header.numRecords) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = view.getUint32(78 + recordIdx * 8, false);
  const end =
    recordIdx + 1 < header.numRecords
      ? view.getUint32(78 + (recordIdx + 1) * 8, false)
      : bytes.length;
  if (start >= end || end > bytes.length) return null;

  const slice = bytes.slice(start, end);
  const fmt = detectImageFormat(`img-${offset}`, slice);
  if (fmt !== 'jpeg' && fmt !== 'png') return null;

  const ext = fmt === 'jpeg' ? 'jpg' : 'png';
  return {
    path: offset === header.coverOffset ? `images/cover.${ext}` : `images/img-${offset}.${ext}`,
    bytes: slice,
    mediaType: fmt === 'jpeg' ? 'image/jpeg' : 'image/png',
    isCover: offset === header.coverOffset,
  };
}

async function resolveResourceUrlToBytes(url: string): Promise<Uint8Array | null> {
  if (!url) return null;
  try {
    if (url.startsWith('blob:')) {
      const res = await fetch(url);
      if (!res.ok) return null;
      return new Uint8Array(await res.arrayBuffer());
    }
    if (url.startsWith('data:')) {
      const comma = url.indexOf(',');
      if (comma < 0) return null;
      const b64 = url.slice(comma + 1);
      if (typeof Buffer !== 'undefined') {
        return new Uint8Array(Buffer.from(b64, 'base64'));
      }
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
      return out;
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeLanguageCode(lang?: string): SupportedLanguage {
  const lower = (lang ?? 'en').trim().toLowerCase();
  if (lower.startsWith('zh-tw') || lower.startsWith('zh-hk')) return 'zh-TW';
  if (lower.startsWith('zh')) return 'zh-CN';
  if (lower.startsWith('es')) return 'es';
  if (lower.startsWith('fr')) return 'fr';
  if (lower.startsWith('de')) return 'de';
  if (lower.startsWith('ja')) return 'ja';
  return 'en';
}

function countPlainWords(html: string): number {
  const plain = html.replace(/<[^>]+>/g, ' ').trim();
  if (!plain) return 0;
  return plain.split(/\s+/).filter(Boolean).length;
}

/**
 * Parses a DRM-free `.azw3`, `.kf8`, `.mobi`, or `.prc` file locally in the browser or Node.
 */
export async function parseKindleBook(
  fileName: string,
  bytes: Uint8Array,
  resourceSaveDir?: string
): Promise<ParsedKindleBook> {
  if (bytes.length === 0) {
    throw new Error('The selected file is empty (0 bytes).');
  }
  if (bytes.length > AZW3_LIMITS.maxBytes) {
    throw new Error(
      `File "${fileName}" (${(bytes.length / (1024 * 1024)).toFixed(1)} MB) exceeds the 50 MB browser limit.`
    );
  }

  const header = inspectKindleBinaryHeader(bytes);
  if (!header.isValidPalmDb) {
    throw new Error(
      `"${fileName}" is not a valid AZW3 / KF8 / MOBI PalmDB container (missing BOOK/MOBI header).`
    );
  }
  if (header.isDrmProtected) {
    throw new Error(
      `DRM_PROTECTED: "${fileName}" is encrypted with Kindle DRM (encryption flag ${header.encryptionType}). ChapterBind only converts DRM-free ebooks and does not strip or bypass DRM.`
    );
  }

  const lowerName = fileName.toLowerCase();
  const tryKf8First = header.isKf8 || lowerName.endsWith('.azw3') || lowerName.endsWith('.kf8');
  const warnings: string[] = [];

  // Pass Uint8Array directly: works identically in both browser (index.browser.mjs) and Node (index.node.mjs)
  const inputArg = bytes;

  let parser: Awaited<ReturnType<typeof initKf8File>> | Awaited<ReturnType<typeof initMobiFile>>;
  let detectedFormat: KindleSourceFormat = tryKf8First ? 'azw3-kf8' : 'mobi';

  try {
    if (tryKf8First) {
      parser = await initKf8File(inputArg, resourceSaveDir);
      detectedFormat = 'azw3-kf8';
    } else {
      parser = await initMobiFile(inputArg, resourceSaveDir);
      detectedFormat = 'mobi';
    }
  } catch {
    // Fallback if an .azw3 extension wraps a standard MOBI 6 stream (common with dual-format / older files)
    if (tryKf8First) {
      parser = await initMobiFile(inputArg, resourceSaveDir);
      detectedFormat = 'mobi';
      warnings.push(
        'File uses a standard Mobipocket (MOBI 6) stream inside an .azw3 container; parsed cleanly with the MOBI reader.'
      );
    } else {
      parser = await initKf8File(inputArg, resourceSaveDir);
      detectedFormat = 'azw3-kf8';
    }
  }

  try {
    const meta = parser.getMetadata();
    const title =
      meta.title?.trim() ||
      fileName.replace(/\.(azw3|kf8|mobi|prc|azw)$/i, '') ||
      'Untitled Book';
    const author =
      (Array.isArray(meta.author) ? meta.author.filter(Boolean).join(', ') : '') ||
      'Unknown Author';
    const language = meta.language?.trim() || 'en';
    const publisher = meta.publisher?.trim() || '';
    const description = meta.description?.trim() || '';
    const identifier = meta.identifier?.trim() || '';

    const images: ParsedKindleImage[] = [];
    const seenBlobMap = new Map<string, string>();
    let coverImage: ParsedKindleImage | null = null;

    // 1. Recover cover image (preferring direct PalmDB lossless read so coverOffset=0 always succeeds)
    if (header.coverOffset !== null) {
      const directCover = extractPalmDbImageRecord(bytes, header, header.coverOffset);
      if (directCover) {
        coverImage = directCover;
        images.push(directCover);
      }
    }
    if (!coverImage && typeof parser.getCoverImage === 'function') {
      const coverUrl = parser.getCoverImage();
      const coverBytes = await resolveResourceUrlToBytes(coverUrl);
      if (coverBytes && coverBytes.length > 0) {
        const fmt = detectImageFormat('cover', coverBytes);
        if (fmt === 'jpeg' || fmt === 'png') {
          coverImage = {
            path: `images/cover.${fmt === 'jpeg' ? 'jpg' : 'png'}`,
            bytes: coverBytes,
            mediaType: fmt === 'jpeg' ? 'image/jpeg' : 'image/png',
            isCover: true,
          };
          images.push(coverImage);
        }
      }
    }

    // 2. Load chapters in spine order and rewrite any parser-generated blob:/data: image URLs to local relative paths
    const spine = parser.getSpine();
    const toc = parser.getToc();
    const chapters: ParsedKindleChapter[] = [];

    for (let idx = 0; idx < spine.length; idx += 1) {
      const item = spine[idx]!;
      const loaded = parser.loadChapter(item.id);
      if (!loaded?.html) continue;

      let html = loaded.html;

      // Replace blob:/data: image srcs with local relative asset paths
      const imgSrcRegex = /(<img\b[^>]*?\bsrc=["'])([^"']+)(["'][^>]*>)/gi;
      const matches = Array.from(html.matchAll(imgSrcRegex));
      for (const m of matches) {
        const rawUrl = m[2] ?? '';
        if (!rawUrl.startsWith('blob:') && !rawUrl.startsWith('data:')) continue;
        let localPath = seenBlobMap.get(rawUrl);
        if (!localPath) {
          const imgBytes = await resolveResourceUrlToBytes(rawUrl);
          if (imgBytes && imgBytes.length > 0) {
            const fmt = detectImageFormat('img', imgBytes);
            if (fmt === 'jpeg' || fmt === 'png') {
              const ext = fmt === 'jpeg' ? 'jpg' : 'png';
              localPath = `images/ch-img-${images.length + 1}.${ext}`;
              seenBlobMap.set(rawUrl, localPath);
              images.push({
                path: localPath,
                bytes: imgBytes,
                mediaType: fmt === 'jpeg' ? 'image/jpeg' : 'image/png',
                isCover: false,
              });
            }
          }
        }
        if (localPath) {
          html = html.split(rawUrl).join(localPath);
        }
      }

      // Extract readable chapter title from heading or TOC or fallback
      const hMatch = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(html);
      const headingTitle = hMatch ? hMatch[1]!.replace(/<[^>]+>/g, '').trim() : '';
      const tocLabel = toc[idx]?.label?.trim() ?? '';
      const chTitle = headingTitle || tocLabel || `Chapter ${idx + 1}`;
      const wordCount = countPlainWords(html);
      const hasImg = /<img\b/i.test(html);

      if (wordCount === 0 && !hasImg) {
        continue;
      }
      // Skip duplicate cover-only wrapper pages at the very start when cover artwork is already extracted
      if (idx === 0 && wordCount === 0 && hasImg && coverImage) {
        continue;
      }

      chapters.push({
        id: item.id || `ch-${chapters.length + 1}`,
        title: headingTitle || tocLabel || (wordCount === 0 ? 'Illustration' : `Chapter ${chapters.length + 1}`),
        html,
        wordCount,
      });
    }

    if (chapters.length === 0) {
      throw new Error(
        'No readable chapter sections could be extracted from this Kindle book.'
      );
    }

    return {
      sourceFileName: fileName,
      sourceSize: bytes.length,
      format: detectedFormat,
      title,
      author,
      language,
      publisher,
      description,
      identifier,
      chapters,
      images,
      coverImage,
      warnings,
    };
  } finally {
    try {
      parser.destroy();
    } catch {
      // ignore cleanup errors
    }
  }
}

/**
 * Converts a parsed DRM-free AZW3/KF8/MOBI book into EPUB 3, MOBI, or standalone Clean HTML.
 */
export async function convertParsedKindleBook(params: {
  book: ParsedKindleBook;
  outputFormat: Azw3OutputFormat;
  titleOverride?: string;
  authorOverride?: string;
  now?: Date;
}): Promise<Azw3ConversionResult> {
  const { book, outputFormat, now } = params;
  const title = params.titleOverride?.trim() || book.title;
  const author = params.authorOverride?.trim() || book.author;

  if (outputFormat === 'epub') {
    const rawFiles: RawInputFile[] = [];

    for (const img of book.images) {
      rawFiles.push({
        relativePath: img.path,
        size: img.bytes.length,
        mimeType: img.mediaType,
        bytes: img.bytes,
      });
    }

    for (let i = 0; i < book.chapters.length; i += 1) {
      const ch = book.chapters[i]!;
      const docHtml = `<!DOCTYPE html><html lang="${escapeXmlText(book.language || 'en')}"><head><meta charset="utf-8"/><title>${escapeXmlText(ch.title)}</title></head><body>${ch.html}</body></html>`;
      const encoded = textEncoder.encode(docHtml);
      rawFiles.push({
        relativePath: `chapter-${String(i + 1).padStart(3, '0')}.html`,
        size: encoded.length,
        mimeType: 'text/html',
        bytes: encoded,
      });
    }

    const empty = createEmptyProject();
    empty.readerCleanup = false; // Preserve converted ebook chapter HTML faithfully
    empty.metadata.title = title;
    empty.metadata.author = author;
    empty.metadata.language = normalizeLanguageCode(book.language);
    if (book.description) empty.metadata.description = book.description;

    const project = await importRawFilesIntoProject(empty, rawFiles, DEFAULT_LIMITS);
    project.metadata.title = title;
    project.metadata.author = author;

    if (book.coverImage) {
      const matchedCover = project.images.find((i) => i.sourcePath === book.coverImage!.path);
      if (matchedCover) {
        project.metadata.coverImageId = matchedCover.id;
        project.metadata.generateDefaultCover = false;
      }
    }

    // Apply parsed chapter titles explicitly
    for (let i = 0; i < project.chapters.length; i += 1) {
      if (book.chapters[i]?.title) {
        project.chapters[i]!.title = book.chapters[i]!.title;
      }
    }

    const built = await buildEpubPackage(project, { now });
    if (!built.ok || !built.bytes) {
      return {
        ok: false,
        outputFormat,
        error: 'Failed to package extracted chapters into EPUB 3.',
        report: {
          title,
          author,
          sourceFormat: book.format,
          chapterCount: book.chapters.length,
          imageCount: book.images.length,
          hasCover: Boolean(book.coverImage),
          outputBytes: 0,
          warnings: book.warnings,
        },
      };
    }

    return {
      ok: true,
      outputFormat,
      bytes: built.bytes,
      fileName: slugifyEbookFileName(title, 'epub'),
      mimeType: 'application/epub+zip',
      report: {
        title,
        author,
        sourceFormat: book.format,
        chapterCount: built.report.chapterCount,
        imageCount: built.report.packagedImageCount,
        hasCover: built.report.hasCover,
        outputBytes: built.bytes.length,
        warnings: [...book.warnings],
      },
    };
  }

  if (outputFormat === 'mobi') {
    const mobiImages: MobiImageInput[] = book.images.map((img) => ({
      key: img.path,
      bytes: img.bytes,
      mediaType: img.mediaType,
      isCover: img.isCover,
    }));
    const recIndexByPath = new Map<string, number>();
    const orderedImgs = book.coverImage
      ? [
          mobiImages.find((i) => i.isCover)!,
          ...mobiImages.filter((i) => !i.isCover),
        ]
      : mobiImages;
    orderedImgs.forEach((img, idx) => {
      recIndexByPath.set(img.key, idx + 1);
    });

    const mobiChapters: MobiChapterInput[] = book.chapters.map((ch) => {
      let body = ch.html;
      for (const [path, recIndex] of recIndexByPath.entries()) {
        body = body.replace(
          new RegExp(`src=["']${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'g'),
          `recindex="${String(recIndex).padStart(5, '0')}"`
        );
      }
      return {
        id: ch.id,
        title: ch.title,
        bodyHtml: body,
      };
    });

    const built = buildMobiFromChapters({
      title,
      author,
      language: book.language || 'en',
      publisher: book.publisher || 'ChapterBind',
      description: book.description,
      identifier: book.identifier,
      chapters: mobiChapters,
      images: orderedImgs,
      includeToc: true,
      useCompression: true,
      now,
    });

    if (!built.ok || !built.mobiBytes) {
      return {
        ok: false,
        outputFormat,
        error: built.error || 'Failed to build MOBI output.',
        report: {
          title,
          author,
          sourceFormat: book.format,
          chapterCount: book.chapters.length,
          imageCount: book.images.length,
          hasCover: Boolean(book.coverImage),
          outputBytes: 0,
          warnings: book.warnings,
        },
      };
    }

    return {
      ok: true,
      outputFormat,
      bytes: built.mobiBytes,
      fileName: slugifyEbookFileName(title, 'mobi'),
      mimeType: 'application/x-mobipocket-ebook',
      report: {
        title,
        author,
        sourceFormat: book.format,
        chapterCount: built.report.chapterCount,
        imageCount: built.report.imageCount,
        hasCover: built.report.hasCover,
        outputBytes: built.mobiBytes.length,
        warnings: [...book.warnings, ...built.report.warnings],
      },
    };
  }

  // Output format: Clean standalone HTML with inline data-URI images
  const imageDataMap = new Map<string, string>();
  for (const img of book.images) {
    imageDataMap.set(img.path, imageToDataUri(img.bytes, img.mediaType));
  }

  const sections = book.chapters
    .map((ch, idx) => {
      let html = ch.html;
      for (const [path, dataUri] of imageDataMap.entries()) {
        html = html.split(path).join(dataUri);
      }
      return `<section id="chapter-${idx + 1}">\n${html}\n</section>`;
    })
    .join('\n<hr />\n');

  const coverBanner = book.coverImage
    ? `<figure style="text-align:center;margin:0 0 2rem;"><img src="${imageToDataUri(
        book.coverImage.bytes,
        book.coverImage.mediaType
      )}" alt="${escapeXmlText(title)} cover" style="max-width:320px;height:auto;border-radius:8px;"/></figure>`
    : '';

  const fullHtml = `<!DOCTYPE html>
<html lang="${escapeXmlText(book.language || 'en')}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeXmlText(title)}</title>
  <style>
    body { max-width: 720px; margin: 2rem auto; padding: 0 1.25rem; font-family: Georgia, serif; line-height: 1.7; color: #1d1d1f; }
    img { max-width: 100%; height: auto; }
    hr { border: 0; border-top: 1px solid #d2d2d7; margin: 2.5rem 0; }
  </style>
</head>
<body>
  <header>
    ${coverBanner}
    <h1>${escapeXmlText(title)}</h1>
    <p><em>${escapeXmlText(author)}</em></p>
  </header>
  <main>
    ${sections}
  </main>
</body>
</html>`;

  const htmlBytes = textEncoder.encode(fullHtml);
  return {
    ok: true,
    outputFormat,
    bytes: htmlBytes,
    fileName: slugifyEbookFileName(title, 'html'),
    mimeType: 'text/html;charset=utf-8',
    report: {
      title,
      author,
      sourceFormat: book.format,
      chapterCount: book.chapters.length,
      imageCount: book.images.length,
      hasCover: Boolean(book.coverImage),
      outputBytes: htmlBytes.length,
      warnings: [...book.warnings],
    },
  };
}

/**
 * Generates an original DRM-free Kindle sample book in memory so users can test the AZW3 / Kindle converter in one click.
 */
export function createSampleKindleBook(): { fileName: string; bytes: Uint8Array } {
  const coverBytes = createSampleCoverArtworkPng(800, 1280, 'ocean');
  const built = buildMobiFromChapters({
    title: 'Pocket Guide to Reflowable Ebooks',
    author: 'ChapterBind Press',
    language: 'en',
    identifier: 'urn:uuid:22222222-3333-4444-8555-666666666601',
    description:
      'An original DRM-free Kindle sample book bundled with ChapterBind to test AZW3 / MOBI to EPUB 3 conversion.',
    chapters: [
      {
        id: 'ch1',
        title: 'Chapter 1: Why EPUB 3 Travels Across Every Reader',
        bodyHtml:
          '<h1>Chapter 1: Why EPUB 3 Travels Across Every Reader</h1>' +
          '<p>DRM-free Kindle ebooks in AZW3 or MOBI format store structured HTML chapters, metadata, and embedded images inside a PalmDB binary container.</p>' +
          '<p>Converting those files to standard EPUB 3 unlocks reading on Apple Books, Kobo, PocketBook, Calibre, and modern Kindle Send-to-Kindle workflows.</p>',
      },
      {
        id: 'ch2',
        title: 'Chapter 2: Clean Typography and Preservation',
        bodyHtml:
          '<h1>Chapter 2: Clean Typography and Preservation</h1>' +
          '<p>During browser-local conversion, headings, lists, quotes, and cover artwork are extracted without uploading your book to any remote server.</p>' +
          '<ul><li>Chapters keep their original reading order.</li><li>Book title, author, and language tags carry into EPUB package metadata.</li><li>Exported EPUB 3 files can go straight into the EPUB Cover Converter for framing tweaks.</li></ul>',
      },
    ],
    images: [
      {
        key: 'cover.png',
        bytes: coverBytes,
        mediaType: 'image/png',
        isCover: true,
      },
    ],
    includeToc: true,
    useCompression: true,
    now: new Date('2026-12-07T12:00:00Z'),
  });

  if (!built.ok || !built.mobiBytes) {
    throw new Error('Could not build sample Kindle book.');
  }
  return {
    fileName: 'pocket-guide-kindle-sample.azw3',
    bytes: built.mobiBytes,
  };
}
