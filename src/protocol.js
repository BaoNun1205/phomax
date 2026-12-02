import { validatePrompts } from '../public/compose.js';

export const MODELS = ['gpt-image-2', 'gpt-image-2.6-sunburst'];
export const RATIOS = ['auto', '1:1', '16:9', '9:16', '3:2', '2:3'];

export function validateReferences(references = [], maximum = 8) {
  if (!Array.isArray(references) || references.length > maximum) throw new Error(`Chọn tối đa ${maximum} ảnh tham chiếu.`);
  let total = 0;
  for (const reference of references) {
    if (typeof reference !== 'string' || reference.length > 14 * 1024 * 1024) throw new Error('Ảnh tham chiếu tối đa 10 MB mỗi ảnh.');
    const match = /^data:image\/(png|jpeg|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(reference);
    if (!match || match[2].length % 4 !== 0) throw new Error('Ảnh tham chiếu phải là PNG, JPEG hoặc WebP mã hóa base64.');
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length > 10 * 1024 * 1024) throw new Error('Ảnh tham chiếu tối đa 10 MB mỗi ảnh.');
    if (imageExtension(bytes) !== (match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase())) throw new Error('Nội dung ảnh tham chiếu không khớp định dạng.');
    total += bytes.length;
  }
  if (total > 20 * 1024 * 1024) throw new Error('Tổng ảnh tham chiếu tối đa 20 MB.');
  return references;
}

export function validateImageInput(value) {
  const prompt = validatePrompts([value?.prompt])[0];
  const model = value.model ?? MODELS[0], ratio = value.ratio ?? 'auto';
  if (!MODELS.includes(model) || !RATIOS.includes(ratio)) throw new Error('Model hoặc tỷ lệ ảnh không hợp lệ.');
  return { prompt, model, ratio, references: validateReferences(value.references) };
}

export function validateBatchInput(value) {
  if (!value || (value.prompts !== undefined && value.prompt !== undefined)) throw new Error('Chỉ gửi prompt hoặc danh sách prompts.');
  const clean = validatePrompts(value.prompts ?? [value.prompt]);
  const base = validateImageInput({ ...value, prompt: clean[0] });
  const referenceMode = value.referenceMode ?? 'shared';
  if (!['shared', 'one-to-one'].includes(referenceMode)) throw new Error('Chế độ ghép ảnh không hợp lệ.');
  if (referenceMode === 'one-to-one' && base.references.length !== clean.length) throw new Error('Ghép 1:1 cần số ảnh bằng số prompt.');
  return clean.map((prompt, index) => ({ ...base, prompt, references: referenceMode === 'shared' ? base.references : [base.references[index]] }));
}

export function buildPayload(input) {
  const sizes = { '1:1': '1024x1024', '16:9': '1536x864', '9:16': '864x1536', '3:2': '1536x1024', '2:3': '1024x1536' };
  return { model: input.model, prompt: input.prompt, n: 1, output_format: 'png', size: sizes[input.ratio] ?? 'auto',
    ...(input.references?.length ? { images: input.references.map(image_url => ({ image_url })) } : {}),
  };
}

export function imageExtension(bytes) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'jpg';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  throw new Error('ChatGPT không trả về file PNG, JPEG hoặc WebP hợp lệ.');
}

export function validateDownloadUrl(value) {
  const url = new URL(value, 'https://chatgpt.com');
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') ||
      !(url.hostname === 'chatgpt.com' || /^[a-z0-9.-]+\.(oaiusercontent\.com|blob\.core\.windows\.net)$/i.test(url.hostname))) {
    throw new Error('Địa chỉ tải ảnh không thuộc ChatGPT/CDN được hỗ trợ.');
  }
  return url;
}
