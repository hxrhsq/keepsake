/** Long edge sent for analysis: enough to show marks, and about 770 image tokens at 4:3. */
const ANALYSIS_MAX_DIM = 1024;
/** Stays under the backend's 512 KB photo limit. */
const ANALYSIS_MAX_BYTES = 480 * 1024;

export interface AnalysisPhoto {
  mimeType: 'image/jpeg';
  data: string;
}

/**
 * Re-encodes a photo as a small JPEG for AI analysis. Drawing it to a canvas also
 * drops its metadata, such as GPS location. Returns null if the browser cannot do it.
 */
export async function preparePhotoForAnalysis(imageUrl: string): Promise<AnalysisPhoto | null> {
  const img = new Image();
  img.src = imageUrl;
  await img.decode();
  const scale = Math.min(1, ANALYSIS_MAX_DIM / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  for (const quality of [0.82, 0.65, 0.45]) {
    const [header, data] = canvas.toDataURL('image/jpeg', quality).split(',');
    if (header !== 'data:image/jpeg;base64' || !data) return null;
    if (data.length * 0.75 <= ANALYSIS_MAX_BYTES) return { mimeType: 'image/jpeg', data };
  }
  return null;
}

/**
 * Converts an uploaded image File into a crisp, storage-friendly Data URL
 * (max 1100px longest side, JPEG 0.84) so saved stories with custom photos
 * persist reliably in browser localStorage.
 */
export function processUploadedObjectImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Unsupported file type. Choose a JPG, PNG, or WebP image and try again.'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () =>
      reject(new Error('Could not read that file. Check file permissions or pick another image.'));
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Image data could not be read. Export as JPG, PNG, or WebP and retry.'));
        return;
      }

      const img = new Image();
      img.onerror = () =>
        reject(
          new Error(
            'This image could not be opened. Export it as JPG, PNG, or WebP (HEIC is not supported in all browsers) and try again.'
          )
        );
      img.onload = () => {
        const maxDim = 1100;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(result);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressedDataUrl = canvas.toDataURL('image/jpeg', 0.84);
        resolve(compressedDataUrl);
      };
      img.src = result;
    };
    reader.readAsDataURL(file);
  });
}
