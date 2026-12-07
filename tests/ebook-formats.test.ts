import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { initMobiFile } from '@lingo-reader/mobi-parser';
import { unzipSync, strFromU8 } from 'fflate';
import {
  compressPalmDoc,
  convertEpubToMobi,
  convertParsedKindleBook,
  createSampleKindleBook,
  decompressPalmDoc,
  inspectKindleBinaryHeader,
  parseKindleBook,
  splitUtf8IntoPalmDocRecords,
} from '../src/lib/ebook-formats';
import {
  createSampleEpub2WithCover,
  createSampleEpub3NoCover,
  createSampleEpub3WithCover,
} from '../src/lib/epub-cover';
import { buildEpubZip } from '../src/lib/epub-engine';

const tmpResourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chapterbind-mobi-test-'));

afterAll(() => {
  fs.rmSync(tmpResourceDir, { recursive: true, force: true });
});

describe('Ebook Formats Engine — PalmDOC, EPUB to MOBI & AZW3/Kindle Conversion', () => {
  it('1. compresses and decompresses ASCII and multibyte UTF-8 text losslessly with PalmDOC LZ77', () => {
    const sample =
      '<h1>Chapter 1: Reflowable Ebooks</h1>\n' +
      '<p>Repeated repeated repeated text helps PalmDOC LZ77 achieve crisp compression ratios across long paragraphs.</p>\n' +
      '<p>Bilingual test: 电子书排版与中文字符边界测试 — café résumé naïve — 日本語テスト.</p>'.repeat(12);
    const bytes = new TextEncoder().encode(sample);
    const compressed = compressPalmDoc(bytes);
    expect(compressed.length).toBeLessThan(bytes.length);

    const restored = decompressPalmDoc(compressed);
    expect(new TextDecoder().decode(restored)).toBe(sample);
  });

  it('2. splits UTF-8 buffers into <= 4096-byte records without slicing multibyte characters', () => {
    const utf8Str = '中文字符测试😊'.repeat(900);
    const bytes = new TextEncoder().encode(utf8Str);
    const chunks = splitUtf8IntoPalmDocRecords(bytes, 4096);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4096);
      // Strict UTF-8 decode throws if any chunk broke mid-character
      expect(() => new TextDecoder('utf-8', { fatal: true }).decode(chunk)).not.toThrow();
    }
    const merged = chunks.map((c) => new TextDecoder().decode(c)).join('');
    expect(merged).toBe(utf8Str);
  });

  it('3. converts EPUB 3 (with cover) to a real .mobi file verified by independent @lingo-reader/mobi-parser', async () => {
    const sample = createSampleEpub3WithCover();
    const res = await convertEpubToMobi(sample.fileName, sample.bytes, {
      includeToc: true,
      useCompression: true,
      now: new Date('2026-12-07T12:00:00Z'),
    });

    expect(res.ok).toBe(true);
    expect(res.mobiBytes).toBeDefined();
    expect(res.fileName).toBe('field-notes-on-digital-typography.mobi');
    expect(res.report.hasCover).toBe(true);
    expect(res.report.chapterCount).toBe(1);
    expect(res.report.structuralChecks.every((c) => c.passed)).toBe(true);

    // Independently inspect header & parse with @lingo-reader/mobi-parser
    const header = inspectKindleBinaryHeader(res.mobiBytes!);
    expect(header.isValidPalmDb).toBe(true);
    expect(header.isDrmProtected).toBe(false);
    expect(header.coverOffset).toBe(0);

    const parsedMobi = await initMobiFile(res.mobiBytes!, tmpResourceDir);
    try {
      const meta = parsedMobi.getMetadata();
      expect(meta.title).toBe('Field Notes on Digital Typography');
      expect(meta.author).toContain('ChapterBind Press');

      const spine = parsedMobi.getSpine();
      expect(spine.length).toBeGreaterThan(0);
      const allText = spine
        .map((s) => parsedMobi.loadChapter(s.id)?.html ?? '')
        .join('\n');
      expect(allText).toContain('Reflowable Reading');
    } finally {
      parsedMobi.destroy();
    }
  });

  it('4. converts EPUB 2 (legacy OPF + NCX) and coverless EPUB 3 to valid .mobi files', async () => {
    const epub2 = createSampleEpub2WithCover();
    const res2 = await convertEpubToMobi(epub2.fileName, epub2.bytes);
    expect(res2.ok).toBe(true);
    expect(res2.report.hasCover).toBe(true);
    expect(res2.report.structuralChecks.every((c) => c.passed)).toBe(true);

    const nocover = createSampleEpub3NoCover();
    const resNo = await convertEpubToMobi(nocover.fileName, nocover.bytes, {
      titleOverride: 'Custom Title Override',
      authorOverride: 'Ada Lovelace',
    });
    expect(resNo.ok).toBe(true);
    expect(resNo.report.hasCover).toBe(false);
    expect(resNo.report.title).toBe('Custom Title Override');
    expect(resNo.report.author).toBe('Ada Lovelace');
    expect(resNo.report.structuralChecks.every((c) => c.passed)).toBe(true);

    const parsed = await initMobiFile(resNo.mobiBytes!, tmpResourceDir);
    try {
      expect(parsed.getMetadata().title).toBe('Custom Title Override');
      expect(parsed.getMetadata().author).toContain('Ada Lovelace');
    } finally {
      parsed.destroy();
    }
  });

  it('5. refuses DRM-encrypted EPUB files during EPUB to MOBI conversion', async () => {
    const base = createSampleEpub3WithCover();
    const entries = unzipSync(base.bytes);
    const encXml = `<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
    <enc:CipherData><enc:CipherReference URI="EPUB/chapters/ch1.xhtml"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>`;
    const drmEntries = [
      { path: 'mimetype', data: entries['mimetype']!, store: true },
      ...Object.entries(entries)
        .filter(([k]) => k !== 'mimetype')
        .map(([k, v]) => ({ path: k, data: v })),
      { path: 'META-INF/encryption.xml', data: new TextEncoder().encode(encXml) },
    ];
    const drmZip = buildEpubZip(drmEntries);

    const res = await convertEpubToMobi('drm-protected.epub', drmZip);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/DRM/i);
  });

  it('6. parses DRM-free Kindle sample and converts cleanly to EPUB 3, MOBI, and Clean HTML', async () => {
    const sample = createSampleKindleBook();
    const parsed = await parseKindleBook(sample.fileName, sample.bytes, tmpResourceDir);

    expect(parsed.title).toBe('Pocket Guide to Reflowable Ebooks');
    expect(parsed.author).toBe('ChapterBind Press');
    expect(parsed.chapters.length).toBeGreaterThanOrEqual(2);
    expect(parsed.coverImage).not.toBeNull();

    // Output 1: EPUB 3
    const epubOut = await convertParsedKindleBook({
      book: parsed,
      outputFormat: 'epub',
      now: new Date('2026-12-07T12:00:00Z'),
    });
    expect(epubOut.ok).toBe(true);
    expect(epubOut.bytes).toBeDefined();
    expect(epubOut.fileName).toBe('pocket-guide-to-reflowable-ebooks.epub');
    const epubEntries = unzipSync(epubOut.bytes!);
    expect(strFromU8(epubEntries['mimetype']!)).toBe('application/epub+zip');
    expect(epubEntries['META-INF/container.xml']).toBeDefined();
    expect(epubEntries['EPUB/package.opf']).toBeDefined();
    expect(epubEntries['EPUB/nav.xhtml']).toBeDefined();
    expect(epubOut.report.hasCover).toBe(true);

    // Output 2: MOBI
    const mobiOut = await convertParsedKindleBook({
      book: parsed,
      outputFormat: 'mobi',
    });
    expect(mobiOut.ok).toBe(true);
    expect(mobiOut.fileName).toBe('pocket-guide-to-reflowable-ebooks.mobi');
    expect(inspectKindleBinaryHeader(mobiOut.bytes!).isValidPalmDb).toBe(true);

    // Output 3: Clean HTML
    const htmlOut = await convertParsedKindleBook({
      book: parsed,
      outputFormat: 'html',
    });
    expect(htmlOut.ok).toBe(true);
    expect(htmlOut.fileName).toBe('pocket-guide-to-reflowable-ebooks.html');
    const htmlStr = new TextDecoder().decode(htmlOut.bytes!);
    expect(htmlStr).toContain('Pocket Guide to Reflowable Ebooks');
    expect(htmlStr).toContain('Why EPUB 3 Travels Across Every Reader');
  });

  it('7. detects and refuses DRM-encrypted AZW3 / MOBI files explicitly', async () => {
    const sample = createSampleKindleBook();
    const mutated = sample.bytes.slice();
    const view = new DataView(mutated.buffer);
    const rec0Offset = view.getUint32(78, false);
    // Set PalmDOC encryptionType = 2 (Mobipocket DRM)
    view.setUint16(rec0Offset + 12, 2, false);

    const header = inspectKindleBinaryHeader(mutated);
    expect(header.isDrmProtected).toBe(true);
    expect(header.encryptionType).toBe(2);

    await expect(
      parseKindleBook('locked-book.azw3', mutated, tmpResourceDir)
    ).rejects.toThrow(/DRM_PROTECTED/i);
  });

  it('8. preserves all chapter illustrations and skips cover/nav wrapper pages when spine linear attr is omitted', async () => {
    const samplePath = path.resolve(
      process.cwd(),
      'public/samples/chapterbind-sample-ebook.epub'
    );
    const sampleBytes = new Uint8Array(fs.readFileSync(samplePath));
    const res = await convertEpubToMobi('chapterbind-sample-ebook.epub', sampleBytes);
    expect(res.ok).toBe(true);
    expect(res.report.chapterCount).toBe(3);
    expect(res.report.imageCount).toBe(3); // cover.png + 2 chapter PNG diagrams
    expect(res.report.hasCover).toBe(true);
    expect(res.report.structuralChecks.every((c) => c.passed)).toBe(true);
  });
});
