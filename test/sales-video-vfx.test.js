import assert from 'node:assert/strict';
import test from 'node:test';
import { completeSalesVideoScript, formatSalesDialogueForFlow, formatSalesVideoPrompt, parseSalesVideos, refreshSavedSalesVideoPrompts, salesPayload } from '../src/tiktok-sales.js';

const oldEffect = 'Nắng nhẹ chiếu lên bề mặt sản phẩm.';
const voiceText = 'Giọng nữ tiếng Việt sáng, miền Bắc, cao vừa, lên xuống rõ theo cụm ý.';
const featureSlots = ['Thân bằng nhựa trong để nhìn lượng nước', 'tay cầm có gờ chống trượt', 'miệng bình đủ rộng để dễ rửa',
  'đáy phẳng để đặt trên bàn', 'nắp có vòng đệm kín', 'việc đựng nước uống trong bữa ăn hằng ngày của gia đình'];
const featureDialogue = `${featureSlots.slice(0, 4).join(', ')}. Thêm ${featureSlots[4]}, dùng cho ${featureSlots[5]}.`;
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
      dialogue: featureDialogue,
      cinematography: [2, 4].map(() => ({ action: 'Sản phẩm đứng yên.', camera: 'Máy tiến chéo rồi chốt nét.', vfx: effects }))
    }))
  });
}

test('the video writer asks for visible VFX and both cutaways keep their directions through Flow formatting', () => {
  const payload = salesPayload(product, [], 'video');
  assert.match(payload.instructions, /Viết đúng 47 từ đếm theo khoảng trắng cho clip 10 giây/u);
  assert.match(payload.instructions, /2 VFX ánh sáng(?: điện ảnh)? khác nhau/u);
  assert.match(payload.instructions, /diễn biến nhìn thấy rõ sau khung đầu/u);
  const effects = ['Phản xạ cửa sổ lướt qua vai chai lúc máy tiến.', 'Một điểm sáng nổi lên ở cổ chai rồi tắt.'];
  for (const prompt of parseSalesVideos(script(...effects), { ...product, background: 'product' })) {
    const flowPrompt = formatSalesVideoPrompt(prompt, 10);
    const kolShots = flowPrompt.split('\n').filter(line => /^[13]\. /u.test(line));
    assert.equal(kolShots.length, 2);
    for (const shot of kolShots) assert.match(shot, /Giữ nguyên địa điểm sử dụng và các chi tiết môi trường theo ảnh KOL/u);
    const cutaways = flowPrompt.split('\n').filter(line => /^[24]\. /u.test(line));
    assert.equal(cutaways.length, 2);
    for (const shot of cutaways) assert(shot.endsWith(`VFX — ${effects.join(' ')}`));
  }
});

test('video prompts lock dimensions, hand ratios and capacities to the correct reference images', () => {
  const measured = (...scales) => ({ visualPlan: { variant: { scales: scales.map(([kind, text]) => ({ kind, text })) } } });
  const original = measured(['description', 'kích thước toàn bộ 12x13cm']);
  original.visualPlan.placement = { mode: 'grip' };
  const review = { ...product, items: [
    original, original, original,
    measured(['image', 'kích thước toàn bộ 15x20cm'], ['hand', 'bề ngang xấp xỉ một ngón trỏ'], ['capacity', 'dung tích 100 ml']),
    measured(['hand', 'chiều dài xấp xỉ một lòng bàn tay']),
    measured(['capacity', 'dung tích 20 ml']),
    measured(['capacity', 'dung tích 10 ml'])
  ] };
  const prompts = parseSalesVideos(script(oldEffect), review).map(prompt => formatSalesDialogueForFlow(prompt, 10));
  assert.match(prompts[0], /^Khóa tỷ lệ: Giữ nguyên kích thước 12x13cm của sản phẩm theo.*Mỗi shot chỉ dùng ảnh đã gán/mu);
  assert.match(prompts[1], /^Khóa tỷ lệ:.*ẢNH 1 giữ đúng kích thước toàn bộ 12x13cm\. ẢNH 2 giữ đúng kích thước toàn bộ 15x20cm\./mu);
  assert.match(prompts[1], /ẢNH 2 đối chiếu tỷ lệ theo bề ngang xấp xỉ một ngón trỏ, dung tích 100 ml\./u);
  assert.match(prompts[1], /ẢNH 3 đối chiếu tỷ lệ theo chiều dài xấp xỉ một lòng bàn tay/u);
  assert.match(prompts[2], /ẢNH 2 đối chiếu tỷ lệ theo dung tích 20 ml\. ẢNH 3 đối chiếu tỷ lệ theo dung tích 10 ml/u);
  assert.match(prompts[2], /hình dáng bao bì.*ước lượng.*Không quy đổi dung tích thành số đo cố định/u);
  assert.doesNotMatch(prompts[2], /100 ml|15x20cm|xấp xỉ một lòng bàn tay/u);
  review.videos = [{ index: 2, prompt: prompts[1], references: [1, 4, 5] }];
  review.items[3] = original;
  refreshSavedSalesVideoPrompts(review);
  assert.doesNotMatch(review.videos[0].prompt, /15x20cm|100 ml|một ngón trỏ|hình dáng bao bì/u);
  assert.match(review.videos[0].prompt, /ẢNH 1 giữ đúng kích thước toàn bộ 12x13cm/u);
  assert.match(review.videos[0].prompt, /ở ẢNH 1 làm chuẩn cho cảnh dùng ẢNH 2 và ẢNH 3/u);
  assert.match(review.videos[0].prompt, /ẢNH 3 đối chiếu tỷ lệ theo chiều dài xấp xỉ một lòng bàn tay/u);
});

test('saved cutaways follow the KOL hand scale for the same variant', () => {
  const small = { visualPlan: { placement: { mode: 'grip' }, variant: { label: 'Chai nhỏ', scales: [{ kind: 'hand', text: 'bề ngang xấp xỉ hai ngón tay' }] } } };
  const large = { visualPlan: { variant: { label: 'Chai lớn', scales: [] } } };
  const review = { ...product, items: [small, small, large] };
  const [prompt] = parseSalesVideos(script(oldEffect), review);
  const legacy = prompt.replace(/^Khóa tỷ lệ: .*$/mu,
    'Khóa tỷ lệ: Giữ nguyên kích thước, màu sắc và cấu tạo sản phẩm theo từng ảnh gốc; không phóng to, thu nhỏ hay tự vẽ lại sản phẩm.')
    .replace('Cắt thẳng sang bố cục ẢNH 2, giữ màu sắc và cấu tạo sản phẩm theo ảnh.',
      'Cắt thẳng sang đúng ẢNH 2 làm khung đầu, giữ nguyên sản phẩm theo ảnh.');
  review.videos = [{ index: 1, prompt: legacy }];
  refreshSavedSalesVideoPrompts(review);
  const updated = review.videos[0].prompt;
  assert.match(updated, /ở ẢNH 1 làm chuẩn cho cảnh dùng ẢNH 2\./u);
  assert.match(updated, /ẢNH 1 đối chiếu tỷ lệ theo bề ngang xấp xỉ hai ngón tay/u);
  assert.equal(updated.match(/xấp xỉ hai ngón tay/gu)?.length, 1);
  assert.match(updated, /Cắt thẳng sang bố cục ẢNH 2/u);
  assert.doesNotMatch(updated, /theo từng ảnh gốc|sang đúng ẢNH 2 làm khung đầu/u);
  refreshSavedSalesVideoPrompts(review);
  assert.equal(review.videos[0].prompt, updated);

  review.items = [{}, {}, {}];
  assert.match(parseSalesVideos(script(oldEffect), review)[0], /trong ẢNH 1 làm chuẩn cho cảnh dùng ẢNH 2 và ẢNH 3/u);
});

test('a visible hand in a cutaway provides the scale when the KOL is not holding the product', () => {
  const onTable = { variant: { label: 'Chai xanh', scales: [
    { kind: 'description', text: 'chiều cao 6 cm' },
    { kind: 'hand', text: 'bề ngang xấp xỉ hai ngón tay' },
    { kind: 'capacity', text: 'dung tích 10 ml' }
  ] }, placement: { mode: 'surface' } };
  const review = { ...product, items: [
    { filename: 'kol.png', visualPlan: { ...onTable, placement: { mode: 'grip' } }, handScaleCheck: { filename: 'kol.png', held: false } },
    { filename: 'hand.png', visualPlan: onTable, handScaleCheck: { filename: 'hand.png', held: true } },
    { visualPlan: onTable }
  ] };
  const [prompt] = parseSalesVideos(script(oldEffect), review);
  assert.match(prompt, /ẢNH 2 là mốc kích thước.*ở ẢNH 2 làm chuẩn cho cảnh dùng ẢNH 1 và ẢNH 3/u);
  assert.doesNotMatch(prompt, /ẢNH 1 \(KOL\) là mốc kích thước/u);
  review.items[1].handScaleCheck.filename = 'old.png';
  review.videos = [{ index: 1, prompt: prompt.replace(/(Đổi trạng thái chỉ tại điểm cắt sang ảnh tiếp theo\.)/u,
    'Nếu các khung video thiếu mốc tay rõ, dùng tỷ lệ tay lấy từ ảnh sản phẩm gốc làm chuẩn khi có. $1') +
    '\n\nKhóa kích thước sản phẩm: Bề ngang xấp xỉ hai ngón tay. Nếu ảnh dựng gợi kích thước khác nhau, lấy kết luận từ ảnh gốc làm chuẩn chung.' }];
  refreshSavedSalesVideoPrompts(review);
  const updated = review.videos[0].prompt;
  assert.match(updated, /ẢNH 1 \(KOL\) là mốc kích thước.*trong ẢNH 1 làm chuẩn cho cảnh dùng ẢNH 2 và ẢNH 3/u);
  assert.match(updated, /chiều cao 6 cm/u);
  assert.doesNotMatch(updated, /hai ngón tay|hình dáng bao bì|tỷ lệ tay lấy từ ảnh sản phẩm gốc|lấy kết luận từ ảnh gốc/u);
});

test('Video 1 repairs missing or invalid dialogue slots without rewriting the footage', async () => {
  const voice = 'Tranh thủ đợt sale cuối cùng trong năm, chốt liền deal hời này đi anh em. Nguyên cả một chiếc [tên sản phẩm] [điểm nổi bật] này, ngày hôm nay sàn người ta đang trợ giá đợt cuối đó ạ, thế nên các bác săn luôn nhé.';
  const review = { ...product, template: { index: 1, voice } };
  const profile = { name: 'bình nước', facts: 'Có tay cầm', scenes: [] };
  const payload = salesPayload(review, [], 'video', undefined, profile);
  assert.match(payload.instructions, /đúng 2 chuỗi theo thứ tự \[tên sản phẩm\], \[điểm nổi bật\]/u);
  const videoPrompts = JSON.parse(script(oldEffect)).videoPrompts;
  const slots = ['bình nước bằng nhựa trong', 'có tay cầm chắc'];
  for (const invalid of [undefined, ['bình nước'], ['bình nước', '[điểm nổi bật]'], [slots[0], slots[1] + ' chắn']]) {
    videoPrompts[0].slots = invalid;
    let requests = 0;
    const repaired = await completeSalesVideoScript(JSON.stringify({ videoPrompts }), review, async request => {
      requests++;
      assert.match(request.instructions, /đúng 2 chuỗi khác rỗng, tổng tối đa 9 từ/u);
      assert.equal(JSON.parse(request.input[0].content[0].text).name, profile.name);
      return JSON.stringify({ slots });
    }, profile);
    assert.equal(requests, 1);
    assert.deepEqual(JSON.parse(repaired.text).videoPrompts, [{ ...videoPrompts[0], slots }, ...videoPrompts.slice(1)]);
    assert.ok(repaired.prompts[0].includes(`Lời thoại: “${voice.replace('[tên sản phẩm] [điểm nổi bật]', slots.join(' '))}”`));
  }

  videoPrompts[0].slots = ['bình nước'];
  const singleVideo = JSON.stringify({ videoPrompts: videoPrompts.slice(0, 1) });
  const exactReview = { ...review, template: { index: 15, voice } };
  const repaired = await completeSalesVideoScript(singleVideo, exactReview, async request => {
    assert.match(request.instructions, /đúng 2 mảng con và đúng 9 phần tử/u);
    return JSON.stringify({ slotWords: slots.map(slot => slot.split(' ')) });
  }, profile, 1);
  assert.equal(repaired.prompts.length, 1);
  await assert.rejects(completeSalesVideoScript(singleVideo, review, async () => '{"slots":["bình nước"]}', profile, 1), /điền đủ 2 ô/u);
});

test('a 39-word Video 3 is repaired once and must reach 47 words before use', async () => {
  const video = JSON.parse(script(oldEffect)).videoPrompts[2];
  video.dialogue = video.dialogue.replace(' trong bữa ăn hằng ngày của gia đình', '');
  const shortScript = JSON.stringify({ videoPrompts: [video] });
  assert.throws(() => parseSalesVideos(shortScript, product, { onlyIndex: 3 }), /Video 3 có 39 từ/u);
  assert.doesNotThrow(() => parseSalesVideos(shortScript, { ...product, settings: { duration: 8 } }, { onlyIndex: 3 }));
  let requests = 0;
  const reply = async payload => {
    requests++;
    assert.match(payload.instructions, /đúng 6 mảng con và đúng 44 phần tử/u);
    return JSON.stringify({ slotWords: featureSlots.map(slot => slot.split(' ')) });
  };
  const repaired = await completeSalesVideoScript(shortScript, product, reply, undefined, 3);
  assert.equal(requests, 1);
  assert.equal(JSON.parse(repaired.text).videoPrompts[0].dialogue, featureDialogue);
  await assert.rejects(completeSalesVideoScript(shortScript, product, async () => {
    requests++;
    return JSON.stringify({ slotWords: featureSlots.map(slot => slot.split(' ').slice(1)) });
  }, undefined, 3), /Video 3 có 41 từ/u);
  assert.equal(requests, 2);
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

test('the outgoing Flow prompt keeps one transcript and asks for natural delivery', () => {
  for (const prompt of parseSalesVideos(script(oldEffect), product)) {
    const transcript = prompt.match(/^Lời thoại: “(.+)”$/mu);
    const sent = formatSalesDialogueForFlow(prompt, 10);
    assert.equal(sent.split(voiceText).length, 2);
    assert.equal(sent.match(/^Lời thoại: .*$/gmu)?.[0], transcript[0]);
    assert.equal(sent.split(transcript[1]).length, 2);
    assert.match(sent, /^Nhịp lời thoại — Nói tự nhiên.*ngắt nghỉ theo cụm ý/mu);
    assert.doesNotMatch(sent, /Tự tăng tốc|Đọc nhanh|đọc xong sớm|im lặng đến hết clip|Đọc nguyên văn|đúng một lần|không tự lặp lại|vừa đủ thời lượng/u);
    assert.deepEqual([...sent.matchAll(/^[1-4]\. (\[.+?\])/gmu)].map(match => match[1]), ['[0-2s]', '[2-5s]', '[5-7s]', '[7-10s]']);
    assert.doesNotMatch(sent, /KOL nói:|thuyết minh ngoài hình:|Shot này không có lời thoại\./u);
    assert.equal(formatSalesDialogueForFlow(sent), sent);
    assert.equal(formatSalesDialogueForFlow(sent, 10), sent);
    assert.equal(formatSalesDialogueForFlow(sent.replace('sáng, miền Bắc,', 'sáng,'), 10), sent);
    const longer = formatSalesDialogueForFlow(sent, 12);
    assert.match(longer, /^Nhịp lời thoại — Nói tự nhiên/mu);
    assert.match(longer, /^4\. \[8\.4-12s\]/mu);
    assert.equal(longer.match(/^Nhịp lời thoại — /gmu)?.length, 1);
  }
  const custom = 'KOL nói: Chào các bạn.';
  assert.equal(formatSalesDialogueForFlow(custom, 10), custom);
});

test('previously split prompts recover their original transcript and keep their visual shots', () => {
  const [prompt] = parseSalesVideos(script(oldEffect), product);
  const previous = prompt.replace(/^Lời thoại: “(.+)”$/mu, '')
    .replace('Cắt thẳng theo thứ tự:', 'Nhịp lời thoại — Đọc nguyên văn đúng một lần, vừa đủ thời lượng 10 giây.\nCắt thẳng theo thứ tự:')
    .replace(voiceText, 'KOL nói một lần bằng tiếng Việt với giọng nữ sáng, tự nhiên.')
    .replace('Nói rõ theo cụm ý và ngắt hơi ngắn.', 'Đọc nhanh, rõ chữ và ngắt hơi ngắn để nói trọn câu trong 10 giây.')
    .replace('Cắt thẳng theo thứ tự:', 'Lời thoại nguyên văn để đối chiếu (không đọc phần này): Thử bộ kềm tại nhà.\n\nCắt thẳng theo thứ tự:')
    .replace(/^1\..*$/mu, line => `${line} KOL khớp môi với đoạn thoại của shot này. KOL nói: Thử bộ kềm`)
    .replace(/^2\..*$/mu, line => `${line} Cùng giọng KOL thuyết minh ngoài hình: tại nhà.`)
    .replace(/^3\..*$/mu, line => `${line} Shot này không có lời thoại.`);
  const sent = formatSalesDialogueForFlow(previous, 10);
  assert(sent.includes(voiceText));
  assert.doesNotMatch(sent, /giọng nữ sáng, tự nhiên|Đọc nhanh|Đọc nguyên văn|vừa đủ thời lượng/u);
  assert.match(sent, /^Lời thoại: “Thử bộ kềm tại nhà\.”$/mu);
  assert.match(sent, /^2\. \[2-5s\].*VFX —/mu);
  assert.doesNotMatch(sent, /đối chiếu \(không đọc phần này\)|KOL nói:|thuyết minh ngoài hình:|Shot này không có lời thoại\./u);
});
