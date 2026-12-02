export const UPSCALE_PROFILE = 'cool-detail-v3';

export const DEFAULT_UPSCALE_SETTINGS = Object.freeze({
  cas: 0.65,
  contrast: 1.085,
  saturation: 1.105,
  brightness: 0
});

export function isCleanedVideo(item) {
  if (typeof item?.cleaned === 'boolean') return item.cleaned;
  return Boolean(item && (item.cleaned || item.isClean ||
    /^(?:\[1080p\]\s*)?\[Đã xóa logo\]/u.test(item.prompt ?? '') ||
    /(?:^|-)clean(?:-|$)/u.test(item.model ?? '')));
}

export function isUpscaledVideo(item) {
  if (typeof item?.upscaled === 'boolean') return item.upscaled;
  return Boolean(item && (item.upscaled || item.resolution === '1080p' ||
    /^(?:\[Đã xóa logo\]\s*)?\[1080p\]/u.test(item.prompt ?? '') || item.model?.includes('1080p')));
}
