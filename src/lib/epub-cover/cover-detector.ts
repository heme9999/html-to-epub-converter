import { getDirName } from '../epub-engine/file-map';
import { detectImageFormat, inspectImageDimensions } from '../epub-engine/image-utils';
import { resolveEpubZipPath } from './epub-reader';
import type {
  CoverCandidate,
  CoverCandidateKind,
  CoverIssue,
  EpubManifestItem,
  ParsedEpubBook,
} from './types';

const textDecoder = new TextDecoder('utf-8', { fatal: false });

function isXhtmlOrHtmlMediaType(mediaType: string): boolean {
  const mt = mediaType.toLowerCase();
  return mt === 'application/xhtml+xml' || mt === 'text/html';
}

function isRasterCoverMediaType(mediaType: string, bytes: Uint8Array | null, path: string): boolean {
  const mt = mediaType.toLowerCase();
  if (mt === 'image/jpeg' || mt === 'image/jpg' || mt === 'image/png') return true;
  if (mt === 'image/svg+xml') return false;
  if (bytes) {
    const fmt = detectImageFormat(path, bytes, mt);
    return fmt === 'jpeg' || fmt === 'png';
  }
  return false;
}

/**
 * Extracts image references from a cover XHTML document offline without DOM execution.
 */
function findImagesInsideXhtml(
  xhtmlZipPath: string,
  entries: Map<string, Uint8Array>
): string[] {
  const bytes = entries.get(xhtmlZipPath);
  if (!bytes) return [];
  const xml = textDecoder.decode(bytes);
  if (typeof DOMParser === 'undefined') return [];

  const doc = new DOMParser().parseFromString(xml, 'text/html');
  const pageDir = getDirName(xhtmlZipPath);
  const resolvedPaths: string[] = [];

  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = img.getAttribute('src')?.trim();
    if (!src) continue;
    const res = resolveEpubZipPath(pageDir, src, entries);
    if (!resolvedPaths.includes(res.zipPath)) resolvedPaths.push(res.zipPath);
  }

  // Support <svg><image xlink:href="..." /> or href="..."</svg> cover wrappers
  for (const svgImg of Array.from(doc.querySelectorAll('image'))) {
    const href =
      svgImg.getAttribute('href')?.trim() ||
      svgImg.getAttribute('xlink:href')?.trim() ||
      '';
    if (!href) continue;
    const res = resolveEpubZipPath(pageDir, href, entries);
    if (!resolvedPaths.includes(res.zipPath)) resolvedPaths.push(res.zipPath);
  }

  return resolvedPaths;
}

function findLandmarkCoverPagePath(
  navZipPath: string | null,
  entries: Map<string, Uint8Array>
): string | null {
  if (!navZipPath) return null;
  const bytes = entries.get(navZipPath);
  if (!bytes || typeof DOMParser === 'undefined') return null;

  const doc = new DOMParser().parseFromString(textDecoder.decode(bytes), 'text/html');
  const navDir = getDirName(navZipPath);
  for (const a of Array.from(doc.querySelectorAll('a'))) {
    const epubType =
      a.getAttribute('epub:type') ||
      a.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ||
      '';
    if (epubType.split(/\s+/).includes('cover')) {
      const href = a.getAttribute('href')?.trim();
      if (href) {
        return resolveEpubZipPath(navDir, href, entries).zipPath;
      }
    }
  }
  return null;
}

/**
 * Checks whether a given image ZIP path is referenced by any chapter, nav, or CSS asset
 * (excluding the cover XHTML page itself).
 */
export function findImageUsagesInBook(
  targetImageZipPath: string,
  manifest: EpubManifestItem[],
  entries: Map<string, Uint8Array>,
  excludePageZipPaths: Set<string>
): string[] {
  const usedIn: string[] = [];
  const lowerTarget = targetImageZipPath.toLowerCase();

  for (const item of manifest) {
    if (excludePageZipPaths.has(item.zipPath)) continue;
    const raw = entries.get(item.zipPath);
    if (!raw) continue;

    const itemDir = getDirName(item.zipPath);
    if (isXhtmlOrHtmlMediaType(item.mediaType)) {
      const htmlText = textDecoder.decode(raw);
      if (typeof DOMParser !== 'undefined') {
        const doc = new DOMParser().parseFromString(htmlText, 'text/html');
        const refs: string[] = [];
        for (const el of Array.from(doc.querySelectorAll('img, image'))) {
          const ref =
            el.getAttribute('src') ||
            el.getAttribute('href') ||
            el.getAttribute('xlink:href') ||
            '';
          if (ref.trim()) refs.push(ref.trim());
        }
        const matched = refs.some((ref) => {
          const res = resolveEpubZipPath(itemDir, ref, entries);
          return res.zipPath.toLowerCase() === lowerTarget;
        });
        if (matched) usedIn.push(item.zipPath);
      }
    } else if (item.mediaType.toLowerCase() === 'text/css') {
      const cssText = textDecoder.decode(raw);
      const regex = /url\(\s*['"]?([^'")]+)['"]?\s*\)/gi;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(cssText)) !== null) {
        const ref = match[1]?.trim();
        if (!ref || ref.startsWith('data:')) continue;
        const res = resolveEpubZipPath(itemDir, ref, entries);
        if (res.zipPath.toLowerCase() === lowerTarget) {
          usedIn.push(item.zipPath);
          break;
        }
      }
    }
  }

  return usedIn;
}

export function detectCoverCandidates(
  book: Omit<ParsedEpubBook, 'coverCandidates' | 'selectedCandidateId' | 'hasConflictingDeclarations'>
): {
  candidates: CoverCandidate[];
  primaryCandidateId: string | null;
  hasConflictingDeclarations: boolean;
  issues: CoverIssue[];
} {
  const issues: CoverIssue[] = [];
  const candidates: CoverCandidate[] = [];
  const manifestById = new Map(book.manifest.map((m) => [m.id, m]));
  const manifestByZip = new Map(book.manifest.map((m) => [m.zipPath, m]));

  // Identify cover XHTML pages first so we can exclude them when checking body image reuse
  const guideCoverRef = book.guide.find((g) => g.type.toLowerCase() === 'cover') ?? null;
  const landmarkCoverPagePath = findLandmarkCoverPagePath(book.navZipPath, book.entries);

  const coverPagePaths = new Set<string>();
  if (guideCoverRef) coverPagePaths.add(guideCoverRef.zipPath);
  if (landmarkCoverPagePath) coverPagePaths.add(landmarkCoverPagePath);

  const buildCandidate = (params: {
    kind: CoverCandidateKind;
    authoritative: boolean;
    label: string;
    manifestItem: EpubManifestItem | null;
    imageZipPath: string | null;
    coverPageZipPath: string | null;
  }): CoverCandidate => {
    const imgPath = params.imageZipPath ?? params.manifestItem?.zipPath ?? null;
    const rawBytes = imgPath ? book.entries.get(imgPath) ?? null : null;
    const existsInZip = Boolean(imgPath && rawBytes);
    const mediaType =
      params.manifestItem?.mediaType ||
      (imgPath ? manifestByZip.get(imgPath)?.mediaType : null) ||
      null;
    const supportedRaster = Boolean(
      imgPath && rawBytes && isRasterCoverMediaType(mediaType ?? '', rawBytes, imgPath)
    );
    const dims = rawBytes ? inspectImageDimensions(rawBytes, mediaType ?? undefined) : null;
    const reusedInPaths = imgPath
      ? findImageUsagesInBook(imgPath, book.manifest, book.entries, coverPagePaths)
      : [];

    return {
      id: `cand-${candidates.length + 1}-${params.kind}`,
      kind: params.kind,
      authoritative: params.authoritative,
      label: params.label,
      manifestId: params.manifestItem?.id ?? (imgPath ? manifestByZip.get(imgPath)?.id ?? null : null),
      imageZipPath: imgPath,
      coverPageZipPath: params.coverPageZipPath,
      mediaType,
      existsInZip,
      supportedRaster,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      bytes: rawBytes,
      reusedInBody: reusedInPaths.length > 0,
      reusedInPaths,
    };
  };

  // 1. EPUB 3: manifest item with properties="cover-image"
  const epub3Items = book.manifest.filter((m) => m.properties.includes('cover-image'));
  for (const item of epub3Items) {
    candidates.push(
      buildCandidate({
        kind: 'epub3-cover-image',
        authoritative: true,
        label: `EPUB 3 cover-image (${item.zipPath})`,
        manifestItem: item,
        imageZipPath: item.zipPath,
        coverPageZipPath: landmarkCoverPagePath ?? guideCoverRef?.zipPath ?? null,
      })
    );
  }

  // 2. EPUB 2: <meta name="cover" content="ID"/>
  if (book.metaCoverId) {
    const metaItem = manifestById.get(book.metaCoverId) ?? null;
    if (metaItem) {
      candidates.push(
        buildCandidate({
          kind: 'epub2-meta-cover',
          authoritative: true,
          label: `EPUB 2 meta cover (${metaItem.zipPath})`,
          manifestItem: metaItem,
          imageZipPath: metaItem.zipPath,
          coverPageZipPath: guideCoverRef?.zipPath ?? landmarkCoverPagePath ?? null,
        })
      );
    } else {
      issues.push({
        id: 'det-missing-meta-cover-item',
        severity: 'warning',
        origin: 'original-book',
        code: 'MISSING_COVER_RESOURCE',
        message: `<meta name="cover" content="${book.metaCoverId}"> points to missing manifest item "${book.metaCoverId}".`,
      });
    }
  }

  // 3. Guide / Landmarks Cover XHTML page
  if (guideCoverRef) {
    const imgs = findImagesInsideXhtml(guideCoverRef.zipPath, book.entries);
    const firstImgPath = imgs[0] ?? null;
    const item = firstImgPath ? manifestByZip.get(firstImgPath) ?? null : null;
    candidates.push(
      buildCandidate({
        kind: 'guide-cover-page',
        authoritative: true,
        label: firstImgPath
          ? `Guide cover page (${guideCoverRef.zipPath} -> ${firstImgPath})`
          : `Guide cover page (${guideCoverRef.zipPath}, no image found)`,
        manifestItem: item,
        imageZipPath: firstImgPath,
        coverPageZipPath: guideCoverRef.zipPath,
      })
    );
  }

  if (landmarkCoverPagePath && landmarkCoverPagePath !== guideCoverRef?.zipPath) {
    const imgs = findImagesInsideXhtml(landmarkCoverPagePath, book.entries);
    const firstImgPath = imgs[0] ?? null;
    const item = firstImgPath ? manifestByZip.get(firstImgPath) ?? null : null;
    candidates.push(
      buildCandidate({
        kind: 'landmark-cover-page',
        authoritative: true,
        label: firstImgPath
          ? `Landmark cover page (${landmarkCoverPagePath} -> ${firstImgPath})`
          : `Landmark cover page (${landmarkCoverPagePath}, no image found)`,
        manifestItem: item,
        imageZipPath: firstImgPath,
        coverPageZipPath: landmarkCoverPagePath,
      })
    );
  }

  // 4. Deduplicate candidates pointing to the exact same imageZipPath + coverPageZipPath?
  // Keep distinct image targets to detect conflicts accurately!
  const distinctAuthoritativeImagePaths = new Set(
    candidates.filter((c) => c.authoritative && c.imageZipPath).map((c) => c.imageZipPath!)
  );

  // If zero authoritative declarations exist, inspect filename-only candidates (never silently trust cover.jpg)
  if (candidates.length === 0) {
    const filenameMatches = book.manifest.filter(
      (m) =>
        m.mediaType.toLowerCase().startsWith('image/') &&
        (/\bcover\b/i.test(m.id) || /\bcover\b/i.test(m.href))
    );
    for (const fm of filenameMatches) {
      candidates.push(
        buildCandidate({
          kind: 'filename-candidate',
          authoritative: false,
          label: `Filename match only (${fm.zipPath}) — unconfirmed`,
          manifestItem: fm,
          imageZipPath: fm.zipPath,
          coverPageZipPath: null,
        })
      );
    }
    if (filenameMatches.length > 0) {
      issues.push({
        id: 'det-candidate-only',
        severity: 'warning',
        origin: 'original-book',
        code: 'CANDIDATE_ONLY_DETECTION',
        message: `No formal EPUB cover declaration was found, only filename candidate(s) (${filenameMatches.map((m) => m.href).join(', ')}). Confirm below before replacing or add a formal cover.`,
      });
    } else {
      issues.push({
        id: 'det-no-cover',
        severity: 'info',
        origin: 'original-book',
        code: 'NO_COVER_DETECTED',
        message: 'No cover declaration or cover image was detected in this EPUB. Upload a JPEG or PNG image to add a cover.',
      });
    }
  }

  const hasConflictingDeclarations = distinctAuthoritativeImagePaths.size > 1 || epub3Items.length > 1;
  if (hasConflictingDeclarations) {
    issues.push({
      id: 'det-conflicting-covers',
      severity: 'warning',
      origin: 'original-book',
      code: 'CONFLICTING_COVER_DECLARATIONS',
      message: `Detected ${distinctAuthoritativeImagePaths.size} conflicting cover image declarations (${Array.from(distinctAuthoritativeImagePaths).join(' vs ')}). Select which cover candidate you want to replace or standardize.`,
    });
  } else if (candidates.filter((c) => c.imageZipPath).length > 1 && distinctAuthoritativeImagePaths.size <= 1 && candidates[0]?.kind === 'filename-candidate') {
    issues.push({
      id: 'det-multiple-filename-candidates',
      severity: 'warning',
      origin: 'original-book',
      code: 'MULTIPLE_COVER_CANDIDATES',
      message: `Found multiple unconfirmed cover filename candidates. Select the intended candidate or add a new formal cover.`,
    });
  }

  // Inspect primary selected candidate for missing ZIP file, SVG/unsupported format, or body image reuse
  // Prefer version-matching authoritative candidate
  const preferredKindOrder: CoverCandidateKind[] =
    book.majorVersion === 3
      ? ['epub3-cover-image', 'epub2-meta-cover', 'landmark-cover-page', 'guide-cover-page', 'filename-candidate']
      : ['epub2-meta-cover', 'guide-cover-page', 'epub3-cover-image', 'landmark-cover-page', 'filename-candidate'];

  let primaryCandidate: CoverCandidate | null = null;
  for (const kind of preferredKindOrder) {
    const match = candidates.find((c) => c.kind === kind);
    if (match) {
      primaryCandidate = match;
      break;
    }
  }

  if (primaryCandidate) {
    if (primaryCandidate.imageZipPath && !primaryCandidate.existsInZip) {
      issues.push({
        id: 'det-missing-cover-file',
        severity: 'warning',
        origin: 'original-book',
        code: 'MISSING_COVER_RESOURCE',
        message: `Declared cover image "${primaryCandidate.imageZipPath}" is missing from the EPUB ZIP archive. Adding a new cover will restore a valid image.`,
      });
    } else if (primaryCandidate.imageZipPath && primaryCandidate.existsInZip && !primaryCandidate.supportedRaster) {
      issues.push({
        id: 'det-unsupported-cover',
        severity: 'warning',
        origin: 'original-book',
        code: 'UNSUPPORTED_EXISTING_COVER',
        message: `Current cover "${primaryCandidate.imageZipPath}" (${primaryCandidate.mediaType || 'unknown'}) is not a standard JPEG/PNG raster image. You can replace it with a JPEG or PNG cover.`,
      });
    }

    if (primaryCandidate.reusedInBody) {
      issues.push({
        id: 'det-reused-in-body',
        severity: 'info',
        origin: 'original-book',
        code: 'COVER_REUSED_IN_BODY',
        message: `Original cover image "${primaryCandidate.imageZipPath}" is also referenced in ${primaryCandidate.reusedInPaths.length} content file(s) (${primaryCandidate.reusedInPaths.join(', ')}). It will be kept intact for chapter illustrations.`,
      });
    }
  }

  return {
    candidates,
    primaryCandidateId: primaryCandidate?.id ?? null,
    hasConflictingDeclarations,
    issues,
  };
}
