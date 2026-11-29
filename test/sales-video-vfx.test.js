import assert from 'node:assert/strict';
import test from 'node:test';
import { formatSalesVideoPrompt, parseSalesVideos, refreshSavedSalesVideoPrompts, salesPayload } from '../src/tiktok-sales.js';

const oldEffect = 'Nắng nhẹ chiếu lên bề mặt sản phẩm.';
const product = {
  template: { index: 1, voice: 'Thử {SẢN_PHẨM} tại nhà.' },
  settings: { duration: 10 },
  source: {
    master: '> Giá không phải {GIÁ_1}, không phải {GIÁ_2}, không phải {GIÁ_3}, không phải {GIÁ_4}, chỉ {GIÁ_5}.\n> {TÍNH_NĂNG_1}, {TÍNH_NĂNG_2}, {TÍNH_NĂNG_3}, {TÍNH_NĂNG_4}. Thêm {TÍNH_NĂNG_5}, dùng cho {ĐỐI_TƯỢNG}.',
    templateFile: ''
  },
  price: 100000
};

function script(...effects) {
  return JSON.stringify({
    videoPrompts: [1, 2, 3].map(index => ({
      index,
      slots: ['sản phẩm'],
      dialogue: 'Nhỏ gọn, bền đẹp, dễ cầm, dễ rửa. Thêm nắp kín, dùng cho mọi nhà.',
      cinematography: [2, 4].map(() => ({ action: 'Sản phẩm đứng yên.', camera: 'Máy tiến chéo rồi chốt nét.', vfx: effects }))
    }))
  });
}

test('the video writer asks for visible VFX and both cutaways keep their directions through Flow formatting', () => {
  const payload = salesPayload(product, [], 'video');
  assert.match(payload.instructions, /2 VFX ánh sáng(?: điện ảnh)? khác nhau/u);
  assert.match(payload.instructions, /diễn biến nhìn thấy rõ sau khung đầu/u);
  const effects = ['Phản xạ cửa sổ lướt qua vai chai lúc máy tiến.', 'Một điểm sáng nổi lên ở cổ chai rồi tắt.'];
  for (const prompt of parseSalesVideos(script(...effects), product)) {
    const flowPrompt = formatSalesVideoPrompt(prompt, 10);
    const cutaways = flowPrompt.split('\n').filter(line => /^[24]\. /u.test(line));
    assert.equal(cutaways.length, 2);
    for (const shot of cutaways) assert(shot.endsWith(`VFX — ${effects.join(' ')}`));
  }
});

test('saved single effects gain motion once while edited effects are preserved', () => {
  const rawVideoScript = script(oldEffect);
  const [prompt] = parseSalesVideos(rawVideoScript, product);
  assert.match(prompt, /^2\. .*VFX — .*Light sweep/mu);
  assert.match(prompt, /^4\. .*VFX — .*Rim light/mu);

  const original = prompt.replace(/(VFX — Nắng nhẹ chiếu lên bề mặt sản phẩm\.).*$/gmu, '$1');
  const edited = original.replace(/^4\..*$/mu, line => line.replace(oldEffect, 'Một quầng sáng phản chiếu trên bàn.'));
  const saved = { ...product, rawVideoScript, videos: [{ index: 1, prompt: edited }] };
  refreshSavedSalesVideoPrompts(saved);
  const upgraded = saved.videos[0].prompt;
  assert.match(upgraded, /^2\. .*VFX — .*Light sweep/mu);
  assert.match(upgraded, /^4\. .*VFX — Một quầng sáng phản chiếu trên bàn\.$/mu);
  refreshSavedSalesVideoPrompts(saved);
  assert.equal(saved.videos[0].prompt, upgraded);
  assert.equal(formatSalesVideoPrompt(upgraded, 10), upgraded);
});
