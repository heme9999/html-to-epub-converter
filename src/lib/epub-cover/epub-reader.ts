import { unzipSync } from 'fflate';
import { getDirName, safeDecodeUri, sanitizeRelativePath, stripQueryAndHash } from '../epub-engine/file-map';
import {
  EPUB_COVER_LIMITS,
  type CoverIssue,
  type EncryptionAnalysis,
  type EpubGuideRef,
  type EpubManifestItem,
  type EpubSpineItem,
  type ParsedEpubBook,
} from './types';
import { detectCoverCandidates } from './cover-detector';

const textDecoder = new TextDecoder('utf-8', { fatal: false });

const FONT_OBFUSCATION_ALGORITHMS = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
]);

function isFontPathOrType(uri: string, manifestByZipPath: Map<string, EpubManifestItem>): boolean {
  const item = manifestByZipPath.get(uri);
  if (item) {
    const mt = item.mediaType.toLowerCase();
    if (
      mt.startsWith('font/') ||
      mt.includes('font') ||
      mt === 'application/vnd.ms-opentype'
    ) {
      return true;
    }
  }
  const lower = uri.toLowerCase();
  return (
    lower.endsWith('.ttf') ||
    lower.endsWith('.otf') ||
    lower.endsWith('.woff') ||
    lower.endsWith('.woff2') ||
    lower.endsWith('.eot')
  );
}

/**
 * Resolves a relative href inside an EPUB directory against existing ZIP entry keys.
 */
export function resolveEpubZipPath(
  baseDir: string,
  rawHref: string,
  entries: Map<string, Uint8Array>
): { zipPath: string; exists: boolean } {
  const { pathPart } = stripQueryAndHash(rawHref);
  const cleanRel = pathPart.replace(/\\/g, '/').trim();
  const baseSegments = baseDir ? baseDir.split('/').filter(Boolean) : [];
  const rawSegments = cleanRel.startsWith('/')
    ? cleanRel.slice(1).split('/')
    : [...baseSegments, ...cleanRel.split('/')];

  const resolvedSegments: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (resolvedSegments.length > 0) resolvedSegments.pop();
      continue;
    }
    resolvedSegments.push(seg);
  }
  const rawCandidate = resolvedSegments.join('/');
  if (entries.has(rawCandidate)) {
    return { zipPath: rawCandidate, exists: true };
  }

  const decodedCandidate = safeDecodeUri(rawCandidate);
  if (entries.has(decodedCandidate)) {
    return { zipPath: decodedCandidate, exists: true };
  }

  // Case-insensitive fallback if ZIP entry casing differs slightly
  const lowerDecoded = decodedCandidate.toLowerCase();
  for (const key of entries.keys()) {
    if (key.toLowerCase() === lowerDecoded) {
      return { zipPath: key, exists: true };
    }
  }

  return { zipPath: decodedCandidate || rawCandidate, exists: false };
}

/**
 * Pre-scans ZIP Central Directory before inflating to protect against zip bombs or corrupt archives.
 */
function inspectZipCentralDirectory(bytes: Uint8Array): {
  entryCount: number;
  totalUncompressed: number;
} {
  if (bytes.length < 22) {
    throw new Error('File is too small to be a valid ZIP/EPUB archive.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (0x06054b50) within last 64KB + 22 bytes
  const searchStart = Math.max(0, bytes.length - 65_557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= searchStart; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid EPUB archive: ZIP End of Central Directory record not found.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (totalEntries > EPUB_COVER_LIMITS.maxEntryCount) {
    throw new Error(
      `EPUB contains ${totalEntries} ZIP entries, exceeding the ${EPUB_COVER_LIMITS.maxEntryCount} entry limit.`
    );
  }

  if (cdOffset + cdSize > bytes.length) {
    throw new Error('Corrupted EPUB archive: ZIP Central Directory extends past end of file.');
  }

  let cursor = cdOffset;
  let totalUncompressed = 0;
  let scanned = 0;
  while (cursor + 46 <= cdOffset + cdSize && scanned < totalEntries) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Corrupted EPUB archive: invalid ZIP Central Directory header.');
    }
    const uncompSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);

    totalUncompressed += uncompSize;
    if (totalUncompressed > EPUB_COVER_LIMITS.maxUncompressedBytes) {
      throw new Error(
        `EPUB uncompressed size exceeds the ${(EPUB_COVER_LIMITS.maxUncompressedBytes / (1024 * 1024)).toFixed(0)} MB limit.`
      );
    }

    cursor += 46 + nameLen + extraLen + commentLen;
    scanned += 1;
  }

  return { entryCount: totalEntries, totalUncompressed };
}

export function parseXmlStrict(xmlText: string): {
  doc: Document | null;
  error: string | null;
} {
  if (typeof DOMParser === 'undefined') {
    throw new Error('DOMParser is unavailable in this environment.');
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parserError = doc.getElementsByTagName('parsererror')[0];
  if (parserError) {
    return {
      doc: null,
      error: parserError.textContent?.trim() || 'XML parsing error',
    };
  }
  return { doc, error: null };
}

function getElementsByLocalName(root: Document | Element, localName: string): Element[] {
  const result: Element[] = [];
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i += 1) {
    const el = all.item(i);
    if (el && (el.localName || el.nodeName.split(':').pop()) === localName) {
      result.push(el);
    }
  }
  return result;
}

function analyzeEncryptionXml(
  entries: Map<string, Uint8Array>,
  manifestByZipPath: Map<string, EpubManifestItem>
): EncryptionAnalysis {
  const encBytes = entries.get('META-INF/encryption.xml');
  if (!encBytes) {
    return {
      hasEncryptionXml: false,
      hasFontObfuscation: false,
      hasBlockingDrm: false,
      encryptedNonFontUris: [],
      obfuscatedFontUris: [],
    };
  }

  const xmlText = textDecoder.decode(encBytes);
  const { doc, error } = parseXmlStrict(xmlText);
  if (!doc || error) {
    return {
      hasEncryptionXml: true,
      hasFontObfuscation: false,
      hasBlockingDrm: true,
      encryptedNonFontUris: ['META-INF/encryption.xml (unparseable)'],
      obfuscatedFontUris: [],
    };
  }

  const encryptedNodes = getElementsByLocalName(doc, 'EncryptedData');
  const obfuscatedFontUris: string[] = [];
  const encryptedNonFontUris: string[] = [];

  for (const node of encryptedNodes) {
    const methodEl = getElementsByLocalName(node, 'EncryptionMethod')[0];
    const algorithm = methodEl?.getAttribute('Algorithm')?.trim() ?? '';
    const refEl = getElementsByLocalName(node, 'CipherReference')[0];
    const rawUri = refEl?.getAttribute('URI')?.trim() ?? '';
    const resolvedUri = rawUri
      ? resolveEpubZipPath('', rawUri, entries).zipPath
      : '(unspecified resource)';

    const isFontAlg = FONT_OBFUSCATION_ALGORITHMS.has(algorithm);
    const isFontRes = rawUri ? isFontPathOrType(resolvedUri, manifestByZipPath) : false;

    if (isFontAlg && isFontRes) {
      obfuscatedFontUris.push(resolvedUri);
    } else {
      encryptedNonFontUris.push(resolvedUri);
    }
  }

  // If META-INF/rights.xml or Adobe/Apple DRM markers exist alongside non-font encryption
  if (entries.has('META-INF/rights.xml') && encryptedNonFontUris.length === 0 && encryptedNodes.length > 0) {
    encryptedNonFontUris.push('META-INF/rights.xml');
  }

  return {
    hasEncryptionXml: true,
    hasFontObfuscation: obfuscatedFontUris.length > 0,
    hasBlockingDrm: encryptedNonFontUris.length > 0,
    encryptedNonFontUris,
    obfuscatedFontUris,
  };
}

/**
 * Reads and inspects an existing EPUB 2 or EPUB 3 archive in browser memory without executing scripts
 * or fetching external URLs.
 */
export function parseEpubArchive(fileName: string, bytes: Uint8Array): ParsedEpubBook {
  const issues: CoverIssue[] = [];
  const cleanFileName = sanitizeRelativePath(fileName) || 'book.epub';

  if (bytes.length > EPUB_COVER_LIMITS.maxEpubBytes) {
    throw new Error(
      `EPUB file "${cleanFileName}" (${(bytes.length / (1024 * 1024)).toFixed(2)} MB) exceeds the ${(EPUB_COVER_LIMITS.maxEpubBytes / (1024 * 1024)).toFixed(0)} MB file size limit.`
    );
  }

  // 1. Safe ZIP Central Directory check before inflating
  inspectZipCentralDirectory(bytes);

  // 2. Inflate ZIP entries
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes);
  } catch (err) {
    throw new Error(
      `Failed to unzip "${cleanFileName}": ${err instanceof Error ? err.message : 'corrupted ZIP archive'}.`
    );
  }

  const entries = new Map<string, Uint8Array>();
  for (const [rawPath, entryBytes] of Object.entries(unzipped)) {
    // Ignore directory placeholders ending in '/'
    if (rawPath.endsWith('/')) continue;
    entries.set(rawPath, entryBytes);
  }

  // Check mimetype presence
  const mimetypeBytes = entries.get('mimetype');
  if (!mimetypeBytes || textDecoder.decode(mimetypeBytes).trim() !== 'application/epub+zip') {
    issues.push({
      id: 'orig-invalid-mimetype',
      severity: 'warning',
      origin: 'original-book',
      code: 'INVALID_MIMETYPE',
      message:
        'Original archive did not contain an exact "application/epub+zip" mimetype entry; repackaging will write a compliant mimetype first.',
    });
  }

  // 3. Locate package OPF via META-INF/container.xml
  const containerXmlPath = 'META-INF/container.xml';
  const containerBytes = entries.get(containerXmlPath);
  if (!containerBytes) {
    throw new Error('Missing META-INF/container.xml — this file is not a valid EPUB package.');
  }

  const containerParse = parseXmlStrict(textDecoder.decode(containerBytes));
  if (!containerParse.doc || containerParse.error) {
    throw new Error(`Malformed META-INF/container.xml: ${containerParse.error ?? 'invalid XML'}`);
  }

  const rootfiles = getElementsByLocalName(containerParse.doc, 'rootfile');
  const opfRootfile =
    rootfiles.find(
      (rf) => rf.getAttribute('media-type')?.trim() === 'application/oebps-package+xml'
    ) ?? rootfiles[0];
  const opfFullPathRaw = opfRootfile?.getAttribute('full-path')?.trim() ?? '';
  if (!opfFullPathRaw) {
    throw new Error('META-INF/container.xml does not declare a package OPF rootfile.');
  }

  const opfLookup = resolveEpubZipPath('', opfFullPathRaw, entries);
  if (!opfLookup.exists) {
    throw new Error(`Declared OPF package document "${opfFullPathRaw}" was not found in the ZIP.`);
  }
  const opfZipPath = opfLookup.zipPath;
  const opfDir = getDirName(opfZipPath);

  // 4. Parse OPF document
  const opfBytes = entries.get(opfZipPath)!;
  const opfParse = parseXmlStrict(textDecoder.decode(opfBytes));
  if (!opfParse.doc || opfParse.error) {
    throw new Error(`Malformed OPF package document "${opfZipPath}": ${opfParse.error ?? 'invalid XML'}`);
  }

  const opfDoc = opfParse.doc;
  const packageEl = getElementsByLocalName(opfDoc, 'package')[0] ?? opfDoc.documentElement;
  const epubVersion = packageEl.getAttribute('version')?.trim() || '3.0';
  const majorVersion: 2 | 3 = epubVersion.startsWith('2') ? 2 : 3;

  const metadataEl = getElementsByLocalName(opfDoc, 'metadata')[0];
  const title =
    (metadataEl ? getElementsByLocalName(metadataEl, 'title')[0]?.textContent?.trim() : '') ||
    cleanFileName.replace(/\.epub$/i, '');
  const author =
    (metadataEl ? getElementsByLocalName(metadataEl, 'creator')[0]?.textContent?.trim() : '') ||
    'Unknown Author';
  const identifier =
    (metadataEl ? getElementsByLocalName(metadataEl, 'identifier')[0]?.textContent?.trim() : '') ||
    '';
  const language =
    (metadataEl ? getElementsByLocalName(metadataEl, 'language')[0]?.textContent?.trim() : '') ||
    'en';

  // EPUB 2 <meta name="cover" content="..."/>
  let metaCoverId: string | null = null;
  if (metadataEl) {
    const metas = getElementsByLocalName(metadataEl, 'meta');
    const coverMetas = metas.filter((m) => m.getAttribute('name')?.trim().toLowerCase() === 'cover');
    if (coverMetas.length > 1) {
      issues.push({
        id: 'orig-multi-meta-cover',
        severity: 'warning',
        origin: 'original-book',
        code: 'CONFLICTING_COVER_DECLARATIONS',
        message: `Original OPF declares ${coverMetas.length} <meta name="cover"> tags; updating the cover will normalize this to a single declaration.`,
      });
    }
    metaCoverId = coverMetas[0]?.getAttribute('content')?.trim() || null;
  }

  // Manifest items
  const manifestEl = getElementsByLocalName(opfDoc, 'manifest')[0];
  if (!manifestEl) {
    throw new Error(`Package OPF "${opfZipPath}" is missing <manifest>.`);
  }

  const manifest: EpubManifestItem[] = [];
  const manifestByZipPath = new Map<string, EpubManifestItem>();
  let navZipPath: string | null = null;

  for (const itemEl of getElementsByLocalName(manifestEl, 'item')) {
    const id = itemEl.getAttribute('id')?.trim() ?? '';
    const href = itemEl.getAttribute('href')?.trim() ?? '';
    const mediaType = itemEl.getAttribute('media-type')?.trim() ?? '';
    const properties = (itemEl.getAttribute('properties') ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!id || !href) continue;

    const resolved = resolveEpubZipPath(opfDir, href, entries);
    const item: EpubManifestItem = {
      id,
      href,
      zipPath: resolved.zipPath,
      mediaType,
      properties,
      existsInZip: resolved.exists,
    };
    manifest.push(item);
    manifestByZipPath.set(resolved.zipPath, item);
    if (properties.includes('nav')) {
      navZipPath = resolved.zipPath;
    }
  }

  // Spine
  const spineEl = getElementsByLocalName(opfDoc, 'spine')[0];
  if (!spineEl) {
    throw new Error(`Package OPF "${opfZipPath}" is missing <spine>.`);
  }
  const spine: EpubSpineItem[] = [];
  for (const refEl of getElementsByLocalName(spineEl, 'itemref')) {
    const idref = refEl.getAttribute('idref')?.trim() ?? '';
    if (!idref) continue;
    spine.push({
      idref,
      linear: refEl.getAttribute('linear'),
    });
  }

  // Guide (EPUB 2 / legacy)
  const guideEl = getElementsByLocalName(opfDoc, 'guide')[0];
  const guide: EpubGuideRef[] = [];
  if (guideEl) {
    for (const refEl of getElementsByLocalName(guideEl, 'reference')) {
      const type = refEl.getAttribute('type')?.trim() ?? '';
      const refTitle = refEl.getAttribute('title')?.trim() ?? '';
      const href = refEl.getAttribute('href')?.trim() ?? '';
      if (!type || !href) continue;
      const resolved = resolveEpubZipPath(opfDir, href, entries);
      guide.push({
        type,
        title: refTitle,
        href,
        zipPath: resolved.zipPath,
      });
    }
  }

  // 5. Inspect META-INF/encryption.xml (font obfuscation vs DRM)
  const encryption = analyzeEncryptionXml(entries, manifestByZipPath);
  if (encryption.hasFontObfuscation && !encryption.hasBlockingDrm) {
    issues.push({
      id: 'orig-font-obfuscation',
      severity: 'info',
      origin: 'original-book',
      code: 'FONT_OBFUSCATION_PRESENT',
      message: `Detected standard EPUB font obfuscation on ${encryption.obfuscatedFontUris.length} font file(s). Embedded fonts will be preserved untouched.`,
    });
  }
  if (encryption.hasBlockingDrm) {
    issues.push({
      id: 'orig-drm-blocked',
      severity: 'error',
      origin: 'original-book',
      code: 'DRM_PROTECTED',
      message: `Encrypted or DRM-protected resources detected (${encryption.encryptedNonFontUris.slice(0, 3).join(', ')}). DRM removal is not supported.`,
    });
  }

  // Record pre-existing missing manifest files / dangling spine items transparently
  const manifestIds = new Set(manifest.map((m) => m.id));
  const missingManifestCount = manifest.filter((m) => !m.existsInZip).length;
  if (missingManifestCount > 0) {
    issues.push({
      id: 'orig-preexisting-missing',
      severity: 'warning',
      origin: 'original-book',
      code: 'PREEXISTING_MISSING_RESOURCE',
      message: `Original EPUB already has ${missingManifestCount} manifest resource(s) missing from the ZIP container.`,
    });
  }
  const danglingSpineCount = spine.filter((s) => !manifestIds.has(s.idref)).length;
  if (danglingSpineCount > 0) {
    issues.push({
      id: 'orig-preexisting-spine',
      severity: 'warning',
      origin: 'original-book',
      code: 'PREEXISTING_DANGLING_SPINE',
      message: `Original EPUB OPF already contains ${danglingSpineCount} spine itemref(s) without a matching manifest ID.`,
    });
  }

  // 6. Detect cover candidates & conflicts
  const partialBook: Omit<ParsedEpubBook, 'coverCandidates' | 'selectedCandidateId' | 'hasConflictingDeclarations'> = {
    fileName: cleanFileName,
    epubSize: bytes.length,
    epubVersion,
    majorVersion,
    title,
    author,
    identifier,
    language,
    containerXmlPath,
    opfZipPath,
    opfDir,
    navZipPath,
    entries,
    manifest,
    spine,
    guide,
    metaCoverId,
    encryption,
    issues,
  };

  const detection = detectCoverCandidates(partialBook);

  return {
    ...partialBook,
    coverCandidates: detection.candidates,
    selectedCandidateId: detection.primaryCandidateId,
    hasConflictingDeclarations: detection.hasConflictingDeclarations,
    issues: [...issues, ...detection.issues],
  };
}
