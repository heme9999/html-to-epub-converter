import {
  convertImageBytesToPngInBrowser,
  detectImageFormat,
  escapeXmlAttr,
  escapeXmlText,
  getDirName,
  stripQueryAndHash,
} from '../epub-engine';
import {
  parseEpubArchive,
  parseXmlStrict,
  resolveEpubZipPath,
  type ParsedEpubBook,
} from '../epub-cover';
import {
  compressPalmDoc,
  decompressPalmDoc,
  PALMDOC_MAX_RECORD_SIZE,
  splitUtf8IntoPalmDocRecords,
} from './palmdoc';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

export interface MobiChapterInput {
  id: string;
  title: string;
  /** Clean HTML fragment for the chapter body (inner HTML). Images may reference imageKey via data-mobi-img or recindex. */
  bodyHtml: string;
}

export interface MobiImageInput {
  key: string;
  bytes: Uint8Array;
  mediaType: 'image/jpeg' | 'image/png';
  isCover?: boolean;
}

export interface MobiStructuralCheckItem {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface MobiBuildOptions {
  title: string;
  author: string;
  language?: string;
  identifier?: string;
  publisher?: string;
  description?: string;
  chapters: MobiChapterInput[];
  images?: MobiImageInput[];
  includeToc?: boolean;
  useCompression?: boolean;
  now?: Date;
}

export interface MobiBuildResult {
  ok: boolean;
  mobiBytes?: Uint8Array;
  fileName?: string;
  error?: string;
  report: {
    title: string;
    author: string;
    language: string;
    chapterCount: number;
    imageCount: number;
    hasCover: boolean;
    uncompressedHtmlBytes: number;
    compressedTextBytes: number;
    totalBytes: number;
    textRecordCount: number;
    compressionMode: 'palmdoc-lz77' | 'uncompressed';
    warnings: string[];
    structuralChecks: MobiStructuralCheckItem[];
  };
}

export interface EpubToMobiOptions {
  titleOverride?: string;
  authorOverride?: string;
  languageOverride?: string;
  includeToc?: boolean;
  useCompression?: boolean;
  now?: Date;
}

const MOBI_LOCALE_MAP: Record<string, number> = {
  en: 0x0409,
  'en-us': 0x0409,
  'en-gb': 0x0809,
  zh: 0x0804,
  'zh-cn': 0x0804,
  'zh-tw': 0x0404,
  es: 0x040a,
  fr: 0x040c,
  de: 0x0407,
  ja: 0x0411,
  ko: 0x0412,
  pt: 0x0416,
  it: 0x0410,
  ru: 0x0419,
};

function mapLanguageToMobiLocale(lang?: string): number {
  const norm = (lang ?? 'en').trim().toLowerCase();
  if (norm in MOBI_LOCALE_MAP) return MOBI_LOCALE_MAP[norm]!;
  const primary = norm.split('-')[0] ?? 'en';
  return MOBI_LOCALE_MAP[primary] ?? 0x0409;
}

function hashUint32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

export function slugifyEbookFileName(title: string, ext: 'mobi' | 'epub' | 'html'): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${slug || 'chapterbind-book'}.${ext}`;
}

function makePalmDbName(title: string): Uint8Array {
  const out = new Uint8Array(32);
  const ascii = title
    .replace(/[^\x20-\x7e]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 31) || 'ChapterBind_Book';
  for (let i = 0; i < ascii.length && i < 31; i += 1) {
    out[i] = ascii.charCodeAt(i);
  }
  return out;
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    target[offset + i] = text.charCodeAt(i) & 0x7f;
  }
}

function concatUint8Arrays(arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrays) total += a.length;
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const a of arrays) {
    merged.set(a, pos);
    pos += a.length;
  }
  return merged;
}

function encodeExthRecord(type: number, data: Uint8Array): Uint8Array {
  const len = 8 + data.length;
  const buf = new Uint8Array(len);
  const view = new DataView(buf.buffer);
  view.setUint32(0, type, false);
  view.setUint32(4, len, false);
  buf.set(data, 8);
  return buf;
}

function encodeExthString(type: number, value: string): Uint8Array {
  return encodeExthRecord(type, textEncoder.encode(value));
}

function encodeExthUint32(type: number, value: number): Uint8Array {
  const data = new Uint8Array(4);
  new DataView(data.buffer).setUint32(0, value >>> 0, false);
  return encodeExthRecord(type, data);
}

function buildExthHeader(records: Uint8Array[]): Uint8Array {
  const body = concatUint8Arrays(records);
  const unpaddedLen = 12 + body.length;
  const paddedLen = Math.ceil(unpaddedLen / 4) * 4;
  const out = new Uint8Array(paddedLen);
  const view = new DataView(out.buffer);
  writeAscii(out, 0, 'EXTH');
  view.setUint32(4, paddedLen, false);
  view.setUint32(8, records.length, false);
  out.set(body, 12);
  return out;
}

/**
 * Formats a 10-digit zero-padded Mobipocket filepos offset.
 */
function formatFilepos(byteOffset: number): string {
  return String(Math.max(0, Math.floor(byteOffset))).padStart(10, '0');
}

/**
 * Assembles the Mobipocket HTML document with exact UTF-8 byte-offset `filepos` TOC links
 * and `<mbp:pagebreak/>` delimiters between chapters.
 */
function assembleMobipocketHtml(params: {
  title: string;
  author: string;
  chapters: MobiChapterInput[];
  includeToc: boolean;
  hasCoverImage: boolean;
}): string {
  const { title, author, chapters, includeToc, hasCoverImage } = params;

  const head =
    `<html><head><title>${escapeXmlText(title)}</title></head><body>\n` +
    (hasCoverImage
      ? `<p align="center"><img recindex="00001" alt="${escapeXmlAttr(title)} cover"/></p><mbp:pagebreak/>\n`
      : '') +
    `<div id="title-page"><h1>${escapeXmlText(title)}</h1>` +
    (author ? `<p><em>${escapeXmlText(author)}</em></p>` : '') +
    `</div><mbp:pagebreak/>\n`;

  const renderDoc = (offsets: number[]) => {
    let tocBlock = '';
    if (includeToc && chapters.length > 0) {
      const items = chapters
        .map((ch, idx) => {
          const fp = formatFilepos(offsets[idx] ?? 0);
          return `<li><a filepos="${fp}">${escapeXmlText(ch.title || `Chapter ${idx + 1}`)}</a></li>`;
        })
        .join('\n');
      tocBlock = `<div id="toc"><h2>Table of Contents</h2><ul>\n${items}\n</ul></div><mbp:pagebreak/>\n`;
    }

    const parts: string[] = [head, tocBlock];
    const chapterMarkers: number[] = [];
    let runningBytes = textEncoder.encode(head + tocBlock).length;

    for (let idx = 0; idx < chapters.length; idx += 1) {
      const ch = chapters[idx]!;
      chapterMarkers.push(runningBytes);
      const sectionHtml =
        `<div id="ch-${idx + 1}">${ch.bodyHtml}</div>` +
        (idx < chapters.length - 1 ? '<mbp:pagebreak/>\n' : '\n');
      parts.push(sectionHtml);
      runningBytes += textEncoder.encode(sectionHtml).length;
    }

    parts.push('</body></html>');
    return {
      html: parts.join(''),
      chapterMarkers,
    };
  };

  // Pass 1 computes exact byte offsets (since every filepos attribute is fixed-width 10 ASCII digits, pass 2 is exact!)
  const first = renderDoc(chapters.map(() => 0));
  const second = renderDoc(first.chapterMarkers);
  return second.html;
}

/**
 * Packs a genuine, spec-valid PalmDB + PalmDOC + MOBI 6 + EXTH binary `.mobi` file.
 */
export function buildMobiFromChapters(options: MobiBuildOptions): MobiBuildResult {
  const title = options.title.trim() || 'Untitled Book';
  const author = options.author.trim() || 'Unknown Author';
  const language = (options.language?.trim() || 'en').slice(0, 16);
  const publisher = options.publisher?.trim() || 'ChapterBind';
  const includeToc = options.includeToc ?? true;
  const useCompression = options.useCompression ?? true;
  const now = options.now ?? new Date();
  const warnings: string[] = [];

  if (!options.chapters || options.chapters.length === 0) {
    return {
      ok: false,
      error: 'No readable chapters were found to package into MOBI.',
      report: {
        title,
        author,
        language,
        chapterCount: 0,
        imageCount: 0,
        hasCover: false,
        uncompressedHtmlBytes: 0,
        compressedTextBytes: 0,
        totalBytes: 0,
        textRecordCount: 0,
        compressionMode: useCompression ? 'palmdoc-lz77' : 'uncompressed',
        warnings,
        structuralChecks: [],
      },
    };
  }

  // Order images with cover first (index 0 => EXTH 201 = 0, recindex = "00001")
  const rawImages = options.images ?? [];
  const coverImg = rawImages.find((img) => img.isCover) ?? null;
  const orderedImages: MobiImageInput[] = coverImg
    ? [coverImg, ...rawImages.filter((img) => img !== coverImg)]
    : [...rawImages];
  const hasCover = Boolean(coverImg);

  const fullHtml = assembleMobipocketHtml({
    title,
    author,
    chapters: options.chapters,
    includeToc,
    hasCoverImage: hasCover,
  });

  const rawHtmlBytes = textEncoder.encode(fullHtml);
  const plainChunks = splitUtf8IntoPalmDocRecords(rawHtmlBytes, PALMDOC_MAX_RECORD_SIZE);
  const textRecords: Uint8Array[] = plainChunks.map((chunk) =>
    useCompression ? compressPalmDoc(chunk) : chunk
  );

  let compressedTextBytes = 0;
  for (const r of textRecords) compressedTextBytes += r.length;

  const textRecordCount = textRecords.length;
  const imageRecords = orderedImages.map((img) => img.bytes);
  const firstImageIndex = imageRecords.length > 0 ? 1 + textRecordCount : 0xffffffff;

  // Build EXTH header
  const exthRecords: Uint8Array[] = [
    encodeExthString(100, author),
    encodeExthString(101, publisher),
    encodeExthString(106, now.toISOString().slice(0, 10)),
    encodeExthString(503, title),
    encodeExthString(524, language),
    encodeExthUint32(204, 201), // Creator software marker
    encodeExthUint32(205, 1),
    encodeExthUint32(206, 0),
    encodeExthUint32(207, 0),
  ];
  if (options.description?.trim()) {
    exthRecords.push(encodeExthString(103, options.description.trim().slice(0, 1500)));
  }
  if (hasCover) {
    exthRecords.push(encodeExthUint32(201, 0)); // CoverOffset = 0 (first image record)
    exthRecords.push(encodeExthUint32(202, 0)); // HasFakeCover = 0
    exthRecords.push(encodeExthUint32(203, 0)); // ThumbnailOffset = 0
  }

  const exthBytes = buildExthHeader(exthRecords);
  const titleUtf8 = textEncoder.encode(title);
  const fullNameOffset = 16 + 232 + exthBytes.length;
  const record0UnpaddedLen = fullNameOffset + titleUtf8.length + 2;
  const record0Len = Math.ceil(record0UnpaddedLen / 4) * 4;
  const record0 = new Uint8Array(record0Len);
  const r0View = new DataView(record0.buffer);

  // PalmDOC header (offsets 0..15)
  r0View.setUint16(0, useCompression ? 2 : 1, false);
  r0View.setUint16(2, 0, false);
  r0View.setUint32(4, rawHtmlBytes.length, false);
  r0View.setUint16(8, textRecordCount, false);
  r0View.setUint16(10, PALMDOC_MAX_RECORD_SIZE, false);
  r0View.setUint16(12, 0, false); // encryptionType = 0 (DRM-free)
  r0View.setUint16(14, 0, false);

  // MOBI 6 header (offsets 16..247, length = 232)
  writeAscii(record0, 16, 'MOBI');
  r0View.setUint32(20, 232, false); // headerLength
  r0View.setUint32(24, 2, false); // mobiType = Mobipocket Book
  r0View.setUint32(28, 65001, false); // UTF-8
  r0View.setUint32(32, hashUint32(options.identifier || title), false);
  r0View.setUint32(36, 6, false); // fileVersion = 6
  for (let off = 40; off < 80; off += 4) {
    r0View.setUint32(off, 0xffffffff, false);
  }
  r0View.setUint32(80, 1 + textRecordCount, false); // firstNonBookIndex
  r0View.setUint32(84, fullNameOffset, false);
  r0View.setUint32(88, titleUtf8.length, false);
  r0View.setUint32(92, mapLanguageToMobiLocale(language), false);
  r0View.setUint32(96, 0, false); // inputLanguage
  r0View.setUint32(100, 0, false); // outputLanguage
  r0View.setUint32(104, 6, false); // minVersion
  r0View.setUint32(108, firstImageIndex, false);
  r0View.setUint32(112, 0, false); // huffRecordOffset
  r0View.setUint32(116, 0, false); // huffRecordCount
  r0View.setUint32(120, 0, false); // huffTableOffset
  r0View.setUint32(124, 0, false); // huffTableLength
  r0View.setUint32(128, 0x40, false); // exthFlags = has EXTH
  r0View.setUint32(164, 0xffffffff, false);
  r0View.setUint32(168, 0xffffffff, false); // drmOffset
  r0View.setUint32(172, 0xffffffff, false); // drmCount
  r0View.setUint32(176, 0, false); // drmSize
  r0View.setUint32(180, 0, false); // drmFlags
  r0View.setUint16(192, 1, false); // firstContentRecord
  r0View.setUint16(194, textRecordCount + imageRecords.length, false); // lastContentRecord
  r0View.setUint32(196, 1, false);
  r0View.setUint32(200, 0xffffffff, false); // fcisRecordNumber
  r0View.setUint32(204, 1, false);
  r0View.setUint32(208, 0xffffffff, false); // flisRecordNumber
  r0View.setUint32(212, 1, false);
  r0View.setUint32(224, 0xffffffff, false);
  r0View.setUint32(228, 0, false);
  r0View.setUint32(232, 0xffffffff, false);
  r0View.setUint32(236, 0xffffffff, false);
  r0View.setUint32(240, 0, false); // extraRecordDataFlags = 0 (no trailing bytes)
  r0View.setUint32(244, 0xffffffff, false); // INDX record offset = none

  // Copy EXTH header and Full Title into Record 0
  record0.set(exthBytes, 248);
  record0.set(titleUtf8, fullNameOffset);

  // EOF marker record (standard Mobipocket trailer)
  const eofRecord = new Uint8Array([0xe9, 0x8e, 0x0d, 0x0a]);
  const allRecords: Uint8Array[] = [record0, ...textRecords, ...imageRecords, eofRecord];

  // Assemble PalmDB Header (78 bytes) + Record Info List (8 * N) + 2-byte zero pad + Record Data
  const numRecords = allRecords.length;
  const headerTotalLen = 78 + numRecords * 8 + 2;
  let dataLen = 0;
  for (const rec of allRecords) dataLen += rec.length;

  const mobiBytes = new Uint8Array(headerTotalLen + dataLen);
  const pdbView = new DataView(mobiBytes.buffer);
  const palmEpochSeconds = Math.floor(now.getTime() / 1000) + 2082844800;

  mobiBytes.set(makePalmDbName(title), 0);
  pdbView.setUint16(32, 0, false);
  pdbView.setUint16(34, 0, false);
  pdbView.setUint32(36, palmEpochSeconds >>> 0, false);
  pdbView.setUint32(40, palmEpochSeconds >>> 0, false);
  pdbView.setUint32(44, 0, false);
  pdbView.setUint32(48, 0, false);
  pdbView.setUint32(52, 0, false);
  pdbView.setUint32(56, 0, false);
  writeAscii(mobiBytes, 60, 'BOOK');
  writeAscii(mobiBytes, 64, 'MOBI');
  pdbView.setUint32(68, numRecords * 2, false);
  pdbView.setUint32(72, 0, false);
  pdbView.setUint16(76, numRecords, false);

  let recordOffset = headerTotalLen;
  for (let i = 0; i < numRecords; i += 1) {
    const rec = allRecords[i]!;
    const entryOffset = 78 + i * 8;
    pdbView.setUint32(entryOffset, recordOffset, false);
    mobiBytes[entryOffset + 4] = 0; // attributes
    const uid = i * 2;
    mobiBytes[entryOffset + 5] = (uid >> 16) & 0xff;
    mobiBytes[entryOffset + 6] = (uid >> 8) & 0xff;
    mobiBytes[entryOffset + 7] = uid & 0xff;
    mobiBytes.set(rec, recordOffset);
    recordOffset += rec.length;
  }

  const structuralChecks = runInBrowserMobiStructuralCheck(mobiBytes, rawHtmlBytes);

  return {
    ok: true,
    mobiBytes,
    fileName: slugifyEbookFileName(title, 'mobi'),
    report: {
      title,
      author,
      language,
      chapterCount: options.chapters.length,
      imageCount: orderedImages.length,
      hasCover,
      uncompressedHtmlBytes: rawHtmlBytes.length,
      compressedTextBytes,
      totalBytes: mobiBytes.length,
      textRecordCount,
      compressionMode: useCompression ? 'palmdoc-lz77' : 'uncompressed',
      warnings,
      structuralChecks,
    },
  };
}

/**
 * Lightweight in-browser binary sanity verification for generated `.mobi` containers.
 */
export function runInBrowserMobiStructuralCheck(
  mobiBytes: Uint8Array,
  expectedRawHtml?: Uint8Array
): MobiStructuralCheckItem[] {
  const checks: MobiStructuralCheckItem[] = [];
  if (mobiBytes.length < 96) {
    return [
      {
        id: 'pdb-size',
        label: 'PalmDB Container Size',
        passed: false,
        detail: 'File is smaller than minimum PalmDB header.',
      },
    ];
  }

  const view = new DataView(mobiBytes.buffer, mobiBytes.byteOffset, mobiBytes.byteLength);
  const typeStr = textDecoder.decode(mobiBytes.subarray(60, 64));
  const creatorStr = textDecoder.decode(mobiBytes.subarray(64, 68));
  const numRecords = view.getUint16(76, false);

  checks.push({
    id: 'pdb-magic',
    label: 'PalmDB BOOK/MOBI Signature',
    passed: typeStr === 'BOOK' && creatorStr === 'MOBI' && numRecords >= 2,
    detail: `Type="${typeStr}", Creator="${creatorStr}", ${numRecords} PalmDB records.`,
  });

  const rec0Offset = view.getUint32(78, false);
  const rec1Offset = view.getUint32(86, false);
  const rec0 = mobiBytes.subarray(rec0Offset, rec1Offset);
  const r0View = new DataView(rec0.buffer, rec0.byteOffset, rec0.byteLength);

  const compression = r0View.getUint16(0, false);
  const textLength = r0View.getUint32(4, false);
  const textRecordCount = r0View.getUint16(8, false);
  const encryption = r0View.getUint16(12, false);
  const mobiMagic = textDecoder.decode(rec0.subarray(16, 20));
  const mobiEncoding = r0View.getUint32(28, false);
  const exthMagic = textDecoder.decode(rec0.subarray(248, 252));

  checks.push({
    id: 'mobi-header',
    label: 'MOBI 6 & UTF-8 Header',
    passed: mobiMagic === 'MOBI' && mobiEncoding === 65001 && encryption === 0,
    detail: `Magic="${mobiMagic}", UTF-8 (${mobiEncoding}), DRM-free (encryption=${encryption}).`,
  });

  checks.push({
    id: 'exth-header',
    label: 'EXTH Metadata Header',
    passed: exthMagic === 'EXTH',
    detail: exthMagic === 'EXTH' ? 'EXTH author/title/language/cover metadata embedded.' : 'Missing EXTH header.',
  });

  // Verify full PalmDOC decompression round-trip across all text records
  let roundTripOk = false;
  let roundTripDetail = '';
  try {
    const decompressedParts: Uint8Array[] = [];
    for (let i = 1; i <= textRecordCount; i += 1) {
      const start = view.getUint32(78 + i * 8, false);
      const end =
        i + 1 < numRecords ? view.getUint32(78 + (i + 1) * 8, false) : mobiBytes.length;
      const slice = mobiBytes.subarray(start, end);
      decompressedParts.push(compression === 2 ? decompressPalmDoc(slice) : slice);
    }
    const merged = concatUint8Arrays(decompressedParts);
    const matchesLen = merged.length === textLength;
    let matchesBytes = matchesLen;
    if (expectedRawHtml && matchesLen) {
      for (let i = 0; i < merged.length; i += 1) {
        if (merged[i] !== expectedRawHtml[i]) {
          matchesBytes = false;
          break;
        }
      }
    }
    roundTripOk = matchesBytes;
    roundTripDetail = matchesBytes
      ? `${textRecordCount} text record(s) decompressed lossless to ${merged.length} UTF-8 bytes.`
      : `Decompressed ${merged.length} bytes vs declared ${textLength} bytes.`;
  } catch (err) {
    roundTripDetail = err instanceof Error ? err.message : 'Decompression error.';
  }

  checks.push({
    id: 'palmdoc-roundtrip',
    label: 'PalmDOC Text Round-Trip',
    passed: roundTripOk,
    detail: roundTripDetail,
  });

  return checks;
}

const ALLOWED_MOBI_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'div', 'section', 'article', 'blockquote', 'pre', 'code',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'strong', 'b', 'em', 'i', 'u', 's', 'sub', 'sup', 'small', 'span',
  'a', 'img', 'br', 'hr', 'figure', 'figcaption',
]);

const STRIP_SUBTREE_TAGS = new Set([
  'script', 'style', 'noscript', 'iframe', 'form', 'input', 'button',
  'select', 'textarea', 'svg', 'audio', 'video', 'object', 'embed',
]);

function serializeMobiNode(
  node: Node,
  chapterDir: string,
  book: ParsedEpubBook,
  registerImage: (zipPath: string) => number | null
): string {
  if (node.nodeType === 3) {
    return escapeXmlText(node.textContent ?? '');
  }
  if (node.nodeType !== 1) {
    return '';
  }
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (STRIP_SUBTREE_TAGS.has(tag)) {
    return '';
  }

  if (tag === 'img') {
    const rawSrc = el.getAttribute('src')?.trim() ?? '';
    if (!rawSrc || /^https?:|^data:|^javascript:/i.test(rawSrc)) {
      return '';
    }
    const resolved = resolveEpubZipPath(chapterDir, rawSrc, book.entries);
    if (!resolved.exists) return '';
    const recIndex = registerImage(resolved.zipPath);
    if (!recIndex) return '';
    const alt = el.getAttribute('alt')?.trim() ?? '';
    return `<img recindex="${String(recIndex).padStart(5, '0')}"${
      alt ? ` alt="${escapeXmlAttr(alt)}"` : ''
    }/>`;
  }

  if (tag === 'br') return '<br/>';
  if (tag === 'hr') return '<hr/>';

  let inner = '';
  for (const child of Array.from(el.childNodes)) {
    inner += serializeMobiNode(child, chapterDir, book, registerImage);
  }

  if (!ALLOWED_MOBI_TAGS.has(tag)) {
    return inner;
  }

  if (tag === 'a') {
    const href = el.getAttribute('href')?.trim() ?? '';
    if (/^https?:\/\/|^mailto:/i.test(href)) {
      return `<a href="${escapeXmlAttr(href)}">${inner}</a>`;
    }
    return inner;
  }

  return `<${tag}>${inner}</${tag}>`;
}

/**
 * Unpacks an uploaded EPUB 2 / EPUB 3 archive in the browser and converts it into a valid `.mobi` file.
 */
export async function convertEpubToMobi(
  fileName: string,
  epubBytes: Uint8Array,
  options: EpubToMobiOptions = {}
): Promise<MobiBuildResult> {
  const book = parseEpubArchive(fileName, epubBytes);
  return convertParsedEpubToMobi(book, options);
}

/**
 * Converts an already-parsed EPUB book (from `parseEpubArchive`) into a `.mobi` file.
 */
export async function convertParsedEpubToMobi(
  book: ParsedEpubBook,
  options: EpubToMobiOptions = {}
): Promise<MobiBuildResult> {
  const warnings: string[] = [];

  if (book.encryption.hasBlockingDrm) {
    return {
      ok: false,
      error:
        'This EPUB contains DRM-encrypted content and cannot be converted. Only DRM-free EPUB files are supported.',
      report: {
        title: book.title,
        author: book.author,
        language: book.language || 'en',
        chapterCount: 0,
        imageCount: 0,
        hasCover: false,
        uncompressedHtmlBytes: 0,
        compressedTextBytes: 0,
        totalBytes: 0,
        textRecordCount: 0,
        compressionMode: options.useCompression === false ? 'uncompressed' : 'palmdoc-lz77',
        warnings,
        structuralChecks: [],
      },
    };
  }

  // Prepare image list with cover image first (recindex 00001)
  const images: MobiImageInput[] = [];
  const imageIndexByZipPath = new Map<string, number>();

  const addImageAsset = async (
    zipPath: string,
    isCover: boolean
  ): Promise<number | null> => {
    if (imageIndexByZipPath.has(zipPath)) {
      return imageIndexByZipPath.get(zipPath)!;
    }
    const raw = book.entries.get(zipPath);
    if (!raw || raw.length === 0) return null;

    const fmt = detectImageFormat(zipPath, raw);
    let finalBytes = raw;
    let mediaType: 'image/jpeg' | 'image/png' | null =
      fmt === 'jpeg' ? 'image/jpeg' : fmt === 'png' ? 'image/png' : null;

    if (!mediaType && (fmt === 'webp' || fmt === 'gif' || fmt === 'bmp')) {
      const converted = await convertImageBytesToPngInBrowser(raw, `image/${fmt}`);
      if (converted) {
        finalBytes = converted.bytes;
        mediaType = 'image/png';
        warnings.push(`Converted "${zipPath}" from ${fmt.toUpperCase()} to PNG for MOBI compatibility.`);
      } else {
        warnings.push(`Skipped unsupported image "${zipPath}" (${fmt.toUpperCase()}).`);
        return null;
      }
    }

    if (!mediaType) {
      warnings.push(`Skipped non-raster or unsupported image "${zipPath}".`);
      return null;
    }

    const recIndex = images.length + 1;
    images.push({
      key: zipPath,
      bytes: finalBytes,
      mediaType,
      isCover,
    });
    imageIndexByZipPath.set(zipPath, recIndex);
    return recIndex;
  };

  // Build manifest lookup map from ParsedEpubBook.manifest
  const manifestById = new Map(book.manifest.map((item) => [item.id, item]));

  // Pre-register cover image so it always gets recindex="00001" and EXTH CoverOffset=0
  const primaryCover =
    book.coverCandidates.find((c) => c.id === book.selectedCandidateId) ??
    book.coverCandidates.find((c) => c.authoritative && c.existsInZip) ??
    book.coverCandidates[0] ??
    null;
  const coverZipPath = primaryCover?.imageZipPath ?? null;
  if (coverZipPath) {
    await addImageAsset(coverZipPath, true);
  }

  // Pre-scan images referenced in spine XHTML documents so we can await async browser conversion cleanly
  const coverXhtmlPaths = new Set(
    book.coverCandidates
      .map((c) => c.coverPageZipPath)
      .filter((p): p is string => Boolean(p))
  );

  const spineDocs: Array<{
    id: string;
    zipPath: string;
    dir: string;
    title: string;
    bodyEl: Element;
  }> = [];

  for (const sp of book.spine) {
    if (sp.linear === 'no') continue;
    const item = manifestById.get(sp.idref);
    if (!item) continue;
    if (
      item.mediaType !== 'application/xhtml+xml' &&
      item.mediaType !== 'text/html'
    ) {
      continue;
    }
    if (item.properties.includes('nav')) continue;
    if (coverXhtmlPaths.has(item.zipPath)) continue;

    const rawBytes = book.entries.get(item.zipPath);
    if (!rawBytes) continue;

    const rawText = textDecoder.decode(rawBytes);
    const xmlRes = parseXmlStrict(rawText);
    const doc = xmlRes.doc ?? new DOMParser().parseFromString(rawText, 'text/html');
    const bodyEl = doc.getElementsByTagName('body')[0] ?? doc.documentElement;
    if (!bodyEl) continue;

    const chapterDir = getDirName(item.zipPath);
    for (const imgEl of Array.from(bodyEl.getElementsByTagName('img'))) {
      const src = imgEl.getAttribute('src')?.trim() ?? '';
      if (!src || /^https?:|^data:|^javascript:/i.test(src)) continue;
      const resolved = resolveEpubZipPath(chapterDir, src, book.entries);
      if (resolved.exists) {
        await addImageAsset(resolved.zipPath, false);
      }
    }

    const headingText =
      bodyEl.querySelector('h1, h2, h3')?.textContent?.trim() ||
      doc.getElementsByTagName('title')[0]?.textContent?.trim() ||
      `Chapter ${spineDocs.length + 1}`;

    spineDocs.push({
      id: item.id,
      zipPath: item.zipPath,
      dir: chapterDir,
      title: headingText,
      bodyEl,
    });
  }

  // Fallback if all spine items were skipped (e.g., unusual single-page book)
  if (spineDocs.length === 0) {
    for (const sp of book.spine) {
      const item = manifestById.get(sp.idref);
      if (!item) continue;
      const rawBytes = book.entries.get(item.zipPath);
      if (!rawBytes) continue;
      const rawText = textDecoder.decode(rawBytes);
      const doc = new DOMParser().parseFromString(rawText, 'text/html');
      if (doc.body && (doc.body.textContent ?? '').trim()) {
        spineDocs.push({
          id: item.id,
          zipPath: item.zipPath,
          dir: getDirName(item.zipPath),
          title: doc.title?.trim() || `Section ${spineDocs.length + 1}`,
          bodyEl: doc.body,
        });
      }
    }
  }

  const chapters: MobiChapterInput[] = spineDocs.map((sd) => {
    let bodyHtml = '';
    for (const child of Array.from(sd.bodyEl.childNodes)) {
      bodyHtml += serializeMobiNode(child, sd.dir, book, (zipPath) => {
        return imageIndexByZipPath.get(zipPath) ?? null;
      });
    }
    return {
      id: sd.id,
      title: sd.title,
      bodyHtml: bodyHtml.trim() || `<p>${escapeXmlText(sd.title)}</p>`,
    };
  });

  const result = buildMobiFromChapters({
    title: options.titleOverride?.trim() || book.title,
    author: options.authorOverride?.trim() || book.author,
    language: options.languageOverride?.trim() || book.language || 'en',
    identifier: book.identifier || undefined,
    chapters,
    images,
    includeToc: options.includeToc ?? true,
    useCompression: options.useCompression ?? true,
    now: options.now,
  });

  if (warnings.length > 0) {
    result.report.warnings = [...warnings, ...result.report.warnings];
  }
  return result;
}

/**
 * Helper to strip query/hash when checking cover path or links externally.
 */
export function normalizeMobiHrefPath(href: string): string {
  return stripQueryAndHash(href).pathPart;
}
