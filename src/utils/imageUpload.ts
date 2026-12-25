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
