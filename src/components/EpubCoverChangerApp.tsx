import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  computeCoverDrawRect,
  COVER_IMAGE_LIMITS,
  DEFAULT_COVER_IMAGE_OPTIONS,
  evaluateCoverResolution,
  formatAspectRatio,
  imageToDataUri,
  renderProcessedCoverImage,
  validateCoverSourceBytes,
  type CoverFitMode,
  type CoverImageOptions,
  type CoverOutputFormat,
} from '@/lib/epub-engine';
import {
  applyEpubCoverUpdate,
  consumeCoverHandoffEpub,
  createSampleCoverArtworkPng,
  createSampleEpub2WithCover,
  createSampleEpub3NoCover,
  createSampleEpub3WithCover,
  EPUB_COVER_LIMITS,
  parseEpubArchive,
  type CoverIssue,
  type CoverUpdateResult,
  type ParsedEpubBook,
} from '@/lib/epub-cover';

interface SourceCoverImage {
  fileName: string;
  bytes: Uint8Array;
  mediaType: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  previewUri: string;
}

export type CoverSizePresetId = 'original' | 'kindle' | 'kobo';

export const COVER_SIZE_PRESETS: ReadonlyArray<{
  id: CoverSizePresetId;
  label: string;
  hint: string;
  width?: number;
  height?: number;
}> = [
  { id: 'original', label: 'Original Ratio', hint: 'Keeps your image’s own proportions (no crop).' },
  { id: 'kindle', label: 'Kindle KDP (1600×2560)', hint: '1 : 1.6 ratio — Amazon’s recommended ebook cover size.', width: 1600, height: 2560 },
  { id: 'kobo', label: 'Kobo / Standard Ebook (1400×2100)', hint: '2 : 3 ratio — fits Kobo, Apple Books and most EPUB readers.', width: 1400, height: 2100 },
];

/** Scale an image's own dimensions into the allowed output range while preserving its ratio. */
function originalRatioSize(width: number, height: number): { width: number; height: number } {
  const maxDim = COVER_IMAGE_LIMITS.maxDim;
  const minDim = COVER_IMAGE_LIMITS.minDim;
  let scale = Math.min(1, maxDim / Math.max(width, height));
  if (Math.min(width, height) * scale < minDim) {
    scale = minDim / Math.min(width, height);
  }
  return {
    width: Math.max(minDim, Math.min(maxDim, Math.round(width * scale))),
    height: Math.max(minDim, Math.min(maxDim, Math.round(height * scale))),
  };
}

function presetOptions(presetId: CoverSizePresetId): CoverImageOptions {
  const preset = COVER_SIZE_PRESETS.find((p) => p.id === presetId);
  if (preset?.width && preset.height) {
    return { ...DEFAULT_COVER_IMAGE_OPTIONS, targetWidth: preset.width, targetHeight: preset.height };
  }
  return DEFAULT_COVER_IMAGE_OPTIONS;
}

export interface EpubCoverChangerAppProps {
  /** Output-size preset selected when the tool loads (scenario landing pages pass this). */
  defaultPreset?: CoverSizePresetId;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function EpubCoverChangerApp({ defaultPreset = 'kindle' }: EpubCoverChangerAppProps = {}) {
  const [book, setBook] = useState<ParsedEpubBook | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [sourceImage, setSourceImage] = useState<SourceCoverImage | null>(null);
  const [options, setOptions] = useState<CoverImageOptions>(() => presetOptions(defaultPreset));
  const [sizePreset, setSizePreset] = useState<CoverSizePresetId | 'custom'>(defaultPreset);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isLoadingEpub, setIsLoadingEpub] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveProgress, setSaveProgress] = useState(0);
  const [saveStatus, setSaveStatus] = useState('');
  const [isDraggingEpub, setIsDraggingEpub] = useState(false);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);

  const [updateResult, setUpdateResult] = useState<CoverUpdateResult | null>(null);
  const [downloadEpubUrl, setDownloadEpubUrl] = useState<string | null>(null);
  const [announceText, setAnnounceText] = useState('');

  const sizePresetRef = useRef<CoverSizePresetId | 'custom'>(defaultPreset);
  sizePresetRef.current = sizePreset;
  const epubInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startCropX: number;
    startCropY: number;
  } | null>(null);
  const resultSectionRef = useRef<HTMLDivElement | null>(null);

  const widthInputId = useId();
  const heightInputId = useId();
  const cropXId = useId();
  const cropYId = useId();
  const zoomId = useId();
  const bgColorId = useId();

  // Revoke generated EPUB Blob URL on unmount/update
  useEffect(() => {
    return () => {
      if (downloadEpubUrl) {
        URL.revokeObjectURL(downloadEpubUrl);
      }
    };
  }, [downloadEpubUrl]);

  const clearOutput = useCallback(() => {
    setUpdateResult(null);
    setSaveError(null);
    setSaveProgress(0);
    setSaveStatus('');
    setDownloadEpubUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }, []);

  const loadEpubBytes = useCallback(
    (fileName: string, bytes: Uint8Array, sourceLabel?: string) => {
      setIsLoadingEpub(true);
      setLoadError(null);
      clearOutput();
      try {
        const parsed = parseEpubArchive(fileName, bytes);
        setBook(parsed);
        setSelectedCandidateId(parsed.selectedCandidateId);
        if (sourceLabel) {
          setHandoffNotice(sourceLabel);
        } else {
          setHandoffNotice(null);
        }
        setAnnounceText(`Loaded EPUB "${parsed.title}" (${parsed.epubVersion}).`);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Failed to parse EPUB file.');
      } finally {
        setIsLoadingEpub(false);
      }
    },
    [clearOutput]
  );

  // Check if navigated from HTML to EPUB Converter ("Change EPUB Cover →")
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('from') === 'converter') {
      void consumeCoverHandoffEpub().then((handoff) => {
        if (handoff) {
          loadEpubBytes(
            handoff.fileName,
            handoff.bytes,
            `Loaded "${handoff.fileName}" directly from the HTML to EPUB Converter.`
          );
        }
      });
    }
  }, [loadEpubBytes]);

  const handleEpubFileChange = async (files: FileList | File[] | null) => {
    const file = files?.[0];
    if (!file) return;
    if (file.size > EPUB_COVER_LIMITS.maxEpubBytes) {
      setLoadError(
        `EPUB "${file.name}" (${formatBytes(file.size)}) exceeds the 50 MB limit.`
      );
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    loadEpubBytes(file.name, bytes);
  };

  const handleLoadImageBytes = useCallback(
    (fileName: string, bytes: Uint8Array, mimeHint?: string) => {
      setImageError(null);
      clearOutput();
      const checked = validateCoverSourceBytes(fileName, bytes, mimeHint);
      if (!checked.ok || !checked.dimensions) {
        setImageError(
          checked.ok
            ? `Could not decode pixel dimensions of "${fileName}".`
            : checked.message
        );
        return;
      }
      const previewUri = imageToDataUri(bytes, checked.mediaType);
      setSourceImage({
        fileName,
        bytes,
        mediaType: checked.mediaType,
        width: checked.dimensions.width,
        height: checked.dimensions.height,
        previewUri,
      });
      setOptions((prev) => ({
        ...prev,
        ...(sizePresetRef.current === 'original'
          ? (({ width, height }) => ({ targetWidth: width, targetHeight: height }))(
              originalRatioSize(checked.dimensions!.width, checked.dimensions!.height)
            )
          : {}),
        cropX: 0.5,
        cropY: 0.5,
        zoom: 1,
      }));
      setAnnounceText(
        `Loaded new cover image "${fileName}" (${checked.dimensions.width}×${checked.dimensions.height} px).`
      );
    },
    [clearOutput]
  );

  const handleImageFileChange = async (files: FileList | File[] | null) => {
    const file = files?.[0];
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    handleLoadImageBytes(file.name, bytes, file.type);
  };

  const handleLoadSampleEpub = (kind: 'epub3' | 'epub2' | 'nocover') => {
    const sample =
      kind === 'epub3'
        ? createSampleEpub3WithCover()
        : kind === 'epub2'
          ? createSampleEpub2WithCover()
          : createSampleEpub3NoCover();
    loadEpubBytes(sample.fileName, sample.bytes);
  };

  const handleLoadSampleCoverArt = () => {
    const png = createSampleCoverArtworkPng(1200, 1920, 'emerald');
    handleLoadImageBytes('chapterbind-sample-cover-art.png', png, 'image/png');
  };

  const handleResetAll = () => {
    clearOutput();
    setBook(null);
    setSelectedCandidateId(null);
    setSourceImage(null);
    setOptions(presetOptions(defaultPreset));
    setSizePreset(defaultPreset);
    setLoadError(null);
    setImageError(null);
    setHandoffNotice(null);
    setAnnounceText('Cleared EPUB Cover Changer workspace.');
  };

  const activeCandidate = useMemo(() => {
    if (!book) return null;
    return (
      book.coverCandidates.find((c) => c.id === selectedCandidateId) ??
      book.coverCandidates[0] ??
      null
    );
  }, [book, selectedCandidateId]);

  const originalCoverPreviewUri = useMemo(() => {
    if (!activeCandidate?.bytes || !activeCandidate.supportedRaster) return null;
    const mt =
      activeCandidate.mediaType?.toLowerCase() === 'image/jpeg' ||
      activeCandidate.mediaType?.toLowerCase() === 'image/jpg'
        ? 'image/jpeg'
        : 'image/png';
    return imageToDataUri(activeCandidate.bytes, mt);
  }, [activeCandidate]);

  const originalCoverDownloadExt = useMemo(() => {
    const mt = activeCandidate?.mediaType?.toLowerCase() ?? '';
    return mt.includes('jpeg') || mt.includes('jpg') ? 'jpg' : 'png';
  }, [activeCandidate]);

  const resolutionAssessment = useMemo(() => {
    if (!sourceImage) return null;
    return evaluateCoverResolution(
      sourceImage.width,
      sourceImage.height,
      options.targetWidth,
      options.targetHeight,
      options.mode === 'cover' ? options.zoom : 1
    );
  }, [sourceImage, options]);

  // Render live scaled composition preview on <canvas> whenever sourceImage or options change
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !sourceImage) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const previewMaxW = 320;
    const previewMaxH = 440;
    const ratio = options.targetWidth / Math.max(1, options.targetHeight);
    let pw = previewMaxW;
    let ph = Math.round(pw / ratio);
    if (ph > previewMaxH) {
      ph = previewMaxH;
      pw = Math.round(ph * ratio);
    }
    canvas.width = Math.max(80, pw);
    canvas.height = Math.max(80, ph);

    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      if (options.mode === 'contain') {
        ctx.fillStyle = options.backgroundColor;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      } else {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      const rect = computeCoverDrawRect(
        sourceImage.width,
        sourceImage.height,
        canvas.width,
        canvas.height,
        options
      );
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        img,
        rect.sx,
        rect.sy,
        rect.sw,
        rect.sh,
        rect.dx,
        rect.dy,
        rect.dw,
        rect.dh
      );
    };
    img.src = sourceImage.previewUri;
    return () => {
      cancelled = true;
    };
  }, [sourceImage, options]);

  // Interactive pointer drag on Fill preview canvas to pan crop position
  const handlePreviewPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (options.mode !== 'cover' || !sourceImage) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if unsupported
    }
    previewDragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startCropX: options.cropX,
      startCropY: options.cropY,
    };
  };

  const handlePreviewPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = previewDragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = (e.clientX - drag.startX) / 180;
    const dy = (e.clientY - drag.startY) / 240;
    clearOutput();
    setOptions((prev) => ({
      ...prev,
      cropX: Math.max(0, Math.min(1, drag.startCropX - dx)),
      cropY: Math.max(0, Math.min(1, drag.startCropY - dy)),
    }));
  };

  const handlePreviewPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = previewDragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    previewDragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleSaveModifiedEpub = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!book) {
      setSaveError('Upload an EPUB file or load one of the sample EPUBs first.');
      return;
    }
    if (book.encryption.hasBlockingDrm) {
      setSaveError('This EPUB has encrypted non-font content (DRM) and cannot be modified.');
      return;
    }
    if (!sourceImage) {
      setSaveError('Upload a JPEG or PNG cover image (or click "Load Sample Cover Art") first.');
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    setSaveProgress(20);
    setSaveStatus('Rendering new cover image at target dimensions...');

    try {
      await new Promise((r) => setTimeout(r, 20));
      const processed = await renderProcessedCoverImage(
        sourceImage.fileName,
        sourceImage.bytes,
        sourceImage.mediaType,
        options
      );

      setSaveProgress(65);
      setSaveStatus('Updating OPF manifest, cover page, and ZIP archive...');
      await new Promise((r) => setTimeout(r, 20));

      const result = applyEpubCoverUpdate({
        book,
        newCoverBytes: processed.bytes,
        newCoverMediaType: processed.mediaType,
        newCoverWidth: processed.width,
        newCoverHeight: processed.height,
        selectedCandidateId,
      });

      if (!result.ok || !result.epubBytes) {
        setSaveError(
          result.issues.find((i) => i.severity === 'error')?.message ??
            'Cover update failed. Your loaded EPUB and cover settings are preserved.'
        );
        setSaveProgress(0);
        setSaveStatus('');
        return;
      }

      const copy = new Uint8Array(result.epubBytes.byteLength);
      copy.set(result.epubBytes);
      const blob = new Blob([copy], { type: 'application/epub+zip' });
      const url = URL.createObjectURL(blob);

      setDownloadEpubUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setUpdateResult(result);
      setSaveProgress(100);
      setSaveStatus(
        `Modified EPUB ready (${formatBytes(result.epubBytes.length)}, ${processed.width}×${processed.height} px).`
      );
      setAnnounceText(`Modified EPUB ready for download: ${result.downloadFileName}`);
      setTimeout(() => {
        resultSectionRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }, 60);
    } catch (err) {
      setSaveError(
        err instanceof Error
          ? `Could not save EPUB (your edits are preserved): ${err.message}`
          : 'Unexpected error while building modified EPUB.'
      );
      setSaveProgress(0);
      setSaveStatus('');
    } finally {
      setIsSaving(false);
    }
  };

  const originalBookIssues = useMemo(
    () => book?.issues.filter((i) => i.origin === 'original-book') ?? [],
    [book]
  );

  return (
    <section
      id="cover-changer-workspace"
      aria-label="EPUB Cover Changer Workspace"
      className="mx-auto max-w-7xl px-4 pb-10 sm:px-6"
    >
      {/* Hidden native file inputs (excluded from English accessibility tree) */}
      <input
        ref={epubInputRef}
        type="file"
        accept=".epub,application/epub+zip"
        hidden
        aria-hidden="true"
        tabIndex={-1}
        className="hidden"
        onChange={(e) => {
          void handleEpubFileChange(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,image/jpeg,image/png"
        hidden
        aria-hidden="true"
        tabIndex={-1}
        className="hidden"
        onChange={(e) => {
          void handleImageFileChange(e.target.files);
          e.target.value = '';
        }}
      />

      <div className="sr-only" aria-live="polite" role="status">
        {announceText}
      </div>

      {/* Top Action Bar & Upload / Sample Entry */}
      <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => epubInputRef.current?.click()}
              disabled={isLoadingEpub || isSaving}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl bg-[#0a84ff] px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-[#0070e0] disabled:opacity-60"
            >
              Choose EPUB
            </button>
            <button
              type="button"
              onClick={() => handleLoadSampleEpub('epub3')}
              disabled={isLoadingEpub || isSaving}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl border border-[#0a84ff]/30 bg-[#0a84ff]/[0.08] px-3.5 py-2 text-xs font-semibold text-[#005bb5] hover:bg-[#0a84ff]/15 sm:text-sm"
            >
              EPUB 3 Sample
            </button>
            <button
              type="button"
              onClick={() => handleLoadSampleEpub('epub2')}
              disabled={isLoadingEpub || isSaving}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl border border-black/15 bg-white px-3 py-2 text-xs font-semibold text-[#1d1d1f] hover:bg-black/[0.04]"
            >
              EPUB 2 Sample
            </button>
            <button
              type="button"
              onClick={() => handleLoadSampleEpub('nocover')}
              disabled={isLoadingEpub || isSaving}
              className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl border border-black/15 bg-white px-3 py-2 text-xs font-semibold text-[#1d1d1f] hover:bg-black/[0.04]"
            >
              No-Cover Sample
            </button>

            {(book || sourceImage) && (
              <button
                type="button"
                onClick={handleResetAll}
                className="btn-tactile inline-flex min-h-[42px] items-center rounded-xl px-3 py-2 text-xs font-semibold text-[#b91c1c] hover:bg-red-50"
              >
                Clear &amp; Start Over
              </button>
            )}
          </div>

          {book && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-lg bg-[#1d1d1f] px-2.5 py-1 font-bold text-white">
                EPUB {book.epubVersion}
              </span>
              <span className="rounded-lg bg-[#f5f5f7] px-2.5 py-1 font-medium text-[#1d1d1f]">
                {formatBytes(book.epubSize)}
              </span>
            </div>
          )}
        </div>

        {handoffNotice && (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-950">
            {handoffNotice}
          </div>
        )}

        {loadError && (
          <div role="alert" className="mt-3 rounded-xl border border-red-300 bg-red-50 p-3.5 text-xs text-red-900">
            <strong>Could not open EPUB:</strong> {loadError}
          </div>
        )}

        {/* Empty State Dropzone */}
        {!book && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingEpub(true);
            }}
            onDragLeave={() => setIsDraggingEpub(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDraggingEpub(false);
              void handleEpubFileChange(e.dataTransfer.files);
            }}
            className={`mt-4 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
              isDraggingEpub
                ? 'border-[#0a84ff] bg-[#0a84ff]/[0.06]'
                : 'border-black/15 bg-[#f5f5f7]/60'
            }`}
          >
            <div className="mx-auto max-w-xl space-y-2.5">
              <div className="text-base font-bold text-[#1d1d1f] sm:text-lg">
                Drop an EPUB 2 or EPUB 3 file here to inspect or replace its cover
              </div>
              <p className="text-sm leading-relaxed text-[#515154]">
                Inspect existing cover declarations, extract the original artwork without recompression, or upload a JPEG/PNG image to replace or add a cover directly in your browser.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-1 text-xs text-[#6e6e73]">
                <span>Max 50 MB EPUB</span>
                <span>·</span>
                <span>Max 150 MB unzipped</span>
                <span>·</span>
                <span>Max 2,000 entries</span>
                <span>·</span>
                <span>JPEG/PNG cover up to 15 MB / 25 MP</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Loaded Workspace */}
      {book && (
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[360px_minmax(0,1fr)] lg:items-start">
          {/* LEFT COLUMN: Book Info, Original Cover & Original Diagnostics */}
          <section
            aria-label="Current EPUB Metadata and Original Cover"
            className="space-y-4"
          >
            <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs sm:p-5">
              <div className="flex items-start justify-between gap-2 border-b border-black/8 pb-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold tracking-wide text-[#0a84ff] uppercase">
                    Loaded Book · EPUB {book.epubVersion}
                  </div>
                  <h2 className="mt-1 truncate text-base font-bold text-[#1d1d1f]" title={book.title}>
                    {book.title}
                  </h2>
                  <p className="truncate text-xs text-[#515154]">{book.author}</p>
                </div>
              </div>

              <details className="mt-3 rounded-xl border border-black/8 bg-[#f5f5f7]/60 px-3 py-2 text-xs text-[#515154]">
                <summary className="cursor-pointer font-semibold text-[#515154] select-none hover:text-[#1d1d1f]">
                  Technical package details (OPF, ID, {book.entries.size} entries)
                </summary>
                <dl className="mt-2 space-y-1.5 border-t border-black/8 pt-2">
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#6e6e73]">Archive Entries</dt>
                    <dd className="font-mono text-[11px] text-[#1d1d1f]">{book.entries.size}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-[#6e6e73]">OPF Path</dt>
                    <dd className="truncate font-mono text-[11px] text-[#1d1d1f]" title={book.opfZipPath}>
                      {book.opfZipPath}
                    </dd>
                  </div>
                  {book.identifier && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-[#6e6e73]">Identifier</dt>
                      <dd className="truncate font-mono text-[11px] text-[#1d1d1f]" title={book.identifier}>
                        {book.identifier}
                      </dd>
                    </div>
                  )}
                </dl>
              </details>

              {/* Multiple / Conflicting Cover Candidate Picker */}
              {book.coverCandidates.length > 1 && (
                <fieldset className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3">
                  <legend className="px-1 text-xs font-bold text-amber-950">
                    Multiple Cover Candidates ({book.coverCandidates.length})
                  </legend>
                  <div className="mt-1.5 space-y-1.5">
                    {book.coverCandidates.map((cand) => (
                      <label
                        key={cand.id}
                        className="flex cursor-pointer items-start gap-2 text-xs text-amber-950"
                      >
                        <input
                          type="radio"
                          name="coverCandidate"
                          value={cand.id}
                          checked={activeCandidate?.id === cand.id}
                          onChange={() => {
                            clearOutput();
                            setSelectedCandidateId(cand.id);
                          }}
                          className="mt-0.5 accent-[#0a84ff]"
                        />
                        <span className="min-w-0 break-all">{cand.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}

              {/* Current Cover Preview & Extract Button */}
              <div className="mt-4 border-t border-black/8 pt-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold tracking-wide text-[#515154] uppercase">
                    Current Cover (Original)
                  </h3>
                  {activeCandidate?.width && activeCandidate?.height && (
                    <span className="text-[11px] font-medium text-[#6e6e73]">
                      {activeCandidate.width}×{activeCandidate.height} px
                    </span>
                  )}
                </div>

                {originalCoverPreviewUri && activeCandidate?.bytes ? (
                  <div className="mt-3 space-y-3">
                    <div className="flex justify-center rounded-xl border border-black/10 bg-[#f5f5f7] p-3">
                      <img
                        src={originalCoverPreviewUri}
                        alt={`Current cover of ${book.title}`}
                        className="max-h-64 w-auto rounded-md object-contain shadow-sm"
                      />
                    </div>
                    <a
                      href={originalCoverPreviewUri}
                      download={`${book.fileName.replace(/\.epub$/i, '')}-original-cover.${originalCoverDownloadExt}`}
                      className="btn-tactile flex min-h-[40px] w-full items-center justify-center rounded-xl border border-black/15 bg-white px-3 py-2 text-xs font-semibold text-[#1d1d1f] hover:bg-[#f5f5f7]"
                    >
                      Extract Original Cover (Uncompressed / Lossless)
                    </a>
                    <p className="text-[11px] text-[#6e6e73]">
                      Path: <code>{activeCandidate.imageZipPath}</code> ·{' '}
                      {formatBytes(activeCandidate.bytes.length)}
                    </p>
                  </div>
                ) : activeCandidate?.imageZipPath && !activeCandidate.existsInZip ? (
                  <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                    Declared cover file <code>{activeCandidate.imageZipPath}</code> is missing from this EPUB. Upload a new JPEG or PNG cover to restore it.
                  </div>
                ) : activeCandidate && !activeCandidate.supportedRaster ? (
                  <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                    Existing cover uses <code>{activeCandidate.mediaType || 'unsupported format'}</code>. Preview and direct extraction are limited to JPEG/PNG, and you can replace it with a JPEG or PNG cover.
                  </div>
                ) : (
                  <div className="mt-3 rounded-xl border border-dashed border-black/15 bg-[#f5f5f7] p-4 text-center text-xs text-[#515154]">
                    <strong>No cover detected in this book.</strong>
                    <p className="mt-1 text-[#6e6e73]">
                      Upload a JPEG or PNG image on the right to create a cover image, wrapper page, and OPF declaration.
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Original Book Diagnostics */}
            <div className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs">
              <h3 className="text-xs font-bold tracking-wide text-[#515154] uppercase">
                Original EPUB Inspection ({originalBookIssues.length})
              </h3>
              {originalBookIssues.length === 0 ? (
                <p className="mt-2 text-xs text-emerald-800">
                  No structural warnings or DRM blocks detected in the uploaded EPUB.
                </p>
              ) : (
                <ul className="mt-2.5 space-y-2 text-xs">
                  {originalBookIssues.map((issue: CoverIssue) => (
                    <li
                      key={issue.id}
                      className={`rounded-xl border px-3 py-2 ${
                        issue.severity === 'error'
                          ? 'border-red-200 bg-red-50 text-red-900'
                          : issue.severity === 'warning'
                            ? 'border-amber-200 bg-amber-50 text-amber-950'
                            : 'border-sky-200 bg-sky-50 text-sky-950'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-semibold">
                        <span className="rounded bg-black/10 px-1.5 py-0.5 text-[10px] uppercase">
                          {issue.severity}
                        </span>
                        <span className="font-mono text-[10px]">{issue.code}</span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed">{issue.message}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {/* RIGHT COLUMN: New Cover Composition, Comparison, Output Settings & Export */}
          <section
            aria-label="New Cover Editor and Export"
            className="space-y-4"
          >
            <form
              noValidate
              onSubmit={(e) => void handleSaveModifiedEpub(e)}
              className="rounded-2xl border border-black/10 bg-white p-4 shadow-xs sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-black/8 pb-3">
                <div>
                  <h2 className="text-base font-bold text-[#1d1d1f]">
                    New Cover Image &amp; Composition
                  </h2>
                  <p className="text-xs text-[#515154]">
                    Upload JPEG or PNG artwork, choose Fit or Fill framing, and check output dimensions.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    disabled={book.encryption.hasBlockingDrm || isSaving}
                    className="btn-tactile rounded-xl bg-[#1d1d1f] px-3.5 py-2 text-xs font-semibold text-white hover:bg-black disabled:opacity-50"
                  >
                    {sourceImage ? 'Change Image' : 'Choose JPEG / PNG'}
                  </button>
                  <button
                    type="button"
                    onClick={handleLoadSampleCoverArt}
                    disabled={book.encryption.hasBlockingDrm || isSaving}
                    className="btn-tactile rounded-xl border border-black/15 bg-white px-3 py-2 text-xs font-semibold text-[#1d1d1f] hover:bg-[#f5f5f7] disabled:opacity-50"
                  >
                    Sample Cover Art
                  </button>
                </div>
              </div>

              {imageError && (
                <div role="alert" className="mt-3 rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-900">
                  {imageError}
                </div>
              )}

              {/* Side-by-side Before / After Comparison */}
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                {/* Original Thumbnail */}
                <div className="rounded-xl border border-black/10 bg-[#f5f5f7]/70 p-3 text-center">
                  <div className="mb-2 text-xs font-bold text-[#515154]">Before (Current Cover)</div>
                  <div className="flex min-h-[260px] items-center justify-center rounded-lg bg-white/80 p-2">
                    {originalCoverPreviewUri ? (
                      <img
                        src={originalCoverPreviewUri}
                        alt="Original cover comparison"
                        className="max-h-60 w-auto rounded object-contain shadow-xs"
                      />
                    ) : (
                      <span className="text-xs text-[#6e6e73]">No existing raster cover</span>
                    )}
                  </div>
                </div>

                {/* New Cover Live Canvas Preview */}
                <div className="rounded-xl border border-black/10 bg-[#f5f5f7]/70 p-3 text-center">
                  <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-[#1d1d1f]">After (New Cover Preview)</span>
                    <span className="font-mono text-[11px] text-[#515154]">
                      {formatAspectRatio(options.targetWidth, options.targetHeight)}
                    </span>
                  </div>
                  <div className="flex min-h-[260px] flex-col items-center justify-center rounded-lg bg-white/80 p-2">
                    {sourceImage ? (
                      <>
                        <canvas
                          ref={previewCanvasRef}
                          onPointerDown={handlePreviewPointerDown}
                          onPointerMove={handlePreviewPointerMove}
                          onPointerUp={handlePreviewPointerUp}
                          onPointerCancel={handlePreviewPointerUp}
                          aria-label="Live preview of new EPUB cover"
                          className={`max-h-64 max-w-full rounded border border-black/15 shadow-sm ${
                            options.mode === 'cover' ? 'cursor-move touch-none' : ''
                          }`}
                        />
                        {options.mode === 'cover' && (
                          <span className="mt-1.5 text-[11px] text-[#6e6e73]">
                            Drag preview or use sliders below to adjust crop
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="px-4 text-xs text-[#6e6e73]">
                        Upload a JPEG/PNG image or click <strong>Sample Cover Art</strong> to preview
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Composition, Crop & Dimension Controls */}
              <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
                {/* Framing Mode & Crop/Bg Controls */}
                <fieldset className="space-y-3 rounded-xl border border-black/10 p-3.5">
                  <legend className="px-1 text-xs font-bold text-[#1d1d1f]">
                    Framing Mode
                  </legend>

                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'cover', label: 'Fill (Crop to Fit)' },
                        { id: 'contain', label: 'Fit (Full Image)' },
                      ] as const
                    ).map((m) => (
                      <label
                        key={m.id}
                        className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-semibold ${
                          options.mode === m.id
                            ? 'border-[#0a84ff] bg-[#0a84ff]/[0.08] text-[#005bb5]'
                            : 'border-black/10 bg-[#f5f5f7]/60 text-[#515154]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="coverFitMode"
                          value={m.id}
                          checked={options.mode === m.id}
                          onChange={() => {
                            clearOutput();
                            setOptions((prev) => ({ ...prev, mode: m.id as CoverFitMode }));
                          }}
                          className="accent-[#0a84ff]"
                        />
                        <span>{m.label}</span>
                      </label>
                    ))}
                  </div>

                  {options.mode === 'contain' ? (
                    <div className="space-y-2 pt-1">
                      <label htmlFor={bgColorId} className="block text-xs font-semibold text-[#1d1d1f]">
                        Padding Background Color
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        {[
                          { label: 'White', hex: '#ffffff' },
                          { label: 'Warm Paper', hex: '#f5f5f7' },
                          { label: 'Dark Slate', hex: '#14171f' },
                        ].map((preset) => (
                          <button
                            key={preset.hex}
                            type="button"
                            onClick={() => {
                              clearOutput();
                              setOptions((prev) => ({ ...prev, backgroundColor: preset.hex }));
                            }}
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                              options.backgroundColor.toLowerCase() === preset.hex
                                ? 'border-[#0a84ff] bg-[#0a84ff]/10 text-[#005bb5]'
                                : 'border-black/15 bg-white text-[#515154]'
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                        <input
                          id={bgColorId}
                          type="color"
                          value={options.backgroundColor}
                          onChange={(e) => {
                            clearOutput();
                            setOptions((prev) => ({ ...prev, backgroundColor: e.target.value }));
                          }}
                          aria-label="Custom background color"
                          className="h-8 w-10 cursor-pointer rounded border border-black/15 bg-white p-0.5"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5 pt-1">
                      <div>
                        <div className="flex justify-between text-[11px] font-medium text-[#515154]">
                          <label htmlFor={cropXId}>Horizontal Position</label>
                          <span>{Math.round(options.cropX * 100)}%</span>
                        </div>
                        <input
                          id={cropXId}
                          type="range"
                          min={0}
                          max={1}
                          step={0.02}
                          value={options.cropX}
                          onChange={(e) => {
                            clearOutput();
                            setOptions((prev) => ({ ...prev, cropX: Number(e.target.value) }));
                          }}
                          className="mt-1 w-full accent-[#0a84ff]"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[11px] font-medium text-[#515154]">
                          <label htmlFor={cropYId}>Vertical Position</label>
                          <span>{Math.round(options.cropY * 100)}%</span>
                        </div>
                        <input
                          id={cropYId}
                          type="range"
                          min={0}
                          max={1}
                          step={0.02}
                          value={options.cropY}
                          onChange={(e) => {
                            clearOutput();
                            setOptions((prev) => ({ ...prev, cropY: Number(e.target.value) }));
                          }}
                          className="mt-1 w-full accent-[#0a84ff]"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[11px] font-medium text-[#515154]">
                          <label htmlFor={zoomId}>Crop Zoom</label>
                          <span>{options.zoom.toFixed(2)}×</span>
                        </div>
                        <input
                          id={zoomId}
                          type="range"
                          min={1}
                          max={2.5}
                          step={0.05}
                          value={options.zoom}
                          onChange={(e) => {
                            clearOutput();
                            setOptions((prev) => ({ ...prev, zoom: Number(e.target.value) }));
                          }}
                          className="mt-1 w-full accent-[#0a84ff]"
                        />
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            clearOutput();
                            setOptions((prev) => ({ ...prev, cropX: 0.5, cropY: 0.5 }));
                          }}
                          className="rounded-lg border border-black/15 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1d1d1f] hover:bg-[#f5f5f7]"
                        >
                          Center Crop
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            clearOutput();
                            setOptions((prev) => ({
                              ...prev,
                              cropX: 0.5,
                              cropY: 0.5,
                              zoom: 1,
                            }));
                          }}
                          className="rounded-lg border border-black/15 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#515154] hover:bg-[#f5f5f7]"
                        >
                          Reset Crop
                        </button>
                      </div>
                    </div>
                  )}
                </fieldset>

                {/* Dimensions & Output Format */}
                <fieldset className="space-y-3 rounded-xl border border-black/10 p-3.5">
                  <legend className="px-1 text-xs font-bold text-[#1d1d1f]">
                    Output Size &amp; Format
                  </legend>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label htmlFor={widthInputId} className="block text-[11px] font-semibold text-[#1d1d1f]">
                        Width (px)
                      </label>
                      <input
                        id={widthInputId}
                        type="number"
                        min={COVER_IMAGE_LIMITS.minDim}
                        max={COVER_IMAGE_LIMITS.maxDim}
                        value={options.targetWidth}
                        onChange={(e) => {
                          clearOutput();
                          const val = Number(e.target.value);
                          if (!Number.isNaN(val)) {
                            setSizePreset('custom');
                            setOptions((prev) => ({ ...prev, targetWidth: val }));
                          }
                        }}
                        className="mt-1 w-full rounded-lg border border-black/15 px-2.5 py-1.5 text-sm text-[#1d1d1f]"
                      />
                    </div>
                    <div>
                      <label htmlFor={heightInputId} className="block text-[11px] font-semibold text-[#1d1d1f]">
                        Height (px)
                      </label>
                      <input
                        id={heightInputId}
                        type="number"
                        min={COVER_IMAGE_LIMITS.minDim}
                        max={COVER_IMAGE_LIMITS.maxDim}
                        value={options.targetHeight}
                        onChange={(e) => {
                          clearOutput();
                          const val = Number(e.target.value);
                          if (!Number.isNaN(val)) {
                            setSizePreset('custom');
                            setOptions((prev) => ({ ...prev, targetHeight: val }));
                          }
                        }}
                        className="mt-1 w-full rounded-lg border border-black/15 px-2.5 py-1.5 text-sm text-[#1d1d1f]"
                      />
                    </div>
                  </div>

                  <div role="group" aria-label="Reader size presets" className="flex flex-wrap gap-1.5">
                    {COVER_SIZE_PRESETS.map((preset) => {
                      const active = sizePreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={active}
                          title={preset.hint}
                          onClick={() => {
                            clearOutput();
                            setSizePreset(preset.id);
                            if (preset.width && preset.height) {
                              setOptions((prev) => ({ ...prev, targetWidth: preset.width!, targetHeight: preset.height! }));
                            } else if (sourceImage) {
                              const size = originalRatioSize(sourceImage.width, sourceImage.height);
                              setOptions((prev) => ({ ...prev, targetWidth: size.width, targetHeight: size.height }));
                            }
                          }}
                          className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${
                            active
                              ? 'border-[#0a84ff] bg-[#0a84ff] text-white'
                              : 'border-black/15 bg-[#f5f5f7] text-[#1d1d1f] hover:bg-black/[0.06]'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] leading-snug text-[#6e6e73]">
                    {sizePreset === 'custom'
                      ? 'Custom size. Pick a preset above to snap back to a reader-friendly ratio.'
                      : sizePreset === 'original' && !sourceImage
                        ? 'Original Ratio applies once you choose a cover image.'
                        : COVER_SIZE_PRESETS.find((p) => p.id === sizePreset)?.hint}
                  </p>

                  <div className="flex items-center gap-3 pt-1">
                    <span className="text-xs font-semibold text-[#1d1d1f]">Format:</span>
                    {(
                      [
                        { id: 'image/jpeg', label: 'JPEG (.jpg)' },
                        { id: 'image/png', label: 'PNG (.png)' },
                      ] as const
                    ).map((fmt) => (
                      <label key={fmt.id} className="flex cursor-pointer items-center gap-1.5 text-xs text-[#1d1d1f]">
                        <input
                          type="radio"
                          name="coverOutputFormat"
                          value={fmt.id}
                          checked={options.outputFormat === fmt.id}
                          onChange={() => {
                            clearOutput();
                            setOptions((prev) => ({
                              ...prev,
                              outputFormat: fmt.id as CoverOutputFormat,
                            }));
                          }}
                          className="accent-[#0a84ff]"
                        />
                        <span>{fmt.label}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>

              {/* Source Image Resolution & Clarity Warning */}
              {sourceImage && resolutionAssessment?.warning && (
                <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                  <strong>Clarity Notice:</strong> {resolutionAssessment.warning}
                </div>
              )}

              {/* Primary Save Action */}
              <div className="mt-5 flex flex-col gap-2.5">
                <button
                  type="submit"
                  disabled={isSaving || !sourceImage || book.encryption.hasBlockingDrm}
                  className="btn-tactile flex min-h-[46px] w-full items-center justify-center rounded-xl bg-[#0a84ff] px-5 py-2.5 text-sm font-bold text-white shadow-sm hover:bg-[#0070e0] disabled:opacity-50"
                >
                  {isSaving ? 'Updating EPUB Cover...' : 'Save Modified EPUB'}
                </button>

                {(isSaving || saveProgress > 0) && (
                  <div className="space-y-1">
                    <progress
                      className="epub-progress"
                      max={100}
                      value={saveProgress}
                      aria-label="EPUB cover update progress"
                    />
                    <p role="status" className="text-[11px] font-medium text-[#515154]">
                      {saveStatus}
                    </p>
                  </div>
                )}
              </div>
            </form>

            {/* Recoverable Save Error */}
            {saveError && (
              <div role="alert" className="rounded-2xl border border-red-300 bg-red-50 p-4 text-xs text-red-900 shadow-xs">
                <div className="font-bold">Could not export modified EPUB — your state is preserved</div>
                <p className="mt-1">{saveError}</p>
                <button
                  type="button"
                  onClick={() => void handleSaveModifiedEpub()}
                  className="mt-2.5 rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
                >
                  Retry Save
                </button>
              </div>
            )}

            {/* Success Report, Download, Structural Checks & Reader Cache Guidance */}
            {updateResult?.ok && downloadEpubUrl && (
              <div
                ref={resultSectionRef}
                className="scroll-mt-24 rounded-2xl border border-emerald-300 bg-emerald-50/90 p-5 shadow-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-base font-bold text-emerald-950">Modified EPUB Ready</div>
                    <p className="mt-0.5 text-xs text-emerald-900">
                      {updateResult.downloadFileName} · {formatBytes(updateResult.epubBytes?.length ?? 0)} ·{' '}
                      {updateResult.newCoverWidth}×{updateResult.newCoverHeight} px ({updateResult.newCoverMediaType})
                    </p>
                  </div>
                  <span className="rounded-full bg-emerald-200/80 px-2.5 py-0.5 text-[11px] font-bold text-emerald-950">
                    EPUB {book.epubVersion}
                  </span>
                </div>

                <a
                  href={downloadEpubUrl}
                  download={updateResult.downloadFileName}
                  className="btn-tactile mt-3.5 flex min-h-[46px] w-full items-center justify-center rounded-xl bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white shadow-xs hover:bg-emerald-800"
                >
                  Download Modified EPUB
                </a>

                {/* Changes Performed */}
                <div className="mt-4 border-t border-emerald-200 pt-3">
                  <h3 className="text-xs font-bold text-emerald-950 uppercase">
                    Modifications Applied
                  </h3>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-emerald-950">
                    {updateResult.modifications.map((m, idx) => (
                      <li key={idx}>{m}</li>
                    ))}
                  </ul>
                </div>

                {/* Lightweight In-Browser Structural Check */}
                <div className="mt-4 border-t border-emerald-200 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <h3 className="text-xs font-bold text-emerald-950 uppercase">
                      In-Browser Structural Check
                    </h3>
                    <span className="text-[11px] text-emerald-900">
                      Lightweight structural check (not full W3C EPUBCheck or store certification)
                    </span>
                  </div>
                  <ul className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {updateResult.structuralChecks.map((chk) => (
                      <li
                        key={chk.id}
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                          chk.passed
                            ? 'border-emerald-200 bg-white/80 text-emerald-950'
                            : 'border-red-300 bg-red-50 text-red-900'
                        }`}
                      >
                        <div className="font-bold">
                          {chk.passed ? 'PASS' : 'FAIL'} · {chk.label}
                        </div>
                        <div className="mt-0.5 text-[10px] opacity-90">{chk.detail}</div>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Unresolved Original Warnings */}
                {updateResult.issues.some((i) => i.severity === 'warning') && (
                  <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                    <strong>Pre-existing Warnings Retained:</strong> The original EPUB had unresolved structural warnings listed in the inspection panel; cover editing did not hide or falsely claim to fix them.
                  </div>
                )}

                {/* Reader Cache & Backup Notice */}
                <div className="mt-4 rounded-xl border border-emerald-200 bg-white/80 p-3 text-xs leading-relaxed text-emerald-950">
                  <strong>Reader Tips:</strong>
                  <ul className="mt-1 list-disc space-y-1 pl-4 text-[11px]">
                    <li>
                      Many reading apps (Apple Books, Kindle, Kobo, Calibre) cache cover thumbnails by book identifier. If your reader still shows the old cover, delete the previous copy from the app and re-import this new file.
                    </li>
                    <li>
                      The downloaded file uses a new filename (<code>{updateResult.downloadFileName}</code>); keep your original EPUB as a backup.
                    </li>
                  </ul>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Mobile Opaque Solid-White Sticky Action Bar (< lg) */}
      {book && (
        <div className="sticky bottom-0 z-30 -mx-4 mt-4 border-t border-black/15 bg-white px-4 pt-2.5 pb-[calc(0.65rem+env(safe-area-inset-bottom,0px))] shadow-[0_-4px_14px_rgba(0,0,0,0.08)] lg:hidden">
          <div className="mx-auto flex max-w-xl items-center justify-between gap-3">
            <div className="min-w-0 text-xs">
              <div className="truncate font-bold text-[#1d1d1f]">{book.title}</div>
              <div className="text-[11px] text-[#515154]">
                EPUB {book.epubVersion} · {sourceImage ? `${options.targetWidth}×${options.targetHeight}` : 'Select cover image'}
              </div>
            </div>
            <button
              type="button"
              disabled={isSaving || !sourceImage || book.encryption.hasBlockingDrm}
              onClick={() => void handleSaveModifiedEpub()}
              className="btn-tactile shrink-0 rounded-xl bg-[#0a84ff] px-4 py-2 text-xs font-bold text-white shadow-xs hover:bg-[#0070e0] disabled:opacity-50"
            >
              {isSaving ? 'Saving...' : 'Save EPUB'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
