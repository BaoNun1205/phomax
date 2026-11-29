import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RATIOS } from './protocol.js';
import { BOT_MODEL, decodeMessageImages } from './bots.js';

const masterName = 'MASTER_TVC_BACKGROUND_THEO_SAN_PHAM.md';
const templatesName = 'DANH_SACH_MAU_VIDEO_1.md';
export const videoReferences = [[1, 2, 3], [1, 4, 5], [1, 6, 7]];
const physicalScaleLock = 'Kích thước thật là ưu tiên cao nhất khi bố trí sản phẩm trong khung hình. Khi có người cầm, tái hiện đúng tỷ lệ chiều dài, bề ngang và độ dày so với lòng bàn tay, ngón tay và độ mở của tay, theo ảnh gốc hoặc kết luận kích thước. Giữ kiểu cầm và số tay cần dùng đúng với kích thước thật. Không phóng to sản phẩm, thu nhỏ bàn tay hoặc đưa riêng sản phẩm sát ống kính để làm nó trông to hơn. Khi cần cảnh cận, giữ bàn tay và sản phẩm trong cùng khung cận. Chỉ dùng số đo để dựng hình, không chèn chú thích số đo vào khung hình.';
const imageScaleLock = 'Giữ đúng tỷ lệ kích thước sản phẩm so với bàn tay và đồ vật xung quanh; không phóng to sản phẩm hoặc thu nhỏ bàn tay, không chèn chú thích số đo lên hình.';
const videoScaleLine = 'Khóa tỷ lệ: Giữ nguyên kích thước, màu sắc và cấu tạo sản phẩm theo từng ảnh gốc; không phóng to, thu nhỏ hay tự vẽ lại sản phẩm.';

function cleanScaleCitations(scale) {
  if (typeof scale !== 'string' || !scale.trim()) return '';
  let text = scale
    .replace(/(?<![\p{L}\p{N}_])(?:căn cứ|ước lượng(?:\s+(?:từ|theo))?|theo)\s+(?:các\s+)?ẢNH\s+\d+(?:\s*(?:,|và)\s*(?:ảnh\s+|ẢNH\s+)?\d+)*/giu, '')
    .replace(/(?<![\p{L}\p{N}_])(?:cùng|và)\s+(?:các\s+)?ẢNH\s+\d+(?:\s*(?:,|và)\s*(?:ảnh\s+|ẢNH\s+)?\d+)*/giu, '')
    .replace(/(?<![\p{L}\p{N}_])(?:các\s+)?ẢNH\s+\d+(?:\s*(?:,|và)\s*(?:ảnh\s+|ẢNH\s+)?\d+)*\s*(?:cho thấy|ghi(?:\s+rõ)?|làm căn cứ[^.;]*)/giu, '')
    .replace(/(?<![\p{L}\p{N}_])(?:các\s+)?ẢNH\s+\d+(?:\s*(?:,|và)\s*(?:ảnh\s+|ẢNH\s+)?\d+)*/giu, '')
    .replace(/\(\s*ảnh\s+cầm\s+tay\s+thực\s+tế\s*\)/giu, '')
    .replace(/\(\s*\)/gu, '')
    .replace(/\s+([,;:.])/gu, '$1')
    .replace(/([,;:])(?!\d|\s|$)/gu, '$1 ')
    .replace(/([.!?])\s*(?:vì không có mốc đo hoặc ảnh cầm tay|có bàn tay cầm cán và số đo trong mô tả|không có số đo vật lý xác nhận)\s*[:.;,]?/giu, '$1 ')
    .replace(/^(?:vì không có mốc đo hoặc ảnh cầm tay|có bàn tay cầm cán và số đo trong mô tả|không có số đo vật lý xác nhận)\s*[:.;,]?/giu, '')
    .replace(/([.!?])\s*[,;:]+\s*/gu, '$1 ')
    .replace(/([.!?])\s+([a-zà-ỹ])/gu, (_, punct, letter) => `${punct} ${letter.toUpperCase()}`)
    .replace(/^\(([^()]+)\)\s*:\s*/gu, '$1: ')
    .replace(/^[,;\s:.]+|[,;\s]+$/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!text) return '';
  text = text[0].toUpperCase() + text.slice(1);
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}

export const productScaleRules = [
  'Đọc tất cả ảnh gốc. Ảnh cầm sản phẩm thật là chuẩn trực quan cho tỷ lệ với tay và kiểu cầm. Đối chiếu với số đo có sẵn trong ảnh hoặc mô tả của đúng biến thể. Phân biệt sản phẩm với bao bì, thùng hàng và khung ảnh.',
  'Nếu thiếu ảnh cầm tay, suy ra tương quan với bàn tay từ số đo có sẵn. Nếu cũng thiếu số đo, ước lượng theo vật có kích thước quen thuộc ở cùng độ sâu trong ảnh, có xét phối cảnh. Mô tả sản phẩm chiếm phần nào của lòng bàn tay, nhô ra bao nhiêu so với các ngón hoặc cần hai tay để đỡ. Chỉ nêu những đặc điểm có căn cứ.',
  'Dùng mô tả tương quan với bàn tay để giữ kích thước nhất quán. Có thể ghi số đo sẵn có làm căn cứ nội bộ. Nếu thiếu mốc đáng tin, giữ tương quan quan sát được, ghi rõ là ước lượng và tránh phóng đại.',
  `Dùng một kết luận kích thước chung cho cả 7 ảnh và 3 video. ${physicalScaleLock}`
];

export function withProductScale(prompt, scale, video = false) {
  const base = prompt.replace(/\n\nKhóa kích thước sản phẩm: [^\r\n]*$/u, '');
  if (!video) {
    const context = cleanScaleCitations(scale) || 'Giữ nguyên tỷ lệ sản phẩm với bàn tay và vật đối chiếu.';
    return `${base}\n\nKhóa kích thước sản phẩm: ${context} ${imageScaleLock}`;
  }
  const context = scale || 'Giữ tỷ lệ sản phẩm với bàn tay hoặc vật đối chiếu thể hiện rõ nhất trong các ảnh đã gán.';
  const continuity = ' Giữ tỷ lệ với bàn tay ở mọi khung hình, kể cả khi cầm lên, xoay, đổi tay, đưa gần máy quay hoặc chuyển cảnh. Nếu ảnh dựng gợi kích thước khác nhau, lấy kết luận từ ảnh gốc làm chuẩn chung.';
  return `${base}\n\nKhóa kích thước sản phẩm: ${context} ${physicalScaleLock}${continuity}`;
}

const imageLabel = String.raw`ẢNH[ \t]+(?:số[ \t]+)?`;
const imageIndex = String.raw`\d+(?![\p{L}\p{N}_]|\.\d)`;
const imageListItem = String.raw`(?:\*{0,2}[ \t]*([,;/&–—-]|(?:và|đến)(?=[ \t]))[ \t]*\*{0,2}(?:${imageLabel})?(${imageIndex}))`;
const imageNumbers = new RegExp(String.raw`(?<![\p{L}\p{N}_])${imageLabel}(${imageIndex})(${imageListItem}*)`, 'giu');
const imageListItems = new RegExp(imageListItem, 'giu');

function expandImageNumbers(first, rest, sourceCount, label) {
  const number = value => {
    const index = Number(value);
    if (!Number.isInteger(index) || index < 1 || index > sourceCount) {
      throw new Error(`${label} gọi ẢNH ${value}. Bộ này chỉ có ${sourceCount} ảnh sản phẩm.`);
    }
    return index;
  };
  const selected = [number(first)];
  for (const [, separator, value] of rest.matchAll(imageListItems)) {
    const end = number(value);
    if (/^[–—-]$|^đến$/iu.test(separator)) {
      const start = selected.at(-1);
      const step = start < end ? 1 : -1;
      for (let index = start; index !== end; index += step) selected.push(index + step);
    } else {
      selected.push(end);
    }
  }
  return selected;
}

export function bindImagePrompt(prompt, sources, label, referenceLock = '') {
  const sections = [...prompt.matchAll(/^[ \t]*(?:#{1,6}[ \t]*)?(?:\*\*)?([A-F])[.)][ \t]+/gm)];
  if (sections.map(match => match[1]).join('') !== 'ABCDEF') {
    throw new Error(`${label} cần đủ sáu mục A–F theo thứ tự.`);
  }
  const section = prompt.slice(sections[1].index, sections[2].index);
  const declarations = [...section.matchAll(/Ảnh tham chiếu bắt buộc[ \t]*:/giu)];
  const declaration = declarations[0];
  const content = declaration ? section.slice(declaration.index + declaration[0].length) : '';
  const list = content.matchAll(imageNumbers).next().value;
  if (declarations.length !== 1 || !list || !/^[\s*(\[\]-]*$/u.test(content.slice(0, list.index))
    || !/^[ \t*\])]*(?:\.(?!\d)|[:;\r\n]|$)/u.test(content.slice(list.index + list[0].length))) {
    throw new Error(`${label} cần một danh sách sau “Ảnh tham chiếu bắt buộc:” ở mục B, ví dụ “ẢNH 3 và ẢNH 2”.`);
  }
  if (referenceLock && !section.includes(referenceLock)) {
    throw new Error(`${label} thiếu đoạn khóa ảnh tham chiếu nguyên văn trong Master.`);
  }
  const selected = [...new Set(expandImageNumbers(list[1], list[2], sources.length, label))];
  const positions = new Map(selected.map((number, index) => [number, index + 1]));
  const mappedPrompt = prompt.replace(imageNumbers, (_, first, rest) => {
    const numbers = [...new Set(expandImageNumbers(first, rest, sources.length, label))];
    for (const number of numbers) {
      if (!positions.has(number)) throw new Error(`${label} gọi ẢNH ${number} ngoài danh sách bắt buộc ở mục B.`);
    }
    return numbers.map(number => `ẢNH ${positions.get(number)}`).join(' và ');
  });
  return { prompt: mappedPrompt, referenceIds: selected.map(number => sources[number - 1].id) };
}

export function readSalesTemplates(text) {
  const headings = [...text.matchAll(/^###\s+Mẫu\s+(\d+)\s+[—–-]\s+(.+?)(?:\s+\(`[^`]+`\))?[ \t\r]*$/gmi)];
  const last = text.search(/^## VIDEO 2\b/m);
  const templates = headings.map((match, position) => {
    const section = text.slice(match.index, headings[position + 1]?.index ?? (last > match.index ? last : text.length)).trim();
    const voice = section.match(/Lời thoại gốc[^\r\n]*?[“"]([^”"\r\n]+)[”"]/u)?.[1];
    return { index: Number(match[1]), name: match[2].trim(), voice };
  });
  if (templates.length !== 15 || templates.some((template, index) => template.index !== index + 1)) throw new Error('File mẫu cần đủ 15 tiêu đề theo thứ tự, ví dụ “### Mẫu 1 — Tên mẫu”.');
  if (templates.some(template => !template.voice)) throw new Error('Mỗi mẫu cần có dòng “Lời thoại gốc” và câu mẫu trong dấu ngoặc kép.');
  return templates;
}

function checkGuide(value) {
  for (const [key, maximum] of [['instructions', 20000], ['master', 200000], ['templateFile', 200000]]) {
    if (typeof value?.[key] !== 'string' || !value[key].trim() || value[key].length > maximum) throw new Error('Hướng dẫn và hai tài liệu nguồn cần có nội dung trong giới hạn của ô nhập.');
  }
  const { instructions, master, templateFile } = value;
  const templates = readSalesTemplates(templateFile);
  const referenceLock = master.match(/["“](Sử dụng ảnh sản phẩm tham chiếu[^"”]+)["”]/u)?.[1];
  if (!referenceLock) throw new Error('Master cần có đoạn khóa ảnh tham chiếu nguyên văn trong dấu ngoặc kép.');
  priceVoice(master, templateFile, 10000);
  featureVoice(master, templateFile);
  return { instructions, master, templateFile, templates, referenceLock };
}

async function saveJSON(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } finally { await rm(temporary, { force: true }); }
}

const kolImageIdPattern = /^(?:legacy|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function validateSalesKolImageId(id) {
  if (id === undefined || id === null) return id;
  if (typeof id === 'string' && kolImageIdPattern.test(id)) return id;
  throw new Error('Chọn một ảnh KOL trong thư viện.');
}

async function readKolJSON(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export class SalesKolImages {
  constructor(directory) {
    this.root = path.join(directory, '.data', 'kol-review-images');
    this.legacyFile = path.join(directory, '.data', 'kol-review-image.json');
  }

  async list() {
    const files = await readdir(this.root).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const records = await Promise.all(files.filter(file => file.endsWith('.json') && kolImageIdPattern.test(file.slice(0, -5)))
      .map(file => readKolJSON(path.join(this.root, file))));
    const images = records.filter(Boolean).sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const legacy = await readKolJSON(this.legacyFile);
    if (legacy) images.unshift({ id: 'legacy', name: legacy.name });
    return images.map(({ id, name }) => ({ id, name }));
  }

  async get(id) {
    if (id === undefined) id = (await this.list())[0]?.id;
    if (!validateSalesKolImageId(id)) return null;
    if (id === 'legacy') {
      const image = await readKolJSON(this.legacyFile);
      if (image) return { ...image, id };
    } else {
      const image = await readKolJSON(path.join(this.root, id + '.json'));
      if (image) {
        const bytes = await readFile(path.join(this.root, id)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (bytes) return { id, name: image.name, dataUrl: `data:${image.mime};base64,${bytes.toString('base64')}` };
      }
    }
    throw Object.assign(new Error('Ảnh KOL đã được gỡ khỏi thư viện. Hãy chọn lại ảnh.'), { code: 'ENOENT' });
  }

  async save(input) {
    const [{ bytes, file }] = decodeMessageImages([input]);
    const { id, name, mime } = file;
    const filename = path.join(this.root, id);
    await mkdir(this.root, { recursive: true });
    await writeFile(filename, bytes, { flag: 'wx', mode: 0o600 });
    try { await saveJSON(filename + '.json', { id, name, mime, createdAt: new Date().toISOString() }); }
    catch (error) { await rm(filename, { force: true }).catch(() => {}); throw error; }
    return { id, name };
  }

  async remove(id) {
    if (!validateSalesKolImageId(id)) throw new Error('Chọn ảnh KOL cần gỡ.');
    if (id === 'legacy') return rm(this.legacyFile, { force: true });
    const filename = path.join(this.root, id);
    await rm(filename + '.json', { force: true });
    await rm(filename, { force: true });
  }
}

const kolIdentity = 'Giữ nguyên khuôn mặt, tuổi thể hiện, vóc dáng, màu da, kiểu tóc, màu tóc và trang điểm theo ảnh KOL tham chiếu.';
const kolOutfit = 'Chọn trang phục KOL phù hợp với ngành hàng, cách sử dụng sản phẩm và bối cảnh đã chọn. Trang phục gọn gàng, tự nhiên, giữ sản phẩm nổi bật. Ví dụ đồ thể thao khi giới thiệu dụng cụ tập, áo gọn và tạp dề khi thao tác với dụng cụ bếp, đồ bảo hộ phù hợp khi vào khu sản xuất cần bảo hộ. Nếu có nền Tết, thể hiện Tết qua phần trang trí bối cảnh.';
export const kolOutfitGuidance = `\nTRANG PHỤC PROMPT ẢNH 1: ${kolOutfit} Ghi rõ kiểu trang phục và màu phù hợp vào prompt ảnh 1. Áp dụng quy tắc này cho mọi mục mô tả trang phục, ưu tiên hơn tài liệu nguồn và prompt cũ.`;

function kolBackground({ background, tet }) {
  const factory = background === 'factory';
  const scene = factory
    ? 'KOL đứng bên trong xưởng sản xuất của chính loại sản phẩm đang cầm, tại lối đi hoặc khu vực giới thiệu cạnh chuyền. Lấy ảnh và mô tả sản phẩm làm căn cứ chọn công đoạn, vật liệu và máy móc. Trong cùng khung hình, ở trung hoặc hậu cảnh phải thấy rõ công nhân đang trực tiếp làm ra sản phẩm hoặc dây chuyền đang vận hành với sản phẩm đó. Bố cục có chiều sâu và cho thấy KOL đang đứng ngay tại khu sản xuất, tránh biến xưởng thành kho chứa hàng, showroom hay phông trang trí. Khuôn mặt và sản phẩm trên tay KOL vẫn rõ.'
    : 'KOL đứng trong gian hàng livestream hoặc không gian trưng bày chuyên nghiệp, chọn nội thất, đạo cụ và ánh sáng phù hợp với chính loại sản phẩm như hướng dẫn hiện tại.';
  const decoration = tet
    ? `Giữ nguyên không gian này và bổ sung hoa mai hoặc đào, đèn lồng và điểm nhấn đỏ vàng ở trung hoặc hậu cảnh. ${factory ? 'Đặt đồ trang trí bên lối đi, trên cột hoặc gần cửa, chừa tầm nhìn vào công nhân và dây chuyền.' : 'Đặt trang trí sau KOL, chừa tầm nhìn vào người và sản phẩm.'}`
    : 'Dùng cách bài trí thường ngày của không gian này, không thêm trang trí Tết.';
  return `${scene} ${decoration}`;
}

export function kolBackgroundGuidance(product) {
  return `\nNỀN ĐÃ CHỌN CHO PROMPT ẢNH 1: ${kolBackground(product)} Viết bối cảnh này cụ thể trong các mục A, C, E, F của ảnh KOL. Lựa chọn này được ưu tiên khi quy tắc về nền hoặc nhận diện Tết trong tài liệu nguồn hay mô tả sản phẩm khác với nó. Sáu cảnh trám dùng bối cảnh riêng theo công dụng sản phẩm.`;
}

export function withKolBackground(prompt, product) {
  return `${prompt}\n\nBối cảnh KOL đã chọn: ${kolBackground(product)}`;
}

export function withKolAppearance(scene, image) {
  const references = image ? [...scene.references, image.dataUrl] : scene.references;
  const identity = image ? `\n\nẢNH ${references.length} (ảnh tham chiếu cuối cùng) là ảnh KOL: ${kolIdentity}` : '';
  const prompt = `${scene.prompt}${identity}\n\nTrang phục KOL: ${kolOutfit}`;
  return { ...scene, prompt, references };
}

export class SalesGuide {
  constructor(directory, bots) {
    this.file = path.join(directory, '.data', 'tiktok-sales-guide.json');
    this.bots = bots;
  }

  async get() {
    try { return checkGuide(JSON.parse(await readFile(this.file, 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const entry = (await this.bots.list()).find(bot => bot.name.trim().toLocaleLowerCase('vi') === 'kịch bản bán hàng');
    if (entry) {
      const bot = await this.bots.get(entry.id);
      const master = bot.files.find(file => file.name === masterName);
      const templates = bot.files.find(file => file.name === templatesName);
      if (master && templates) {
        const [masterFile, templateFile] = await Promise.all([this.bots.file(bot.id, master.id), this.bots.file(bot.id, templates.id)]);
        return checkGuide({ instructions: bot.instructions, master: masterFile.bytes.toString('utf8'), templateFile: templateFile.bytes.toString('utf8') });
      }
    }
    return { instructions: '', master: '', templateFile: '', templates: [], referenceLock: '' };
  }

  async save(input) {
    const guide = checkGuide(input);
    const { instructions, master, templateFile } = guide;
    await saveJSON(this.file, { instructions, master, templateFile });
    return guide;
  }
}

export function validateSalesVideo(value, catalog) {
  const model = catalog.video.models.find(item => item.aliases.includes(value?.model) && item.ref_cap >= 3);
  if (!model) throw new Error('Chọn model video hỗ trợ ít nhất 3 ảnh tham chiếu.');
  if (!RATIOS.includes(value.aspect) || value.aspect === 'auto' || !catalog.video.aspects.some(item => item.ratio === value.aspect)) throw new Error('Tỷ lệ chưa được hỗ trợ cho cả ảnh và video.');
  if (!Number.isInteger(value.duration) || !model.durations.includes(value.duration)) throw new Error('Thời lượng chưa được model đã chọn hỗ trợ.');
  if (!(value.resolution === 'auto' || (/^omni/i.test(value.model) && ['360p', '720p'].includes(value.resolution)))) throw new Error('Độ phân giải chưa được model đã chọn hỗ trợ.');
  if (typeof value.accountId !== 'string') throw new Error('Chọn tài khoản Google Flow.');
  return { model: value.model, aspect: value.aspect, duration: value.duration, resolution: value.resolution, accountId: value.accountId };
}

function formatPriceNumber(amount, withUnit) {
  if (amount < 1000) return `${amount} đồng`;
  if (amount >= 1_000_000) {
    const millions = Math.floor(amount / 1_000_000);
    const remainderThousands = Math.floor((amount % 1_000_000) / 1000);
    if (!remainderThousands) return `${millions} triệu`;
    if (remainderThousands % 100 === 0) return `${millions} triệu ${remainderThousands / 100}`;
    return `${millions} triệu ${remainderThousands}`;
  }
  if (withUnit && amount < 100_000 && amount % 1000 === 500) {
    return `${Math.floor(amount / 1000)} nghìn rưỡi`;
  }
  const thousands = amount / 1000;
  const number = Number.isInteger(thousands) ? String(thousands) : String(Number(thousands.toFixed(2)));
  return withUnit ? `${number} nghìn` : number;
}

export function priceVoice(master, templateFile, price) {
  const voice = `${master}\n${templateFile}`.match(/^>\s*(Giá không phải \{GIÁ_1\}[^\r\n]+)$/mu)?.[1];
  if (!voice || new Set([...voice.matchAll(/\{GIÁ_([1-5])\}/gu)].map(match => match[1])).size !== 5) throw new Error('Tài liệu thiếu câu thoại giá chứa đủ năm biến GIÁ_1 đến GIÁ_5.');
  const scale = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(price, 1))) - 5);
  const amounts = new Array(5);
  amounts[4] = price;
  for (let i = 3; i >= 0; i--) {
    const prev = amounts[i + 1];
    const step = (prev < 100_000 * scale ? 10_000 : 100_000) * scale;
    amounts[i] = (Math.floor(prev / step) + 1) * step;
  }
  return voice.replace(/\{GIÁ_([1-5])\}/gu, (_, index) => {
    const slot = Number(index);
    return formatPriceNumber(amounts[slot - 1], [2, 4, 5].includes(slot));
  });
}

const productPriceVoice = ({ source, price }) => priceVoice(source.master, source.templateFile, price);
const quotedDialogue = /[“"]([^”"\r\n]+)[”"]/u;
const dialogueSlotPattern = /\[[^\]]+\]|\{[^}]+\}/gu;
const videoOneWordLimit = 50;
const videoOneExtendedWordLimits = new Map([[3, 55], [9, 55]]);

export function getVideoOneWordLimit(templateIndex) {
  return videoOneExtendedWordLimits.get(Number(templateIndex)) ?? videoOneWordLimit;
}
const kolDelivery = 'CÁCH NÓI CỦA KOL: KOL trong ảnh 1 nói tiếng Việt như đang review sản phẩm trực tiếp với người xem. Giọng nữ sáng, tông trung hơi cao, thân thiện, có độ lên xuống tự nhiên như khi trò chuyện. Nói theo cụm ý, nhấn nhẹ vào lợi ích chính và ngắt hơi ngắn giữa các cụm. Ở cảnh trám, tiếp tục bằng đúng chất giọng và nhịp nói của KOL.';

const videoDefaultVoiceLine = 'KOL nói một lần bằng tiếng Việt với giọng nữ sáng, tự nhiên.';
const videoReviewVoiceLine = 'KOL nói một lần bằng tiếng Việt với giọng review nữ sáng, tự nhiên, gần gũi.';
const videoDefaultDelivery = 'Nói rõ theo cụm ý và ngắt hơi ngắn.';
const videoReviewDelivery = 'Nói theo nhịp review tự nhiên, rõ theo cụm ý và ngắt hơi ngắn.';

export function withSalesVideoVoice(prompt, index, product) {
  if (!prompt.startsWith('### 1. ')) {
    if (index === 3) {
      return prompt.replace(
        `${videoDefaultVoiceLine} ${videoDefaultDelivery}`,
        `${videoReviewVoiceLine} ${videoReviewDelivery}`
      );
    }
    if (index !== 2) return prompt;
    const section = salesVoiceSection(prompt);
    return section ? prompt.replace(section, `Lời thoại: “${productPriceVoice(product)}”`) : prompt;
  }
  return prompt.replace(/^### 5\.[ \t][\s\S]*?(?=^### 6\.[ \t])/gm, section => {
    let dialogue = section.replace(/^CÁCH NÓI CỦA KOL:[^\r\n]*\r?\n?/gm, '').trimEnd();
    if (index === 2) {
      const spokenPrice = productPriceVoice(product);
      dialogue = dialogue.replace(quotedDialogue, (quoted, voice) => quoted.replace(voice, spokenPrice));
    }
    return `${dialogue}\n${kolDelivery}\n\n`;
  });
}

function featureVoice(master, templateFile) {
  const voice = `${master}\n${templateFile}`.match(/^>\s*(\{TÍNH_NĂNG_1\}[^\r\n]+)$/mu)?.[1];
  if (!voice || [...voice.matchAll(/\{[^}]+\}/g)].length !== 6) throw new Error('Tài liệu thiếu câu thoại tính năng chứa sáu ô biến.');
  return voice;
}

function featureDialogueGuidance(duration) {
  const target = Math.round(duration * 4.5);
  return `Video 3 giữ nguyên mẫu gồm năm tính năng hoặc đặc điểm khác nhau và một công dụng hoặc đối tượng sử dụng, cùng dấu câu và các từ “Thêm”, “dùng cho”. Nhắm khoảng ${target} tiếng cho clip ${duration} giây. Ước lượng theo cách KOL đọc thành tiếng, kể cả số, đơn vị và chữ viết tắt. Mỗi ý là một cụm đủ nghĩa. Lược các ý lặp, lời đệm và tính từ chung chung trước. Dựa vào mô tả sản phẩm và chi tiết thật sự nhìn thấy trong ảnh. Khi dữ kiện ít, ưu tiên câu tự nhiên và có căn cứ. Không bịa công dụng, thêm hook, CTA hay lời kết để kéo dài câu.`;
}

const productReferenceGuidance = 'Người dùng có thể gửi tối đa 7 ảnh sản phẩm. Đối chiếu kỹ góc chụp, vật liệu, màu sắc, cấu tạo, kích thước và thao tác trong các ảnh với mô tả; khi có nhiều biến thể, chỉ bám đúng biến thể được mô tả. Trong mục B của mỗi prompt, viết “Ảnh tham chiếu bắt buộc: ẢNH 3 và ẢNH 2.” theo đúng số ảnh sản phẩm cần cho cảnh. Kết thúc danh sách bằng dấu chấm rồi mới mô tả vai trò. Chỉ gọi ảnh theo số gốc đã liệt kê trong mục B ở tất cả các mục A–F. Gọi ảnh KOL là “ảnh KOL tham chiếu”. Viết mỗi prompt cô đọng, giàu tín hiệu thị giác (khoảng 1.200–2.200 ký tự), tập trung trực tiếp vào ảnh tĩnh cần tạo; KHÔNG viết câu giải thích mục đích video AI (như “để sau này quay/lia camera/làm video AI”), chỉ cần đặt bố cục thoáng và chừa khoảng không biên khung hợp lý. Với ảnh trám 2, 3, 5, 6 và 7 (đặc biệt cảnh 3 Sử dụng thực tế và cảnh 5 Ứng dụng khác), ưu tiên góc trung cận để chính sản phẩm là tâm điểm nổi bật (chiếm khoảng 25–35% vùng trọng tâm khung hình), hạn chế đạo cụ phụ hoặc màu nền quá rực lấn át sản phẩm. Sáu cảnh trám phải có ánh sáng có hướng, rim light mảnh tách khối và độ bóng/phản chiếu tự nhiên trên chất liệu, đồng thời tách lớp tiền cảnh–trung cảnh–hậu cảnh có chiều sâu và bokeh dịu (tránh tường phẳng lì hoặc ánh sáng phẳng đều, nhất là cảnh 2 Trưng bày). Tuyệt đối không vẽ VFX đồ họa giả (tia sáng, hạt lấp lánh, hào quang neon, khói lửa giả) vào ảnh tĩnh.';
const fullProductCloseUpGuidance = '\n\nPROMPT ẢNH 4 — CẬN CẢNH TOÀN BỘ SẢN PHẨM. Quy tắc này áp dụng cả khi viết mới và viết lại, ưu tiên hơn chỉ dẫn macro một bộ phận trong Master hoặc prompt cũ. Trong B, ưu tiên ảnh nguồn thấy trọn đúng biến thể và tương ứng với góc chụp để khóa hình dáng, tỷ lệ và cấu tạo. Chỉ bổ sung ảnh chi tiết của cùng biến thể khi cần. Nếu thiếu ảnh thấy trọn ở góc mong muốn, chọn góc có căn cứ rõ nhất từ ảnh nguồn và tránh tự dựng mặt khuất hay chi tiết chưa xác nhận. Trong D, ghi rõ góc cận lấy trọn sản phẩm, chừa biên nhỏ quanh toàn bộ đường viền, giữ tổng thể và các chi tiết nhận diện sắc nét. Không cắt bộ phận ở mép khung, làm mờ mất cấu tạo hoặc để tay, đạo cụ che chi tiết quan trọng. Các mục A–F phải nhất quán với bố cục này.';

const videoShotImages = [1, 2, 1, 3];
const videoShotBoundaries = [0, 2, 5, 7, 10];
const legacyVideoLocks = [
  'Giữ nguyên kiểu dáng, kích thước tương đối, màu và số lượng bộ phận theo ảnh của từng cảnh. Khi mô tả khác ảnh đã gán, bám ảnh.',
  'Mỗi shot dùng đúng ảnh được gán. Giữ nguyên sản phẩm trong ảnh tham chiếu của shot.'
];
const videoLook = 'Phong cách TVC thương mại cao cấp, chân thực.';
const legacyVideoLook = `${videoLook} Máy quay mượt và có chiều sâu. Cảnh trám dùng 1–2 hiệu ứng ánh sáng tinh tế trong từng shot, giữ màu thật và để chi tiết sản phẩm luôn rõ. Giữ chuyển động vật lý tự nhiên theo ảnh.`;
const videoShotLock = 'giữ nguyên sản phẩm theo ảnh.';
const videoShotOpenings = [
  {
    start: 'Mở video bằng đúng ẢNH 1 làm khung đầu.',
    shortStart: `Mở video bằng đúng ẢNH 1 làm khung đầu, ${videoShotLock}`,
    legacyPreservation: 'Giữ nguyên bố cục, vị trí các vật thể và cách KOL tương tác với sản phẩm theo ảnh. Giữ nguyên sản phẩm suốt shot.'
  },
  {
    start: 'Cắt thẳng sang đúng ẢNH 2 làm khung đầu.',
    shortStart: `Cắt thẳng sang đúng ẢNH 2 làm khung đầu, ${videoShotLock}`,
    legacyPreservation: 'Giữ nguyên góc nhìn ở khung đầu và vị trí tiếp xúc của sản phẩm theo ảnh. Giữ nguyên hình dáng và tỷ lệ của sản phẩm khi chuyển động.'
  },
  {
    start: 'Cắt thẳng về đúng ẢNH 1 làm khung đầu.',
    shortStart: `Cắt thẳng về đúng ẢNH 1 làm khung đầu, ${videoShotLock}`,
    legacyPreservation: 'Trở lại đúng bố cục, sản phẩm và vị trí các vật thể quanh KOL theo ảnh. Giữ đúng cách tương tác và tỷ lệ sản phẩm khi KOL nói tiếp.'
  },
  {
    start: 'Cắt thẳng sang đúng ẢNH 3 làm khung đầu.',
    shortStart: `Cắt thẳng sang đúng ẢNH 3 làm khung đầu, ${videoShotLock}`,
    legacyPreservation: 'Giữ nguyên trạng thái sử dụng hoặc trưng bày của sản phẩm theo khung đầu. Giữ đúng tỷ lệ và cấu trúc theo ảnh đến hết shot.'
  }
];
const videoAudio = 'Chỉ nghe lời thoại. Không nhạc nền, âm thanh nền, tiếng môi trường hoặc hiệu ứng âm thanh (SFX).';
const legacyNaturalLightDirection = 'VFX — Dùng hướng sáng và phản chiếu có sẵn trong ảnh.';
const defaultCutawayCinematography = {
  2: {
    camera: 'Trượt chéo êm trong góc đang thấy, tiến mượt rồi hãm êm, giữ nét sắc sảo trên toàn bộ sản phẩm ở tâm khung và giữ hình một nhịp.',
    vfx: [
      'Light sweep mềm lướt qua bề mặt sản phẩm theo cú máy tiến vào, nổi khối sáng rõ rồi tan dần.',
      'Ánh phản sáng tự nhiên dịu nhẹ bừng lên trên bề mặt sản phẩm lúc dừng nét rồi tắt êm.'
    ]
  },
  4: {
    camera: 'Bám nhẹ theo thao tác gắn với sản phẩm, giữ trọn sản phẩm sắc nét ở tâm khung rồi dừng hình một nhịp.',
    vfx: [
      'Rim light điện ảnh tách viền sản phẩm khỏi nền, sáng rõ theo chuyển động máy rồi dịu xuống lúc dừng nét.',
      'Một điểm glint mảnh lóe nhẹ trên bề mặt phản sáng của sản phẩm khi máy dừng rồi tan dần.'
    ]
  }
};

function cutawayDirection({ camera, vfx }, defaults = []) {
  const effects = [...vfx, ...defaults.slice(0, 2 - vfx.length)];
  return `Cinematography — ${camera.trim()} VFX — ${effects.map(effect => effect.trim()).join(' ')}`;
}

export function withSalesVideoTimecodes(prompt, duration) {
  if (!Number.isInteger(duration) || duration < 1 || !prompt.includes('Cắt thẳng theo thứ tự:')) return prompt;
  const shotPrefix = /^([1-4])\. (?:\[(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)s\] )?(?=ẢNH [1-3](?: \(KOL\))?\.)/gm;
  const shots = [...prompt.matchAll(shotPrefix)];
  if (shots.map(shot => shot[1]).join('') !== '1234') return prompt;
  if (Number(shots[3][3]) === duration && shots.every(([, , start, end], index) =>
    Number(start) === (index ? Number(shots[index - 1][3]) : 0) && Number(end) > Number(start))) return prompt;

  const boundaries = videoShotBoundaries.map(second => second * duration / 10);
  return prompt.replace(shotPrefix, (_, shot) => `${shot}. [${boundaries[shot - 1]}-${boundaries[shot]}s] `);
}

export function formatSalesVideoPrompt(prompt, duration, savedScript) {
  const timed = withSalesVideoTimecodes(prompt, duration);
  const needsLook = legacyVideoLocks.some(lock => timed.startsWith(lock));
  if (!timed.includes('Cắt thẳng theo thứ tự:') || (!needsLook && !timed.startsWith(videoLook))) return timed;
  const referenceOnly = timed.replace(legacyVideoLook, videoLook).split('\n')
    .filter(line => !legacyVideoLocks.includes(line.trimEnd()) && !line.startsWith('Chi tiết cần giữ — '))
    .join('\n').trimStart();
  const restored = referenceOnly.replace(/^(([1-4])\. (?:\[[^\]\r\n]+\] )?ẢNH [1-3](?: \(KOL\))?\.)[ \t]+([^\r\n]*)/gm, (_, prefix, shot, direction) => {
    const opening = videoShotOpenings[shot - 1];
    const afterOpening = direction.startsWith(opening.shortStart)
      ? direction.slice(opening.shortStart.length).trimStart()
      : direction.startsWith(opening.start)
        ? direction.slice(opening.start.length).trimStart()
        : direction;
    const oldShotLock = `Giữ nguyên đúng sản phẩm có trong ẢNH ${videoShotImages[shot - 1]}, không thay đổi bất kỳ chi tiết nào của sản phẩm trong suốt shot.`;
    const redundant = [oldShotLock, 'Giữ nguyên sản phẩm theo ảnh.', savedScript?.preservation?.[shot - 1], opening.legacyPreservation].find(value =>
      typeof value === 'string' && value.trim() && (afterOpening === value.trim() || afterOpening.startsWith(`${value.trim()} `)));
    const action = redundant ? afterOpening.slice(redundant.trim().length).trimStart() : afterOpening;
    const anchored = `${opening.shortStart}${action ? ` ${action}` : ''}`;
    const cutaway = defaultCutawayCinematography[shot];
    if (!cutaway) return `${prefix} ${anchored}`;
    if (anchored.trimEnd().endsWith(legacyNaturalLightDirection)) {
      return `${prefix} ${anchored.trimEnd().slice(0, -legacyNaturalLightDirection.length)}VFX — ${cutaway.vfx.join(' ')}`;
    }
    if (anchored.includes('Cinematography — ') && anchored.includes('VFX — ')) {
      const savedEffects = savedScript?.cinematography?.[shot / 2 - 1]?.vfx;
      // Preserve edited directions and upgrade only the matching single effect from the saved script.
      if (shortLines(savedEffects, 1, 140) && anchored.endsWith(`VFX — ${savedEffects[0].trim()}`)) {
        return `${prefix} ${anchored} ${cutaway.vfx[0]}`;
      }
      return `${prefix} ${anchored}`;
    }
    return `${prefix} ${anchored} ${cutawayDirection(cutaway)}`;
  });
  let withAudio = restored.replace(/^(KOL nói một lần [^\r\n]*?)Chỉ có lời nói[.,] [gG]iữ/m, `$1${videoAudio} Giữ`);
  withAudio = withAudio.replace(/^Khóa kích thước:[^\r\n]*Giữ nguyên tỷ lệ sản phẩm với bàn tay[^\r\n]*$/gmu, videoScaleLine);
  if (!/^Khóa (?:tỷ lệ|kích thước)(?: & sản phẩm)?:/mu.test(withAudio)) {
    if (/\n\nKOL nói một lần /u.test(withAudio)) {
      withAudio = withAudio.replace(/\n\n(?=KOL nói một lần )/u, `\n\n${videoScaleLine}\n\n`);
    } else {
      withAudio = `${withAudio.trimEnd()}\n\n${videoScaleLine}`;
    }
  }
  return needsLook ? `${videoLook}\n\n${withAudio}` : withAudio;
}

export function refreshSavedSalesVideoPrompts(product) {
  let oldItems = [];
  if (typeof product.rawVideoScript === 'string') {
    try {
      const items = readSalesVideoItems(product.rawVideoScript);
      if (Array.isArray(items)) oldItems = items;
    } catch {}
  }
  for (const video of product.videos ?? []) {
    const savedScript = oldItems.find(item => item?.index === video.index);
    video.prompt = formatSalesVideoPrompt(withSalesVideoVoice(video.prompt, video.index, product), product.settings.duration, savedScript);
  }
}

function videoOneBudget(template) {
  const wordLimit = getVideoOneWordLimit(template.index);
  const slots = template.voice.match(dialogueSlotPattern) ?? [];
  const fixedWords = template.voice.replace(dialogueSlotPattern, 'BIEN').trim().split(/\s+/u).length - slots.length;
  return { wordLimit, slotCount: slots.length, fixedWords, remainingWords: wordLimit - fixedWords };
}

function exactVideoOneLength(product) {
  return Number(product.template.index) === 15 && product.settings.duration === 10;
}

function salesVideoPayload(product, refs) {
  const { source, settings, template } = product;
  const { wordLimit, slotCount, fixedWords, remainingWords } = videoOneBudget(template);
  if (remainingWords < slotCount) throw new Error(`Mẫu thoại Video 1 vượt ngân sách ${wordLimit} từ sau khi điền biến.`);
  const exact = exactVideoOneLength(product);
  const slotGuidance = slotCount
    ? `Mẫu có ${fixedWords} từ cố định. Điền tổng ${exact ? 'đúng' : 'tối đa'} ${remainingWords} từ vào các ô biến. Dùng tên sản phẩm đầy đủ và công dụng có căn cứ.${exact ? ' Viết rõ từng tiếng cách nhau bằng khoảng trắng, ví dụ “bật tắt”.' : ''}`
    : 'Dùng slots rỗng cho mẫu đã đầy đủ lời thoại.';
  return {
    model: BOT_MODEL, reasoning: { effort: 'low' }, store: false, stream: true,
    instructions: `Soạn ba kịch bản TVC bằng tiếng Việt cho Google Flow Ingredients từ 7 ảnh kết quả đính kèm. Chỉ trả JSON thuần với khóa videoPrompts, gồm đúng ba mục index 1–3. Mỗi mục có cinematography dạng [{"action":"…","camera":"…","vfx":["…"]},{"action":"…","camera":"…","vfx":["…"]}]. Thêm trường slots dạng ["…"] cho Video 1, và trường dialogue dạng chuỗi cho Video 2 và 3.
- Bốn shot luôn lần lượt là KOL (ẢNH 1), cảnh trám (ẢNH 2), KOL (ẢNH 1), cảnh trám (ẢNH 3). Ứng dụng tự viết chuyển động của KOL và câu mở bằng đúng ảnh. Chỉ viết hai cảnh trám trong cinematography. Mục đầu dùng đúng ẢNH 2 của video cho shot 2. Mục sau dùng đúng ẢNH 3 của video cho shot 4.
- Mỗi action tối đa 160 ký tự. Chỉ gọi chung là “sản phẩm” hoặc “các sản phẩm” kèm số lượng đúng với ảnh (ví dụ: “ba sản phẩm trên mặt bàn giữ nguyên vị trí”, “bàn tay giữ sản phẩm thao tác nhẹ nhàng như trong ảnh”); tuyệt đối không mô tả hình dáng, màu sắc từng phần hay gọi tên bộ phận cấu tạo của sản phẩm trong shot. Giữ nguyên tương tác bàn tay/bối cảnh có sẵn trong ảnh và chỉ ghi chuyển động tự nhiên tiếp nối từ khung đầu; với cảnh tĩnh, ghi sản phẩm đứng yên đúng vị trí và tạo nhịp bằng máy quay cùng ánh sáng. Tránh dẫn về cảnh KOL hay mô tả ngoại hình dài dòng.
- Mỗi shot phải giữ chính sản phẩm làm tâm điểm; CẤM chuyển nét hoặc lia máy rời bỏ sản phẩm sang bàn tay hay đạo cụ phụ (như đĩa, trái cây). Camera tối đa 260 ký tự. Mô tả cú máy TVC mượt mà bằng hướng, tốc độ, độ sâu chuyển nét (chuyển nét dịu từ tiền cảnh vào toàn bộ sản phẩm hoặc giữ nét sắc sảo trên tổng thể sản phẩm) rồi hãm êm, dừng giữ hình một nhịp. Không chốt nét vào bộ phận riêng lẻ; tránh đổi góc mạnh, lộ mặt khuất và cắt thêm cảnh.
- Shot 2 dùng cú tiến chéo êm hoặc trượt ngang mượt vào tổng thể sản phẩm rồi hãm êm, giữ nét sắc sảo trên toàn bộ sản phẩm ở tâm khung và dừng giữ hình một nhịp. Shot 4 dùng hướng máy khác shot 2, bám theo nhịp chuyển động gắn với sản phẩm hoặc lướt ngang êm giữ trọn sản phẩm sắc nét ở tâm khung rồi dừng hình một nhịp.
- Viết 2 VFX ánh sáng điện ảnh khác nhau cho mỗi shot trám, tối đa 140 ký tự mỗi hiệu ứng. Mỗi VFX phải có diễn biến nhìn thấy rõ sau khung đầu, gắn với cú máy, lấy nét hoặc thao tác để cảnh quay nổi khối cao cấp. Shot 2 dùng light sweep mềm trượt qua tổng thể bề mặt sản phẩm theo cú máy, kèm điểm nhấn phản sáng dịu xuất hiện rồi tắt êm. Shot 4 dùng biến đổi rim light tách viền, độ sáng hoặc ánh phản chiếu theo thao tác, kèm điểm glint mảnh ngắn khi máy dừng nét. Chỉ mô tả hiệu ứng lên bề mặt, đường viền hoặc tổng thể sản phẩm theo từng nhịp của shot (không gọi tên bộ phận cấu tạo). Dùng nguồn sáng tự nhiên phù hợp với ảnh, giữ màu thật và chi tiết nhãn; tránh vạch trắng cứng, viền neon, đồ họa phủ lên sản phẩm và hiệu ứng chuyển cảnh. Ứng dụng tự ghi timecode, cắt thẳng và cách phát lời thoại.
- Video 1 trả nội dung của ${slotCount} ô biến theo thứ tự trong slots. Ứng dụng ghép vào nguyên văn mẫu. Toàn câu ${exact ? 'đúng' : 'tối đa'} ${wordLimit} từ đếm theo khoảng trắng, vừa nhịp đọc nhanh và rõ trong ${settings.duration} giây. ${slotGuidance} Video 2 để dialogue rỗng vì ứng dụng đã có câu thoại giá. ${featureDialogueGuidance(settings.duration)} Mỗi ô biến hoặc lời thoại là một dòng, không bọc thêm ngoặc kép.
- Xuất đúng các trường trên, không chèn tiêu đề, thông số, mốc giây hay phần giải thích.`,
    input: [{ role: 'user', content: [
      { type: 'input_text', text: `Sản phẩm: ${product.name}\nMô tả: ${product.description}\nThời lượng: ${settings.duration} giây mỗi video.\nẢnh kết quả đính kèm theo thứ tự 1–7. Video 1 dùng ảnh ${videoReferences[0].join(', ')}. Video 2 dùng ảnh ${videoReferences[1].join(', ')}. Video 3 dùng ảnh ${videoReferences[2].join(', ')}. Đánh số lại từ 1 đến 3 trong từng video.` },
      { type: 'input_text', text: `Mẫu thoại Video 1: ${template.voice}\nMẫu thoại Video 3: ${featureVoice(source.master, source.templateFile)}` },
      ...refs.map(image_url => ({ type: 'input_image', image_url }))
    ] }]
  };
}

export function salesPayload(product, refs, stage, revisions) {
  if (stage === 'video') return salesVideoPayload(product, refs);
  const { source, settings, price } = product;
  const instructions = revisions
    ? 'Viết lại prompt ảnh theo từng yêu cầu chỉnh sửa của người dùng. Chỉ trả JSON thuần {"imagePrompts":[{"index":1,"prompt":"Prompt ảnh đã viết lại"}]}. Trả đúng các số thứ tự cần chỉnh theo thứ tự được gửi. Áp dụng yêu cầu vào các mục liên quan trong prompt, giữ cấu trúc A–F, tỷ lệ khung hình và khóa ảnh tham chiếu nguyên văn trong mục B. Nếu yêu cầu đổi nền KOL, cập nhật cả đoạn “Bối cảnh KOL đã chọn” cho khớp nền mới. Với ảnh trám 2–7, bỏ chỉ dẫn trong prompt cũ về việc chuẩn bị cú máy hoặc hành động kế tiếp của video. Giữ các chi tiết ngoài phạm vi chỉnh sửa và giữ đúng sản phẩm gốc. Chỉ viết prompt ảnh.'
    : `LUỒNG TỰ ĐỘNG, LƯỢT 1. Chỉ soạn 7 prompt ảnh theo Master. Trả JSON thuần {"productScale":"Kết luận về kích thước và căn cứ","imagePrompts":[{"index":1,"title":"Tên cảnh","prompt":"Nội dung đủ A–F"}]} với đúng 7 mục index 1–7. Mỗi prompt độc lập, cô đọng, giữ nguyên khóa ảnh trong B và chỉ ghi đúng các số “Ảnh tham chiếu bắt buộc: ẢNH …” cần thiết cho cảnh đó. Dùng tỷ lệ ${settings.aspect} cho cả 7 ảnh thay cho tỷ lệ mặc định trong tài liệu. Không nhắc tới “video AI” hay chuẩn bị cú máy trong nội dung prompt ảnh; chỉ mô tả bố cục tĩnh có khoảng thoáng, ánh sáng tách khối (rim light nhẹ, highlight vật liệu) và hậu cảnh có chiều sâu bokeh dịu. Giá được giữ cho lượt 2. Danh sách mẫu đã có trong tab, không lặp lại trong JSON.`;
  const scaleTask = revisions
    ? 'Giữ nguyên kết luận kích thước đã lưu và ràng buộc tỷ lệ sản phẩm với bàn tay.'
    : 'Trước khi viết 7 prompt, điền productScale bằng một kết luận ngắn tối đa 500 ký tự, nêu ảnh nguồn làm căn cứ, tương quan với bàn tay và cách cầm phù hợp. Không cần ghi số cm nếu mô tả trực quan đã đủ. Dùng đúng kết luận này trong cả 7 cảnh. Với cảnh có người cầm, nêu rõ các mốc tương quan tay và sản phẩm trong mô tả bố cục.';
  const scale = revisions && product.productScale ? `\nKết luận kích thước đã lưu từ lượt ảnh: ${product.productScale}` : '';
  const background = revisions ? '' : kolBackgroundGuidance(product);
  const kolGuidance = product.kolReference
    ? `\nChỉ PROMPT ẢNH 1 dùng ảnh KOL tham chiếu. Quy tắc này thay thế chỉ dẫn thiết kế ngoại hình KOL trong Master cho ảnh 1. Gọi nhân vật là “KOL trong ảnh KOL tham chiếu”. Không mô tả hay suy đoán đặc điểm nhận diện. ${kolIdentity} Vẫn mô tả hành động cầm sản phẩm, bố cục, ánh sáng và bối cảnh theo yêu cầu của cảnh. Ảnh 2–7 là các cảnh trám. Nếu cảnh cần có người, mô tả nhân vật theo hướng dẫn cũ của Master. Ứng dụng chỉ đính kèm ảnh KOL cho ảnh 1, giữ nguyên thứ tự và cách đánh số các ảnh sản phẩm.` : '';
  const outfit = !revisions || revisions.some(item => item.index === 1) ? kolOutfitGuidance : '';
  const kolFraming = !revisions || revisions.some(item => item.index === 1)
    ? '\nBỐ CỤC & CÁCH CẦM PROMPT ẢNH 1: Lấy khung trung cận vừa tầm từ ngang bụng hoặc mép bàn trưng bày trở lên (không lấy thừa dưới thắt lưng hay khoảng trống cao trên đầu) để cả mặt KOL và sản phẩm đều to, rõ nét. Nếu sản phẩm nhỏ gọn (cỡ nắm tay/lòng bàn tay trở xuống theo productScale), KHÔNG nhón bằng đầu ngón tay hay giơ lệch ra mép ngoài khung; ưu tiên đặt sản phẩm trên lòng bàn tay đỡ mở hướng mặt chính diện hoặc dùng hai tay giữ hai chiếc (nếu là combo) đưa gọn vào vùng trung tâm trước ngực (không che mặt) để lộ trọn cấu tạo sản phẩm.'
    : '';
  const closeUp = !revisions || revisions.some(item => item.index === 4) ? fullProductCloseUpGuidance : '';
  const tail = `\nCó ${refs.length} ảnh nguồn, đánh số từ ẢNH 1 theo thứ tự đính kèm.${product.tet ? '\nTết' : ''}`;
  return {
    model: BOT_MODEL, store: false, stream: true,
    instructions: `${source.instructions}\n\n${instructions}\n\n${productReferenceGuidance}\n\nQUY TẮC KÍCH THƯỚC VẬT LÝ CỦA SẢN PHẨM\n${productScaleRules.join('\n')}\n${scaleTask}${kolGuidance}${background}${outfit}${kolFraming}${closeUp}`,
    input: [{ role: 'user', content: [
      { type: 'input_text', text: `Tài liệu ${masterName}\n${source.master}` },
      { type: 'input_text', text: `Tài liệu ${templatesName}\n${source.templateFile}` },
      ...refs.map(image => ({ type: 'input_image', image_url: image.dataUrl })),
      ...(revisions ? [{ type: 'input_text', text: `Prompt hiện tại và yêu cầu chỉnh sửa từng ảnh:\n${JSON.stringify(revisions)}` }] : []),
      { type: 'input_text', text: `Sản phẩm: ${product.name}\nMô tả: ${product.description}\nGiá bán: ${price}đ${scale}${tail}` }
    ] }]
  };
}

function matchFilledVoice(template, voice) {
  const pattern = template.split(dialogueSlotPattern).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^"“”{}\\[\\]\\r\\n]+?');
  return new RegExp(`^${pattern}$`, 'u').test(voice);
}

function validateSalesVideoVoice(voice, index, product) {
  if (typeof voice !== 'string' || !voice.trim() || /[“”"\r\n]/u.test(voice)) throw new Error(`Prompt video ${index} cần một câu thoại tiếng Việt trên một dòng.`);
  const wordLimit = getVideoOneWordLimit(product.template?.index);
  if (index === 1 && (!matchFilledVoice(product.template.voice, voice) || voice.trim().split(/\s+/).length > wordLimit)) {
    throw new Error(`Prompt video 1 cần giữ nguyên lời mẫu đã chọn và tối đa ${wordLimit} từ.`);
  }
  if (index === 2 && voice !== productPriceVoice(product) && voice !== product.priceVoice) throw new Error('Prompt video 2 cần giữ nguyên câu thoại giá.');
  if (index === 3 && !matchFilledVoice(featureVoice(product.source.master, product.source.templateFile), voice)) throw new Error('Prompt video 3 cần giữ nguyên câu mẫu thoại tính năng.');
}

function salesVoiceSection(prompt) {
  return prompt.startsWith('### 1. ')
    ? prompt.match(/^### 5\.[ \t][\s\S]*?(?=^### 6\.[ \t])/m)?.[0]
    : prompt.match(/^Lời thoại:[ \t]*(?:“[^“”"\r\n]+”|"[^“”"\r\n]+")[ \t]*$/m)?.[0];
}

export function validateSalesVideoPrompt(value, index, product) {
  const prompt = formatSalesVideoPrompt(typeof value === 'string' ? value.trim() : '', product.settings?.duration);
  const voiceSection = salesVoiceSection(prompt);
  const voice = voiceSection?.match(quotedDialogue)?.[1];
  if (!voice || prompt.length > 40000 || prompt.split(voice).length !== 2) throw new Error(`Prompt video ${index} cần ghi nguyên văn lời thoại trong ngoặc kép đúng một lần.`);
  validateSalesVideoVoice(voice, index, product);
  if (prompt.startsWith('### 1. ')) return withSalesVideoVoice(prompt, index, product);
  return index === 2 ? prompt.replace(voiceSection, `Lời thoại: “${productPriceVoice(product)}”`) : prompt;
}

function shortLines(value, count, limit) {
  return Array.isArray(value) && value.length === count && value.every(line =>
    typeof line === 'string' && line.trim() && line.trim().length <= limit && !/[\r\n]/u.test(line));
}

function validCutaway(cutaway, allowLegacy) {
  return shortLines([cutaway?.camera], 1, 260) &&
    (shortLines([cutaway.action], 1, 160) || (allowLegacy && cutaway.action === undefined)) &&
    Array.isArray(cutaway.vfx) &&
    (allowLegacy || cutaway.vfx.length > 0) && cutaway.vfx.length <= 2 &&
    shortLines(cutaway.vfx, cutaway.vfx.length, 140);
}

function readSalesVideoItems(text) {
  const clean = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/iu, '$1');
  return JSON.parse(clean).videoPrompts;
}

export async function completeSalesVideoScript(text, product, ask) {
  try {
    return { text, prompts: parseSalesVideos(text, product) };
  } catch (error) {
    if (error.code !== 'VIDEO_ONE_WORD_COUNT') throw error;
    const items = readSalesVideoItems(text);
    const { remainingWords, slotCount } = videoOneBudget(product.template);
    const replacement = await ask({
      model: BOT_MODEL, reasoning: { effort: 'low' }, store: false, stream: true,
      instructions: `Viết nội dung điền vào lời thoại Video 1. Chỉ trả JSON thuần dạng {"slotWords":[["từ","mẫu"]]}. Mỗi phần tử con ứng với một ô biến của mẫu. Trả đúng ${slotCount} mảng con và đúng ${remainingWords} phần tử từ trên tất cả mảng con. Mỗi chuỗi chứa đúng một từ đếm theo khoảng trắng. Dùng tên và công dụng có căn cứ từ mô tả sản phẩm, nối các từ lại phải thành một cụm tự nhiên trong câu mẫu.`,
      input: [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify({
        template: product.template.voice, name: product.name, description: product.description,
      }) }] }],
    });
    let slotWords;
    try { slotWords = JSON.parse(replacement.trim().replace(/^\x60{3}(?:json)?\s*\n([\s\S]*?)\n\x60{3}\s*$/iu, '$1')).slotWords; }
    catch { throw new Error('Phản hồi sửa ô biến Video 1 chưa đúng định dạng JSON.'); }
    if (!Array.isArray(slotWords) || slotWords.length !== slotCount ||
        !slotWords.every(words => Array.isArray(words) && words.length && words.every(word => typeof word === 'string' && /^\S+$/u.test(word)))) {
      throw new Error('Phản hồi sửa ô biến Video 1 cần tách từng từ thành một phần tử.');
    }
    items[0].slots = slotWords.map(words => words.join(' '));
    const repaired = JSON.stringify({ videoPrompts: items });
    return { text: repaired, prompts: parseSalesVideos(repaired, product) };
  }
}

export function parseSalesVideos(text, product, { allowLegacy = false } = {}) {
  let items;
  try { items = readSalesVideoItems(text); } catch { throw new Error('Kịch bản video chưa đúng định dạng JSON.'); }
  if (!Array.isArray(items) || items.length !== 3) throw new Error('Kịch bản cần đúng 3 prompt video.');
  return items.map((item, position) => {
    const index = position + 1;
    if (item?.index !== index) throw new Error(`Kịch bản video ${index} có số thứ tự không đúng.`);
    const cinema = item.cinematography;
    const hasDirections = Array.isArray(cinema) && cinema.length === 2 && cinema.every(cutaway => validCutaway(cutaway, allowLegacy));
    const useLegacy = allowLegacy && (cinema === undefined || shortLines(cinema, 2, 360));
    if (!hasDirections && !useLegacy) {
      throw new Error(`Kịch bản video ${index} cần hành động, chỉ dẫn camera và 1–2 hiệu ứng cho mỗi cảnh trám.`);
    }
    let voice = index === 2 ? productPriceVoice(product) : typeof item.dialogue === 'string' ? item.dialogue.trim() : '';
    if (index === 1 && (!allowLegacy || item.slots !== undefined)) {
      const template = product.template.voice;
      const fields = template.match(dialogueSlotPattern) ?? [];
      if (!shortLines(item.slots, fields.length, 400)) {
        throw new Error(`Kịch bản video 1 cần điền đủ ${fields.length} ô biến thoại theo mẫu.`);
      }
      let slotIndex = 0;
      voice = template.replace(dialogueSlotPattern, () => item.slots[slotIndex++].trim());
    }
    if (index === 1 && exactVideoOneLength(product)) {
      const wordLimit = getVideoOneWordLimit(product.template.index);
      const count = voice ? voice.trim().split(/\s+/u).length : 0;
      if (count !== wordLimit) {
        throw Object.assign(new Error(`Lời thoại Video 1 có ${count} từ. Mẫu 15 cần đúng ${wordLimit} từ cho clip 10 giây.`), { code: 'VIDEO_ONE_WORD_COUNT' });
      }
    }
    const factory = product.background === 'factory'
      ? ' Trong cảnh KOL, công nhân và dây chuyền có sẵn chỉ chuyển động nhẹ đúng công đoạn trong ảnh.' : '';
    const shots = videoShotImages.map((image, shotIndex) => {
      const { shortStart } = videoShotOpenings[shotIndex];
      const shotNumber = shotIndex + 1;
      if (image === 1) {
        const motion = shotNumber === 1
          ? 'KOL nhìn ống kính, chớp mắt và gật nhẹ. Máy quay tiến nhẹ, giữ rõ mặt KOL và sản phẩm.'
          : 'KOL nhìn ống kính và nói tiếp, khẽ nghiêng đầu. Máy quay giữ ổn định.';
        return `${shotNumber}. ẢNH ${image} (KOL). ${shortStart} ${motion} Giữ KOL trong khung suốt shot, giữ cách tương tác với sản phẩm theo ảnh. KOL khớp môi theo lời thoại đang phát.${factory}`;
      }
      const cutaway = cinema?.[image - 2];
      const action = cutaway?.action?.trim() ?? 'Giữ cảnh trám suốt shot, chỉ tiếp tục chuyển động có căn cứ trong ảnh.';
      const direction = hasDirections
        ? cutawayDirection(cutaway, defaultCutawayCinematography[shotNumber].vfx)
        : (cutaway ?? '').trim();
      return `${shotNumber}. ẢNH ${image}. ${shortStart} ${action} ${direction}`.trimEnd();
    }).join('\n');
    const voiceStyle = index === 3 ? videoReviewVoiceLine : videoDefaultVoiceLine;
    const delivery = index === 1
      ? `Đọc nhanh, rõ chữ và ngắt hơi ngắn để nói trọn câu trong ${product.settings.duration} giây.`
      : index === 3
        ? videoReviewDelivery
        : videoDefaultDelivery;
    const prompt = `${videoLook}\n\nCắt thẳng theo thứ tự:\n${shots}\n\n${videoScaleLine}\n\n${voiceStyle} ${delivery} Cùng giọng đó tiếp tục thuyết minh qua cảnh trám. ${videoAudio} Giữ nhãn có sẵn trên sản phẩm, không chèn phụ đề, bảng giá, sticker, logo mới hoặc giao diện mua hàng.\nLời thoại: “${voice}”`;
    return validateSalesVideoPrompt(prompt, index, product);
  });
}
