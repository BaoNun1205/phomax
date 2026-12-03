const clean = (value, limit) => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, limit) : '';

export function readTextures(value, references) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 4).flatMap(item => {
    const part = clean(item?.part, 80);
    const appearance = clean(item?.appearance, 240);
    const motion = clean(item?.motion, 180);
    return part && appearance && references.includes(item.reference)
      ? [{ part, appearance, motion, reference: item.reference }] : [];
  });
}

export function readImageTextureCheck(value, confirmed, references) {
  const proposed = readTextures(value?.textures, references);
  const visible = Array.isArray(value?.visible) && value.visible.length
    ? confirmed?.filter(item => value.visible.includes(item.part))
    : undefined;
  // Scene analysis may select visible parts, but cannot rewrite already confirmed texture.
  const textures = value?.status === 'hidden' ? [] : visible?.length ? visible : confirmed ?? proposed;
  const status = value?.status === 'mismatch' && textures.length ? 'mismatch'
    : value?.status === 'match' && textures.length ? 'match'
      : ['mismatch', 'unclear'].includes(value?.status) || textures.length ? 'unclear' : 'hidden';
  return { textures, status, detail: clean(value?.detail, 220) };
}

export function textureDescription(textures = [], motion = false) {
  return textures.map(item => {
    const description = [item.appearance, motion && item.motion].filter(Boolean)
      .map(line => line.replace(/[.!?]+$/u, '')).join('. ');
    return `${item.part} — ${description}.`;
  }).join(' ');
}

export function textureReviewNotice(check) {
  if (check?.status === 'mismatch') return `Kết cấu khác ảnh gốc${check.detail ? ` · ${check.detail}` : ''}`;
  if (check?.status === 'unclear') return `Cần xem lại kết cấu${check.detail ? ` · ${check.detail}` : ''}`;
  return '';
}

