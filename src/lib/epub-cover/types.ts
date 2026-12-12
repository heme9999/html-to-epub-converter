export const EPUB_COVER_LIMITS = {
  maxEpubBytes: 50 * 1024 * 1024, // 50 MB
  maxUncompressedBytes: 150 * 1024 * 1024, // 150 MB
  maxEntryCount: 2000,
  maxCoverImageBytes: 15 * 1024 * 1024, // 15 MB
  maxCoverImagePixels: 25_000_000, // 25 MP
} as const;

export type CoverIssueSeverity = 'error' | 'warning' | 'info';
export type CoverIssueOrigin = 'original-book' | 'cover-edit';

export type CoverIssueCode =
  | 'EPUB_LIMIT_SIZE'
  | 'EPUB_LIMIT_ENTRIES'
  | 'EPUB_LIMIT_UNCOMPRESSED'
  | 'CORRUPT_ZIP'
  | 'INVALID_MIMETYPE'
  | 'MISSING_CONTAINER_XML'
  | 'MALFORMED_XML'
  | 'MISSING_OPF'
  | 'DRM_PROTECTED'
  | 'FONT_OBFUSCATION_PRESENT'
  | 'NO_COVER_DETECTED'
  | 'MULTIPLE_COVER_CANDIDATES'
  | 'CONFLICTING_COVER_DECLARATIONS'
  | 'MISSING_COVER_RESOURCE'
  | 'UNSUPPORTED_EXISTING_COVER'
  | 'COVER_REUSED_IN_BODY'
  | 'CANDIDATE_ONLY_DETECTION'
  | 'PREEXISTING_MISSING_RESOURCE'
  | 'PREEXISTING_DANGLING_SPINE'
  | 'COVER_FORMAT_MISMATCH';

export interface CoverIssue {
  id: string;
  severity: CoverIssueSeverity;
  origin: CoverIssueOrigin;
  code: CoverIssueCode;
  message: string;
}

export interface EpubManifestItem {
  id: string;
  href: string;
  zipPath: string;
  mediaType: string;
  properties: string[];
  existsInZip: boolean;
}

export interface EpubSpineItem {
  idref: string;
  linear: string | null;
}

export interface EpubGuideRef {
  type: string;
  title: string;
  href: string;
  zipPath: string;
}

export type CoverCandidateKind =
  | 'epub3-cover-image'
  | 'epub2-meta-cover'
  | 'guide-cover-page'
  | 'landmark-cover-page'
  | 'filename-candidate';

export interface CoverCandidate {
  id: string;
  kind: CoverCandidateKind;
  authoritative: boolean;
  label: string;
  manifestId: string | null;
  imageZipPath: string | null;
  coverPageZipPath: string | null;
  mediaType: string | null;
  existsInZip: boolean;
  supportedRaster: boolean;
  width: number | null;
  height: number | null;
  bytes: Uint8Array | null;
  reusedInBody: boolean;
  reusedInPaths: string[];
}

export interface EncryptionAnalysis {
  hasEncryptionXml: boolean;
  hasFontObfuscation: boolean;
  hasBlockingDrm: boolean;
  encryptedNonFontUris: string[];
  obfuscatedFontUris: string[];
}

export interface ParsedEpubBook {
  fileName: string;
  epubSize: number;
  epubVersion: '2.0' | '3.0' | string;
  majorVersion: 2 | 3;
  title: string;
  author: string;
  identifier: string;
  language: string;
  containerXmlPath: string;
  opfZipPath: string;
  opfDir: string;
  navZipPath: string | null;
  entries: Map<string, Uint8Array>;
  manifest: EpubManifestItem[];
  spine: EpubSpineItem[];
  guide: EpubGuideRef[];
  metaCoverId: string | null;
  encryption: EncryptionAnalysis;
  coverCandidates: CoverCandidate[];
  selectedCandidateId: string | null;
  hasConflictingDeclarations: boolean;
  issues: CoverIssue[];
}

export interface StructuralCheckItem {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface CoverUpdateResult {
  ok: boolean;
  epubBytes?: Uint8Array;
  downloadFileName?: string;
  modifications: string[];
  structuralChecks: StructuralCheckItem[];
  issues: CoverIssue[];
  newCoverZipPath?: string;
  newCoverMediaType?: 'image/jpeg' | 'image/png';
  newCoverWidth?: number;
  newCoverHeight?: number;
}
