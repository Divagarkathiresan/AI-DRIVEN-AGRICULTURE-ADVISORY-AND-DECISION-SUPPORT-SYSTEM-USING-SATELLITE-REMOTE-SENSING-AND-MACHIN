export const MAX_DISEASE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_DISEASE_IMAGE_PIXELS = 40_000_000;
const MAX_COMPRESSED_EDGE = 2048;

export function diseaseImageResize(width: number, height: number, bytes: number | undefined, mimeType: string | null | undefined) {
  const supportedType = mimeType && /^(image\/jpeg|image\/png|image\/webp)$/i.test(mimeType);
  if (supportedType && bytes && bytes <= MAX_DISEASE_IMAGE_BYTES
    && width > 0 && height > 0 && width * height <= MAX_DISEASE_IMAGE_PIXELS) return null;
  if (width > height && width > MAX_COMPRESSED_EDGE) return { width: MAX_COMPRESSED_EDGE };
  if (height >= width && height > MAX_COMPRESSED_EDGE) return { height: MAX_COMPRESSED_EDGE };
  return {};
}
