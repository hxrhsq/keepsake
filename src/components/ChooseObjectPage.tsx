import { useRef, useState } from 'react';
import { ArrowRight, Camera, Upload, X } from 'lucide-react';
import {
  CUSTOM_OBJECT_FALLBACK_IMAGE,
  inferArchetypeFromName,
  SAMPLE_OBJECTS,
  WESTERN_OBJECT_SUGGESTIONS,
} from '../data/sampleObjects';
import {
  canSeePhotos,
  describeAiService,
  isNamedService,
  type AiServiceStatus,
} from '../services/aiService';
import type { KeepsakeObject } from '../types/keepsake';
import { processUploadedObjectImage } from '../utils/imageUpload';

interface ChooseObjectPageProps {
  /** Who would receive what the user types here. Undefined while asking the backend. */
  aiService: AiServiceStatus | undefined;
  /** Whether the object may look at its photo. Kept for the whole visit. */
  analyzePhoto: boolean;
  onChangeAnalyzePhoto: (analyze: boolean) => void;
  /** `usePhoto` stays undefined when this page could not show the photo notice. */
  onSelectObject: (object: KeepsakeObject, usePhoto?: boolean) => void;
}

export function ChooseObjectPage({
  aiService,
  analyzePhoto,
  onChangeAnalyzePhoto,
  onSelectObject,
}: ChooseObjectPageProps) {
  const usePhoto = canSeePhotos(aiService) ? analyzePhoto : undefined;
  const [customName, setCustomName] = useState('');
  const [customDescription, setCustomDescription] = useState('');
  const [uploadedPhoto, setUploadedPhoto] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    setIsUploading(true);
    try {
      const processedDataUrl = await processUploadedObjectImage(file);
      setUploadedPhoto(processedDataUrl);
      if (!customName.trim()) {
        nameInputRef.current?.focus();
      }
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Unable to preview that photograph.'
      );
    } finally {
      setIsUploading(false);
    }
  };

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customName.trim();
    if (!trimmed) {
      nameInputRef.current?.focus();
      return;
    }

    const cleanedNote = customDescription.trim();
    const archetype = inferArchetypeFromName(trimmed);
    const customObject: KeepsakeObject = {
      id: `custom-${Date.now()}`,
      name: trimmed,
      subtitle:
        cleanedNote ||
        (uploadedPhoto
          ? 'Personal photograph from your shelf'
          : 'From your personal memory'),
      archetype,
      imageUrl: uploadedPhoto || CUSTOM_OBJECT_FALLBACK_IMAGE,
      editorialCaption: 'A personal object with a history of its own.',
      userDescription: cleanedNote || undefined,
      isUploadedImage: Boolean(uploadedPhoto),
      isCustom: true,
    };

    onSelectObject(customObject, usePhoto);
  };

  return (
    <main className="choose-container page-transition">
      <div className="page-intro">
        <p className="eyebrow">Step 1 · Choose an Object</p>
        <h1 className="page-title">What object holds a piece of your story?</h1>
        <p className="page-subtitle">
          Upload a photograph of something from your own home, name an object manually, or begin
          with one of the familiar objects below.
        </p>
      </div>

      {isNamedService(aiService) && (
        <p className="ai-disclosure">
          The object's replies are written by {describeAiService(aiService)}. The object name, your
          note and your answers are sent to it. {aiService.dataNotice}
        </p>
      )}
      {canSeePhotos(aiService) && (
        <label className="photo-analysis-choice" htmlFor="analyze-photo-checkbox">
          <input
            id="analyze-photo-checkbox"
            type="checkbox"
            checked={analyzePhoto}
            onChange={(e) => onChangeAnalyzePhoto(e.target.checked)}
          />
          <span>
            <strong>Let the object look at its photo.</strong> When you start, the photo is sent
            to it too, to describe visible marks and materials. The AI is never asked to identify
            people.
          </span>
        </label>
      )}

      <section
        className="personal-object-panel"
        aria-labelledby="bring-your-own-heading"
      >
        <form onSubmit={handleCustomSubmit} className="personal-object-grid">
          <div>
            <input
              ref={fileInputRef}
              id="object-photo-upload-input"
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => handleFileChange(e.target.files?.[0])}
            />

            <div
              id="object-upload-dropzone"
              role="button"
              tabIndex={0}
              aria-label="Upload a photograph of your object"
              className={`upload-dropzone ${uploadedPhoto ? 'has-image' : ''}`}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                handleFileChange(e.dataTransfer.files?.[0]);
              }}
            >
              {uploadedPhoto ? (
                <>
                  <img
                    src={uploadedPhoto}
                    alt="Uploaded object preview"
                    className="upload-preview-img"
                  />
                  <button
                    id="clear-uploaded-photo-btn"
                    type="button"
                    className="upload-clear-btn"
                    aria-label="Remove uploaded photograph"
                    onClick={(e) => {
                      e.stopPropagation();
                      setUploadedPhoto(null);
                      if (fileInputRef.current) {
                        fileInputRef.current.value = '';
                      }
                    }}
                  >
                    <X size={13} />
                    <span>Remove</span>
                  </button>
                </>
              ) : (
                <>
                  {isUploading ? (
                    <span className="upload-label-title">Processing photo...</span>
                  ) : (
                    <>
                      <Camera size={22} strokeWidth={1.6} color="var(--accent-terracotta)" />
                      <span className="upload-label-title">Upload a Photo</span>
                      <span className="upload-label-hint">
                        Optional · JPG, PNG, or WebP (max 2 MB)
                      </span>
                    </>
                  )}
                </>
              )}
            </div>
            <p className="upload-privacy-note">
              {canSeePhotos(aiService) && analyzePhoto
                ? `Sent to ${aiService.name} when you start the interview.`
                : aiService === undefined
                  ? 'You will be asked before your photo is sent for AI analysis.'
                  : 'Your photo is not sent for AI analysis.'}
            </p>
          </div>

          <div className="manual-form-fields">
            <div>
              <label
                id="bring-your-own-heading"
                htmlFor="custom-object-name-input"
                className="field-label"
              >
                {uploadedPhoto
                  ? 'Object name (Keepsake does not guess from your photo)'
                  : 'Object name'}
              </label>
              <input
                ref={nameInputRef}
                id="custom-object-name-input"
                type="text"
                className="text-input"
                placeholder="e.g., Grandfather's wristwatch, 1998 concert ticket, first apartment key..."
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                maxLength={80}
              />
            </div>

            <div>
              <label htmlFor="custom-object-note-input" className="field-label">
                Your note about it (optional)
              </label>
              <input
                id="custom-object-note-input"
                type="text"
                className="text-input"
                placeholder="e.g., I keep it on my desk, and the clasp is worn."
                value={customDescription}
                onChange={(e) => setCustomDescription(e.target.value)}
                maxLength={160}
              />
            </div>

            <div>
              <div className="suggestion-chips" aria-label="Object ideas">
                {WESTERN_OBJECT_SUGGESTIONS.slice(0, 6).map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    className="suggestion-chip"
                    onClick={() => setCustomName(suggestion)}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>

            {uploadError && <div className="error-banner">{uploadError}</div>}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', marginTop: '0.25rem' }}>
              {!uploadedPhoto && (
                <button
                  id="trigger-photo-upload-btn"
                  type="button"
                  className="btn-secondary"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={15} />
                  <span>Upload a Photo</span>
                </button>
              )}

              <button
                id="meet-custom-object-btn"
                type="submit"
                className="btn-primary"
                disabled={!customName.trim()}
              >
                <span>Start Interview</span>
                <ArrowRight size={16} />
              </button>
            </div>
          </div>
        </form>
      </section>

      <section aria-labelledby="sample-collection-heading">
        <div className="section-divider-header">
          <h2 id="sample-collection-heading" className="section-heading-serif">
            Or start with a sample object
          </h2>
          <span style={{ fontSize: '0.82rem', color: 'var(--ink-muted)' }}>
            No upload needed · Click any card
          </span>
        </div>

        <div className="sample-objects-grid">
          {SAMPLE_OBJECTS.map((obj) => (
            <button
              key={obj.id}
              id={`select-sample-${obj.id}`}
              type="button"
              className="object-card"
              onClick={() => onSelectObject(obj, usePhoto)}
            >
              <div className="object-card-img-frame">
                <img src={obj.imageUrl} alt={obj.name} loading="lazy" />
              </div>
              <h3 className="object-card-name">{obj.name}</h3>
              <p className="object-card-caption">{obj.editorialCaption}</p>
              <span className="object-card-cta">
                <span>Start interview</span>
                <ArrowRight size={13} />
              </span>
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}
