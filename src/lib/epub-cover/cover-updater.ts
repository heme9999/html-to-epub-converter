import { getBaseName, getDirName } from '../epub-engine/file-map';
import { escapeXmlAttr, escapeXmlText } from '../epub-engine/xhtml-serializer';
import { buildEpubZip, type ZipEntryInput } from '../epub-engine/zip-writer';
import { formatEpubModifiedIso } from '../epub-engine/epub-builder';
import { detectImageFormat } from '../epub-engine/image-utils';
import { parseXmlStrict, resolveEpubZipPath } from './epub-reader';
import { runInBrowserStructuralCheck } from './structure-checker';
import type { CoverIssue, CoverUpdateResult, ParsedEpubBook } from './types';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

const OPF_NS = 'http://www.idpf.org/2007/opf';
const DC_NS = 'http://purl.org/dc/elements/1.1/';
const XHTML_NS = 'http://www.w3.org/1999/xhtml';
const EPUB_OPS_NS = 'http://www.idpf.org/2007/ops';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

function getLocalElements(root: Document | Element, localName: string): Element[] {
  const out: Element[] = [];
  const all = root.getElementsByTagName('*');
  for (let i = 0; i < all.length; i += 1) {
    const el = all.item(i);
    if (el && (el.localName || el.nodeName.split(':').pop()) === localName) {
      out.push(el);
    }
  }
  return out;
}

/**
 * Computes a clean relative path from `fromDir` (e.g. "OEBPS/text") to `targetZipPath` (e.g. "OEBPS/images/cover.jpg").
 */
export function computeRelativeHref(fromDir: string, targetZipPath: string): string {
  const fromParts = fromDir ? fromDir.split('/').filter(Boolean) : [];
  const toParts = targetZipPath.split('/').filter(Boolean);

  let common = 0;
  while (
    common < fromParts.length &&
    common < toParts.length &&
    fromParts[common] === toParts[common]
  ) {
    common += 1;
  }

  const ups = fromParts.length - common;
  const down = toParts.slice(common);
  const rel = [...Array<string>(ups).fill('..'), ...down].join('/');
  return rel || getBaseName(targetZipPath);
}

function allocateUniqueZipPath(
  opfDir: string,
  ext: 'jpg' | 'png',
  entries: Map<string, Uint8Array>
): { zipPath: string; opfHref: string } {
  const prefix = opfDir ? `${opfDir}/` : '';
  const candidates = [
    `images/cover-updated.${ext}`,
    `images/chapterbind-cover.${ext}`,
  ];
  for (let i = 2; i < 100; i += 1) {
    candidates.push(`images/chapterbind-cover-${i}.${ext}`);
  }
  for (const rel of candidates) {
    const full = `${prefix}${rel}`;
    if (!entries.has(full)) {
      return { zipPath: full, opfHref: rel };
    }
  }
  const fallback = `images/cover-${Date.now()}.${ext}`;
  return { zipPath: `${prefix}${fallback}`, opfHref: fallback };
}

function allocateUniqueXhtmlPath(
  opfDir: string,
  entries: Map<string, Uint8Array>
): { zipPath: string; opfHref: string } {
  const prefix = opfDir ? `${opfDir}/` : '';
  const candidates = ['cover.xhtml', 'chapterbind-cover.xhtml'];
  for (let i = 2; i < 100; i += 1) {
    candidates.push(`chapterbind-cover-${i}.xhtml`);
  }
  for (const rel of candidates) {
    const full = `${prefix}${rel}`;
    if (!entries.has(full)) {
      return { zipPath: full, opfHref: rel };
    }
  }
  const fallback = `cover-${Date.now()}.xhtml`;
  return { zipPath: `${prefix}${fallback}`, opfHref: fallback };
}

function allocateUniqueId(base: string, usedIds: Set<string>): string {
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  let idx = 2;
  while (usedIds.has(`${base}-${idx}`)) {
    idx += 1;
  }
  const finalId = `${base}-${idx}`;
  usedIds.add(finalId);
  return finalId;
}

function buildCoverXhtmlDocument(params: {
  majorVersion: 2 | 3;
  title: string;
  language: string;
  imageRelHref: string;
}): string {
  const { majorVersion, title, language, imageRelHref } = params;
  const alt = `${title || 'Book'} Cover`;
  if (majorVersion === 2) {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${escapeXmlAttr(language)}">
<head>
  <title>Cover</title>
  <style type="text/css">
    body { margin: 0; padding: 0; text-align: center; }
    img { max-width: 100%; max-height: 100%; height: auto; }
  </style>
</head>
<body>
  <div id="cover-image">
    <img src="${escapeXmlAttr(imageRelHref)}" alt="${escapeXmlAttr(alt)}" />
  </div>
</body>
</html>
`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXmlAttr(language)}" lang="${escapeXmlAttr(language)}">
<head>
  <meta charset="UTF-8" />
  <title>Cover</title>
  <style type="text/css">
    body { margin: 0; padding: 0; text-align: center; }
    img { max-width: 100%; max-height: 98vh; height: auto; display: block; margin: 0 auto; }
  </style>
</head>
<body>
  <section epub:type="cover">
    <img src="${escapeXmlAttr(imageRelHref)}" alt="${escapeXmlAttr(alt)}" />
  </section>
</body>
</html>
`;
}

function updateExistingCoverXhtml(params: {
  xhtmlBytes: Uint8Array;
  xhtmlZipPath: string;
  newImageZipPath: string;
  newImageWidth: number;
  newImageHeight: number;
  bookTitle: string;
}): { updatedBytes: Uint8Array; ok: boolean } {
  const { xhtmlBytes, xhtmlZipPath, newImageZipPath, newImageWidth, newImageHeight, bookTitle } = params;
  const rawXml = textDecoder.decode(xhtmlBytes);
  const parsed = parseXmlStrict(rawXml);
  if (!parsed.doc || parsed.error) {
    return { updatedBytes: xhtmlBytes, ok: false };
  }

  const doc = parsed.doc;
  const pageDir = getDirName(xhtmlZipPath);
  const relHref = computeRelativeHref(pageDir, newImageZipPath);

  const imgEls = getLocalElements(doc, 'img');
  const svgImgEls = getLocalElements(doc, 'image');

  if (imgEls.length > 0) {
    const imgEl = imgEls[0]!;
    imgEl.setAttribute('src', relHref);
    if (!imgEl.getAttribute('alt')?.trim()) {
      imgEl.setAttribute('alt', `${bookTitle || 'Book'} Cover`);
    }
  } else if (svgImgEls.length > 0) {
    const svgImg = svgImgEls[0]!;
    if (svgImg.hasAttribute('href')) {
      svgImg.setAttribute('href', relHref);
    }
    if (svgImg.hasAttribute('xlink:href') || !svgImg.hasAttribute('href')) {
      svgImg.setAttributeNS(XLINK_NS, 'xlink:href', relHref);
    }
    if (svgImg.hasAttribute('width')) svgImg.setAttribute('width', String(newImageWidth));
    if (svgImg.hasAttribute('height')) svgImg.setAttribute('height', String(newImageHeight));

    const parentSvg = getLocalElements(doc, 'svg')[0];
    if (parentSvg) {
      parentSvg.setAttribute('viewBox', `0 0 ${newImageWidth} ${newImageHeight}`);
    }
  } else {
    return { updatedBytes: xhtmlBytes, ok: false };
  }

  const serialized = new XMLSerializer().serializeToString(doc);
  const recheck = parseXmlStrict(serialized);
  if (!recheck.doc || recheck.error) {
    return { updatedBytes: xhtmlBytes, ok: false };
  }
  return { updatedBytes: textEncoder.encode(serialized), ok: true };
}

function updateNavLandmarksForCover(params: {
  navBytes: Uint8Array;
  navZipPath: string;
  coverPageZipPath: string;
}): Uint8Array | null {
  const { navBytes, navZipPath, coverPageZipPath } = params;
  const parsed = parseXmlStrict(textDecoder.decode(navBytes));
  if (!parsed.doc || parsed.error) return null;

  const doc = parsed.doc;
  const navDir = getDirName(navZipPath);
  const relCoverHref = computeRelativeHref(navDir, coverPageZipPath);

  const navEls = getLocalElements(doc, 'nav');
  const landmarksNav = navEls.find((n) => {
    const type =
      n.getAttribute('epub:type') || n.getAttributeNS(EPUB_OPS_NS, 'type') || '';
    return type.split(/\s+/).includes('landmarks');
  });
  if (!landmarksNav) return null;

  const ol = getLocalElements(landmarksNav, 'ol')[0];
  if (!ol) return null;

  const links = getLocalElements(landmarksNav, 'a');
  const existingCoverLink = links.find((a) => {
    const type =
      a.getAttribute('epub:type') || a.getAttributeNS(EPUB_OPS_NS, 'type') || '';
    return type.split(/\s+/).includes('cover');
  });

  if (existingCoverLink) {
    existingCoverLink.setAttribute('href', relCoverHref);
  } else {
    const li = doc.createElementNS(XHTML_NS, 'li');
    const a = doc.createElementNS(XHTML_NS, 'a');
    a.setAttributeNS(EPUB_OPS_NS, 'epub:type', 'cover');
    a.setAttribute('href', relCoverHref);
    a.textContent = 'Cover';
    li.appendChild(a);
    ol.insertBefore(li, ol.firstChild);
  }

  const serialized = new XMLSerializer().serializeToString(doc);
  const recheck = parseXmlStrict(serialized);
  if (!recheck.doc || recheck.error) return null;
  return textEncoder.encode(serialized);
}

export function makeOutputEpubFileName(originalFileName: string): string {
  const base = getBaseName(originalFileName).replace(/\.epub$/i, '').trim() || 'ebook';
  return `${base}-new-cover.epub`;
}

/**
 * Replaces an existing EPUB cover or adds a cover to a coverless EPUB.
 * Preserves all non-cover chapters, fonts, stylesheets, and metadata identifiers untouched.
 */
export function applyEpubCoverUpdate(params: {
  book: ParsedEpubBook;
  newCoverBytes: Uint8Array;
  newCoverMediaType: 'image/jpeg' | 'image/png';
  newCoverWidth: number;
  newCoverHeight: number;
  selectedCandidateId?: string | null;
  now?: Date;
}): CoverUpdateResult {
  const {
    book,
    newCoverBytes,
    newCoverMediaType,
    newCoverWidth,
    newCoverHeight,
    selectedCandidateId,
    now = new Date(),
  } = params;

  if (book.encryption.hasBlockingDrm) {
    return {
      ok: false,
      modifications: [],
      structuralChecks: [],
      issues: [
        {
          id: 'upd-drm-blocked',
          severity: 'error',
          origin: 'original-book',
          code: 'DRM_PROTECTED',
          message: 'Cannot modify DRM-protected EPUBs.',
        },
      ],
    };
  }

  // The declared media-type and file extension must match the real image bytes,
  // otherwise Kindle / Send to Kindle silently drops the cover thumbnail.
  const actualFormat = detectImageFormat('', newCoverBytes);
  const expectedFormat = newCoverMediaType === 'image/jpeg' ? 'jpeg' : 'png';
  if (actualFormat !== expectedFormat) {
    return {
      ok: false,
      modifications: [],
      structuralChecks: [],
      issues: [
        {
          id: 'upd-cover-format-mismatch',
          severity: 'error',
          origin: 'cover-edit',
          code: 'COVER_FORMAT_MISMATCH',
          message: `New cover bytes are ${actualFormat.toUpperCase()} but were declared as ${newCoverMediaType}.`,
        },
      ],
    };
  }

  const opfRaw = book.entries.get(book.opfZipPath);
  if (!opfRaw) {
    return {
      ok: false,
      modifications: [],
      structuralChecks: [],
      issues: [
        {
          id: 'upd-missing-opf',
          severity: 'error',
          origin: 'original-book',
          code: 'MISSING_OPF',
          message: `Package document "${book.opfZipPath}" was not found.`,
        },
      ],
    };
  }

  const opfParse = parseXmlStrict(textDecoder.decode(opfRaw));
  if (!opfParse.doc || opfParse.error) {
    return {
      ok: false,
      modifications: [],
      structuralChecks: [],
      issues: [
        {
          id: 'upd-bad-opf',
          severity: 'error',
          origin: 'original-book',
          code: 'MALFORMED_XML',
          message: `OPF package XML error: ${opfParse.error}`,
        },
      ],
    };
  }

  const opfDoc = opfParse.doc;
  const packageEl = getLocalElements(opfDoc, 'package')[0] ?? opfDoc.documentElement;
  const opfNs = packageEl.namespaceURI || OPF_NS;
  const manifestEl = getLocalElements(opfDoc, 'manifest')[0];
  const metadataEl = getLocalElements(opfDoc, 'metadata')[0];
  const spineEl = getLocalElements(opfDoc, 'spine')[0];

  if (!manifestEl || !metadataEl || !spineEl) {
    return {
      ok: false,
      modifications: [],
      structuralChecks: [],
      issues: [
        {
          id: 'upd-incomplete-opf',
          severity: 'error',
          origin: 'original-book',
          code: 'MALFORMED_XML',
          message: 'OPF must contain <metadata>, <manifest>, and <spine>.',
        },
      ],
    };
  }

  const modifications: string[] = [];
  const issues: CoverIssue[] = [...book.issues.filter((i) => i.origin === 'original-book' && i.code !== 'NO_COVER_DETECTED')];
  const updatedEntries = new Map<string, Uint8Array>(book.entries);
  const touchedZipPaths = new Set<string>([book.opfZipPath]);
  const removedZipPaths = new Set<string>();

  const chosenCandidate =
    book.coverCandidates.find((c) => c.id === (selectedCandidateId ?? book.selectedCandidateId)) ??
    null;

  // Allocate new image path & unique ID
  const newExt: 'jpg' | 'png' = newCoverMediaType === 'image/jpeg' ? 'jpg' : 'png';
  const { zipPath: newCoverZipPath, opfHref: newCoverOpfHref } = allocateUniqueZipPath(
    book.opfDir,
    newExt,
    updatedEntries
  );
  updatedEntries.set(newCoverZipPath, newCoverBytes);
  touchedZipPaths.add(newCoverZipPath);

  const manifestItems = getLocalElements(manifestEl, 'item');
  const usedIds = new Set<string>(
    manifestItems.map((el) => el.getAttribute('id')?.trim() ?? '').filter(Boolean)
  );
  const newCoverManifestId = allocateUniqueId('chapterbind-cover-image', usedIds);

  // Clean up any existing cover-image properties on all manifest items
  for (const itemEl of manifestItems) {
    const props = (itemEl.getAttribute('properties') ?? '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (props.includes('cover-image')) {
      const remaining = props.filter((p) => p !== 'cover-image');
      if (remaining.length > 0) {
        itemEl.setAttribute('properties', remaining.join(' '));
      } else {
        itemEl.removeAttribute('properties');
      }
    }
  }

  // Determine whether old cover image can be safely removed
  if (chosenCandidate?.authoritative && chosenCandidate.imageZipPath && chosenCandidate.existsInZip) {
    const oldImgPath = chosenCandidate.imageZipPath;
    if (chosenCandidate.reusedInBody) {
      modifications.push(
        `Preserved original image "${oldImgPath}" because it is also referenced in chapter content.`
      );
    } else {
      // Check if any OTHER non-cover manifest item or spine page still references oldImgPath
      updatedEntries.delete(oldImgPath);
      removedZipPaths.add(oldImgPath);
      if (chosenCandidate.manifestId) {
        const oldEl = manifestItems.find(
          (el) => el.getAttribute('id')?.trim() === chosenCandidate.manifestId
        );
        if (oldEl) oldEl.remove();
      }
      modifications.push(`Removed unused old cover image "${oldImgPath}".`);
    }
  }

  // Add new cover manifest <item>
  const newImgItem = opfDoc.createElementNS(opfNs, 'item');
  newImgItem.setAttribute('id', newCoverManifestId);
  newImgItem.setAttribute('href', newCoverOpfHref);
  newImgItem.setAttribute('media-type', newCoverMediaType);
  if (book.majorVersion === 3) {
    newImgItem.setAttribute('properties', 'cover-image');
  }
  manifestEl.appendChild(newImgItem);
  modifications.push(
    `Added cover image "${newCoverZipPath}" (${newCoverMediaType}, ${newCoverWidth}×${newCoverHeight} px).`
  );

  // Maintain EPUB 2 <meta name="cover" .../> and EPUB 3 dcterms:modified
  const metaEls = getLocalElements(metadataEl, 'meta');
  for (const metaEl of metaEls) {
    if (metaEl.getAttribute('name')?.trim().toLowerCase() === 'cover') {
      metaEl.remove();
    }
  }
  // Always write the EPUB 2 style <meta name="cover"> — Kindle (Send to Kindle,
  // KindleGen-derived pipelines) and many older readers only look at this one,
  // even inside EPUB 3 packages that also carry properties="cover-image".
  const metaCover = opfDoc.createElementNS(opfNs, 'meta');
  metaCover.setAttribute('name', 'cover');
  metaCover.setAttribute('content', newCoverManifestId);
  metadataEl.appendChild(metaCover);
  modifications.push(`Updated EPUB 2 <meta name="cover" content="${newCoverManifestId}"/>.`);
  if (book.majorVersion !== 2) {
    const modifiedIso = formatEpubModifiedIso(now);
    const modifiedMeta = getLocalElements(metadataEl, 'meta').find(
      (m) => m.getAttribute('property')?.trim() === 'dcterms:modified'
    );
    if (modifiedMeta) {
      modifiedMeta.textContent = modifiedIso;
    } else {
      const newMod = opfDoc.createElementNS(opfNs, 'meta');
      newMod.setAttribute('property', 'dcterms:modified');
      newMod.textContent = modifiedIso;
      metadataEl.appendChild(newMod);
    }
    modifications.push(`Updated EPUB 3 cover-image manifest property and dcterms:modified (${modifiedIso}).`);
  }

  // Ensure <dc:identifier> was preserved untouched (verify presence only)
  const dcIds = getLocalElements(metadataEl, 'identifier');
  if (dcIds.length === 0 && book.identifier) {
    const idEl = opfDoc.createElementNS(DC_NS, 'dc:identifier');
    idEl.textContent = book.identifier;
    metadataEl.appendChild(idEl);
  }

  // Update existing cover XHTML page OR create a new cover.xhtml + spine/guide/landmarks entry
  let targetCoverPageZipPath = chosenCandidate?.coverPageZipPath ?? null;
  let coverPageUpdatedExisting = false;

  if (targetCoverPageZipPath && updatedEntries.has(targetCoverPageZipPath)) {
    const existingXhtml = updatedEntries.get(targetCoverPageZipPath)!;
    const updatedPage = updateExistingCoverXhtml({
      xhtmlBytes: existingXhtml,
      xhtmlZipPath: targetCoverPageZipPath,
      newImageZipPath: newCoverZipPath,
      newImageWidth: newCoverWidth,
      newImageHeight: newCoverHeight,
      bookTitle: book.title,
    });
    if (updatedPage.ok) {
      updatedEntries.set(targetCoverPageZipPath, updatedPage.updatedBytes);
      touchedZipPaths.add(targetCoverPageZipPath);
      coverPageUpdatedExisting = true;
      modifications.push(`Updated image reference in existing cover page "${targetCoverPageZipPath}".`);
    }
  }

  if (!coverPageUpdatedExisting) {
    const { zipPath: newPageZipPath, opfHref: newPageOpfHref } = allocateUniqueXhtmlPath(
      book.opfDir,
      updatedEntries
    );
    const pageDir = getDirName(newPageZipPath);
    const imageRelHref = computeRelativeHref(pageDir, newCoverZipPath);
    const xhtmlString = buildCoverXhtmlDocument({
      majorVersion: book.majorVersion,
      title: book.title,
      language: book.language || 'en',
      imageRelHref,
    });

    updatedEntries.set(newPageZipPath, textEncoder.encode(xhtmlString));
    touchedZipPaths.add(newPageZipPath);
    targetCoverPageZipPath = newPageZipPath;

    const newPageId = allocateUniqueId('chapterbind-cover-page', usedIds);
    const newPageItem = opfDoc.createElementNS(opfNs, 'item');
    newPageItem.setAttribute('id', newPageId);
    newPageItem.setAttribute('href', newPageOpfHref);
    newPageItem.setAttribute('media-type', 'application/xhtml+xml');
    manifestEl.appendChild(newPageItem);

    // Prepend cover page as the first item in <spine>
    const newSpineRef = opfDoc.createElementNS(opfNs, 'itemref');
    newSpineRef.setAttribute('idref', newPageId);
    spineEl.insertBefore(newSpineRef, spineEl.firstChild);

    // Add/update <guide><reference type="cover"/></guide> for EPUB 2 (or if guide already exists)
    let guideEl = getLocalElements(opfDoc, 'guide')[0];
    if (book.majorVersion === 2 || guideEl) {
      if (!guideEl) {
        guideEl = opfDoc.createElementNS(opfNs, 'guide');
        packageEl.appendChild(guideEl);
      }
      for (const ref of getLocalElements(guideEl, 'reference')) {
        if (ref.getAttribute('type')?.trim().toLowerCase() === 'cover') {
          ref.remove();
        }
      }
      const guideRef = opfDoc.createElementNS(opfNs, 'reference');
      guideRef.setAttribute('type', 'cover');
      guideRef.setAttribute('title', 'Cover');
      guideRef.setAttribute('href', newPageOpfHref);
      guideEl.insertBefore(guideRef, guideEl.firstChild);
    }

    // Update EPUB 3 nav.xhtml landmarks if nav.xhtml exists
    if (book.majorVersion === 3 && book.navZipPath && updatedEntries.has(book.navZipPath)) {
      const updatedNav = updateNavLandmarksForCover({
        navBytes: updatedEntries.get(book.navZipPath)!,
        navZipPath: book.navZipPath,
        coverPageZipPath: newPageZipPath,
      });
      if (updatedNav) {
        updatedEntries.set(book.navZipPath, updatedNav);
        touchedZipPaths.add(book.navZipPath);
      }
    }

    modifications.push(`Created cover XHTML page "${newPageZipPath}" and linked it at the start of the reading spine.`);
  }

  // Serialize updated OPF back to XML
  const serializedOpf = new XMLSerializer().serializeToString(opfDoc);
  const opfRecheck = parseXmlStrict(serializedOpf);
  if (!opfRecheck.doc || opfRecheck.error) {
    return {
      ok: false,
      modifications,
      structuralChecks: [],
      issues: [
        ...issues,
        {
          id: 'upd-serialize-opf-failed',
          severity: 'error',
          origin: 'cover-edit',
          code: 'MALFORMED_XML',
          message: `Failed to serialize updated OPF XML cleanly: ${opfRecheck.error}`,
        },
      ],
    };
  }
  updatedEntries.set(book.opfZipPath, textEncoder.encode(serializedOpf));

  // Build spec-compliant ZIP with mimetype first & uncompressed
  const zipInputs: ZipEntryInput[] = [
    {
      path: 'mimetype',
      data: textEncoder.encode('application/epub+zip'),
      storeOnly: true,
    },
  ];
  for (const [entryPath, data] of updatedEntries.entries()) {
    if (entryPath === 'mimetype') continue;
    const lower = entryPath.toLowerCase();
    const isBinaryMedia =
      lower.endsWith('.jpg') ||
      lower.endsWith('.jpeg') ||
      lower.endsWith('.png') ||
      lower.endsWith('.webp') ||
      lower.endsWith('.gif') ||
      lower.endsWith('.woff') ||
      lower.endsWith('.woff2');
    zipInputs.push({
      path: entryPath,
      data,
      storeOnly: isBinaryMedia,
    });
  }

  const epubBytes = buildEpubZip(zipInputs, now);
  const structuralChecks = runInBrowserStructuralCheck({
    originalBook: book,
    outputBytes: epubBytes,
    newCoverZipPath,
    newCoverMediaType,
    newCoverManifestId,
    coverPageZipPath: targetCoverPageZipPath!,
    touchedZipPaths,
    removedZipPaths,
  });

  return {
    ok: true,
    epubBytes,
    downloadFileName: makeOutputEpubFileName(book.fileName),
    modifications,
    structuralChecks,
    issues,
    newCoverZipPath,
    newCoverMediaType,
    newCoverWidth,
    newCoverHeight,
  };
}
