import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RATIOS } from './protocol.js';
import { BOT_MODEL, decodeMessageImages } from './bots.js';
import { capacityScaleGuidance, productScaleRules } from './sales-visual-filter.js';
import { textureDescription } from './sales-texture.js';
import { videoDialogueWordCount } from '../public/compose.js';
export { productScaleRules };

const masterName = 'MASTER_TVC_BACKGROUND_THEO_SAN_PHAM.md';
const templatesName = 'DANH_SACH_MAU_VIDEO_1.md';
export const videoReferences = [[1, 2, 3], [1, 4, 5], [1, 6, 7]];
const imageScaleLock = 'Khi có ảnh nguồn thấy rõ sản phẩm trên tay, lấy tỷ lệ sản phẩm so với bàn tay hoặc ngón tay trong ảnh đó làm chuẩn cho cùng biến thể. Giữ tỷ lệ này ở cả cảnh đặt, trưng bày và chụp cận. Khi chụp cận, thu hẹp khung hình quanh cả sản phẩm và mốc so sánh sẵn có. Không kéo riêng sản phẩm về phía ống kính, phóng to sản phẩm, thu nhỏ bàn tay hoặc chèn số đo lên hình.';
const videoScaleLine = 'Khóa tỷ lệ: Giữ nguyên kích thước, màu sắc và cấu tạo sản phẩm theo từng ảnh gốc; không phóng to, thu nhỏ hay tự vẽ lại sản phẩm.';
const handVideoScaleLine = 'Khóa tỷ lệ: Giữ nguyên kích thước theo các mốc kích thước dưới đây; không phóng to, thu nhỏ hay tự vẽ lại sản phẩm. Giữ màu sắc và cấu tạo theo ảnh đã gán.';
const videoReferenceIsolation = ' Mỗi shot chỉ dùng ảnh đã gán cho bố cục, góc nhìn và trạng thái cầm, đeo hoặc đặt. Khi máy tiến gần, giữ sản phẩm và mốc so sánh sẵn có cùng mặt phẳng và tỷ lệ. Đổi trạng thái chỉ tại điểm cắt sang ảnh tiếp theo.';
const videoScalePattern = /^Khóa tỷ lệ: Giữ nguyên kích thước[^\r\n]*theo (?:từng ảnh gốc|các mốc kích thước dưới đây); không phóng to, thu nhỏ hay tự vẽ lại sản phẩm\.[^\r\n]*$/mu;
const legacyVideoScalePattern = /\r?\n\r?\nKhóa kích thước sản phẩm: [^\r\n]*Nếu ảnh dựng gợi kích thước khác nhau, lấy kết luận từ ảnh gốc làm chuẩn chung\.(?=\r?\n|$)/u;

export function withSalesVideoScale(prompt, product, references) {
  const items = references.map(index => product.items?.[index - 1]);
  const checks = items.map(item => item?.filename && item.handScaleCheck?.filename === item.filename ? item.handScaleCheck : undefined);
  const evidence = items.map((item, index) => [
    ...(item?.visualPlan?.variant?.scales ?? []), ...(checks[index]?.scales ?? [])
  ]);
  const held = items.map((item, index) => {
    const mode = item?.visualPlan?.placement?.mode;
    return checks[index]?.held ?? (mode ? ['grip', 'palm'].includes(mode) : undefined);
  });
  const scaleText = scales => [...new Set(scales.map(({ text }) => text))].sort().join(', ');
  const measures = evidence.map(scales => scaleText(scales.filter(({ kind }) => kind === 'description' || kind === 'image')));
  const shared = measures[0] && measures.every(value => value === measures[0]);
  const variants = items.map(item => item?.visualPlan?.variant?.label);
  const related = anchor => references.flatMap((_, index) => {
    const differentVariant = variants[anchor] && variants[index] && variants[index] !== variants[anchor];
    const differentSize = measures[anchor] && measures[index] && measures[index] !== measures[anchor];
    return index === anchor || differentVariant || differentSize ? [] : [index];
  });
  const visibleAnchor = held.findIndex((value, index) => value === true && related(index).length);
  const anchor = visibleAnchor < 0 && references[0] === 1 ? 0 : visibleAnchor;
  const useKolFrame = anchor === 0 && held[0] !== true;
  const linked = anchor < 0 ? [] : related(anchor);
  const hasHandScale = evidence.some(scales => scales.some(({ kind }) => kind === 'hand'));
  const sizeLine = anchor >= 0 || hasHandScale ? handVideoScaleLine : videoScaleLine;
  const scale = shared
    ? sizeLine.replace('kích thước', () => `kích thước ${measures[0].replace(/^kích thước(?: toàn bộ)?\s+/iu, '')} của sản phẩm`)
    : sizeLine + measures.map((value, index) => value && !(linked.includes(index) && value === measures[anchor])
      ? ` ẢNH ${index + 1} giữ đúng ${value}.` : '').join('');
  const estimateScales = evidence.map((scales, index) => useKolFrame && (index === anchor || linked.includes(index))
    ? [] : scales.filter(({ kind }) => kind === 'hand' || kind === 'capacity'));
  const estimatesByReference = estimateScales.map(scaleText);
  const estimates = estimatesByReference.map((text, index) => {
    const image = `ẢNH ${index + 1}`;
    if (!text || (linked.includes(index) && text === estimatesByReference[anchor])) return '';
    return ` ${image} đối chiếu tỷ lệ theo ${text}.`;
  }).join('');
  const capacity = !useKolFrame && estimateScales.some(scales => scales.some(({ kind }) => kind === 'capacity')) ? ` ${capacityScaleGuidance}.` : '';
  const anchorImage = `ẢNH ${anchor + 1}`;
  const anchorBasis = useKolFrame
    ? ' ẢNH 1 (KOL) là mốc kích thước. Lấy tỷ lệ sản phẩm so với KOL hoặc vật đối chiếu ở cùng độ sâu trong ẢNH 1 làm chuẩn'
    : ` ${anchorImage}${references[anchor] === 1 ? ' (KOL)' : ''} là mốc kích thước. Khi thiếu số đo, ước lượng các chiều nhìn rõ của sản phẩm theo tỷ lệ với bàn tay hoặc ngón tay ở ${anchorImage}. Lấy kích thước sản phẩm trên tay ở ${anchorImage} làm chuẩn`;
  const anchorGuidance = linked.length
    ? `${anchorBasis} cho cảnh dùng ${linked.map(index => `ẢNH ${index + 1}`).join(' và ')}. Các ảnh này chỉ cung cấp bố cục, góc nhìn, thao tác và chi tiết bề mặt. Ngay từ khung đầu các cảnh này, giữ kích thước theo ${anchorImage} kể cả khi sản phẩm chiếm nhiều diện tích khung.`
    : anchor >= 0 ? `${anchorBasis} cho biến thể trong ảnh này.` : '';
  const known = Boolean(measures.some(Boolean) || estimates || anchorGuidance);
  const lock = scale + anchorGuidance + estimates + capacity;
  if (anchor >= 0) prompt = prompt.replace(legacyVideoScalePattern, '');
  if (!videoScalePattern.test(prompt)) return known ? `${prompt.trimEnd()}\n\n${lock}${videoReferenceIsolation}` : prompt;
  return prompt.replace(videoScalePattern, line =>
    lock + (known || line.includes('Mỗi shot chỉ dùng ảnh đã gán') ? videoReferenceIsolation : ''));
}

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

export function withProductScale(prompt, scale) {
  const base = prompt.replace(/\n\nKhóa kích thước sản phẩm: [^\r\n]*$/u, '');
  const context = cleanScaleCitations(scale) || 'Giữ nguyên tỷ lệ sản phẩm với bàn tay và vật đối chiếu.';
  return `${base}\n\nKhóa kích thước sản phẩm: ${context} ${imageScaleLock}`;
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

const kolBackgrounds = {
  default: 'KOL đứng trong gian hàng livestream hoặc không gian trưng bày chuyên nghiệp, chọn nội thất, đạo cụ và ánh sáng phù hợp với chính loại sản phẩm như hướng dẫn hiện tại.',
  product: 'KOL giới thiệu sản phẩm ngay tại nơi sản phẩm được dùng trong thực tế. Dựng đúng địa điểm cụ thể đã chọn trong prompt. Thể hiện môi trường qua bề mặt, ánh sáng và vài chi tiết đặc trưng có thật ở nơi đó. Giữ rõ khuôn mặt KOL và sản phẩm. Tránh biến địa điểm thành gian livestream, showroom hay phông chụp.',
  factory: 'KOL đứng bên trong xưởng sản xuất của chính loại sản phẩm đang cầm, tại lối đi hoặc khu vực giới thiệu cạnh chuyền. Lấy ảnh và mô tả sản phẩm làm căn cứ chọn công đoạn, vật liệu và máy móc. Trong cùng khung hình, ở trung hoặc hậu cảnh phải thấy rõ công nhân đang trực tiếp làm ra sản phẩm hoặc dây chuyền đang vận hành với sản phẩm đó. Bố cục có chiều sâu và cho thấy KOL đang đứng ngay tại khu sản xuất, tránh biến xưởng thành kho chứa hàng, showroom hay phông trang trí. Khuôn mặt và sản phẩm trên tay KOL vẫn rõ.'
};

function kolBackground({ background, tet }) {
  const scene = Object.hasOwn(kolBackgrounds, background) ? kolBackgrounds[background] : kolBackgrounds.default;
  const decoration = tet
    ? `Giữ nguyên không gian này và bổ sung hoa mai hoặc đào, đèn lồng và điểm nhấn đỏ vàng ở trung hoặc hậu cảnh. ${background === 'factory' ? 'Đặt đồ trang trí bên lối đi, trên cột hoặc gần cửa, chừa tầm nhìn vào công nhân và dây chuyền.' : 'Đặt trang trí sau KOL, chừa tầm nhìn vào người và sản phẩm.'}`
    : 'Dùng cách bài trí thường ngày của không gian này, không thêm trang trí Tết.';
  return `${scene} ${decoration}`;
}

export function kolBackgroundGuidance(product) {
  const setting = product.background === 'product'
    ? ' Dựa trên công dụng trong mô tả hoặc kết quả đầu lọc và ảnh nguồn, chọn một địa điểm sử dụng cụ thể. Ví dụ, đèn cắm trại đặt ở khu cắm trại ngoài trời, dụng cụ chăm hoa ở vườn hoa, dụng cụ bếp ở bếp gia đình. Chỉ dùng bối cảnh trong ảnh nguồn khi ảnh đó thể hiện nơi sử dụng thực tế. Nếu có nhiều nơi phù hợp, chọn nơi gắn với công dụng chính và có căn cứ rõ nhất.'
    : '';
  return `\nNỀN ĐÃ CHỌN CHO PROMPT ẢNH 1: ${kolBackground(product)}${setting} Viết bối cảnh này cụ thể trong các mục A, C, E, F của ảnh KOL. Lựa chọn này được ưu tiên khi quy tắc về nền hoặc nhận diện Tết trong tài liệu nguồn hay mô tả sản phẩm khác với nó. Sáu cảnh trám dùng bối cảnh riêng theo công dụng sản phẩm.`;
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
  const voice = `${master}\n${templateFile}`.match(/^>\s*Giá(?: ở đây)? (không phải \{GIÁ_1\}[^\r\n]+)$/mu)?.[1];
  if (!voice || new Set([...voice.matchAll(/\{GIÁ_([1-5])\}/gu)].map(match => match[1])).size !== 5) throw new Error('Tài liệu thiếu câu thoại giá chứa đủ năm biến GIÁ_1 đến GIÁ_5.');
  const scale = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(price, 1))) - 5);
  const amounts = new Array(5);
  amounts[4] = price;
  for (let i = 3; i >= 0; i--) {
    const prev = amounts[i + 1];
    const step = (prev < 100_000 * scale ? 10_000 : 100_000) * scale;
    amounts[i] = (Math.floor(prev / step) + 1) * step;
  }
  return `Giá ở đây ${voice}`.replace(/\{GIÁ_([1-5])\}/gu, (_, index) => {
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
const videoVoiceLine = 'Giọng nữ tiếng Việt sáng, miền Bắc, cao vừa, lên xuống rõ theo cụm ý.';
const kolDelivery = `CÁCH NÓI CỦA KOL: KOL trong ảnh 1 nói như đang review sản phẩm trực tiếp với người xem. ${videoVoiceLine} Nhấn nhẹ vào lợi ích chính và ngắt hơi ngắn giữa các cụm. Ở cảnh trám, tiếp tục bằng đúng chất giọng và nhịp nói của KOL.`;
const videoDefaultVoiceLine = 'KOL nói một lần bằng tiếng Việt với giọng nữ sáng, tự nhiên.';
const legacyVideoVoiceLine = /^(?:Giọng nữ tiếng Việt sáng, cao vừa, lên xuống rõ theo cụm ý|KOL nói một lần bằng tiếng Việt với giọng (?:nữ sáng, tự nhiên|review nữ sáng, tự nhiên, gần gũi))\./mu;
const videoDefaultDelivery = 'Nói rõ theo cụm ý và ngắt hơi ngắn.';
const videoReviewDelivery = 'Nói theo nhịp review tự nhiên, rõ theo cụm ý và ngắt hơi ngắn.';

export function withSalesVideoVoice(prompt, index, product) {
  if (!prompt.startsWith('### 1. ')) {
    if (index === 3) {
      return prompt.replace(
        `${videoDefaultVoiceLine} ${videoDefaultDelivery}`,
        `${videoVoiceLine} ${videoReviewDelivery}`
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

const videoThreeWordsAtTenSeconds = 47;

function featureDialogueGuidance(duration) {
  const length = duration === 10 ? `Viết đúng ${videoThreeWordsAtTenSeconds}` : `Nhắm khoảng ${Math.round(duration * videoThreeWordsAtTenSeconds / 10)}`;
  return `Video 3 giữ nguyên chữ và dấu câu cố định trong mẫu. Điền năm tính năng hoặc đặc điểm khác nhau và một công dụng hoặc đối tượng sử dụng. ${length} từ đếm theo khoảng trắng cho clip ${duration} giây, tính cả cụm chốt. Ước lượng nhịp nói theo cách KOL đọc thành tiếng, kể cả số, đơn vị và chữ viết tắt. Mỗi ý là một cụm đủ nghĩa. Lược các ý lặp, lời đệm và tính từ chung chung trước. Dựa vào mô tả sản phẩm và chi tiết thật sự nhìn thấy trong ảnh. Khi dữ kiện ít, ưu tiên câu tự nhiên và có căn cứ. Không bịa công dụng hay thêm lời ngoài mẫu.`;
}

const productReferenceGuidance = 'Người dùng có thể gửi tối đa 7 ảnh sản phẩm. Đối chiếu kỹ góc chụp, vật liệu, màu sắc, cấu tạo, kích thước và thao tác trong các ảnh với mô tả; khi có nhiều biến thể, chỉ bám đúng biến thể được mô tả. Trong mục B của mỗi prompt, viết “Ảnh tham chiếu bắt buộc: ẢNH 3 và ẢNH 2.” theo đúng số ảnh sản phẩm cần cho cảnh. Kết thúc danh sách bằng dấu chấm rồi mới mô tả vai trò. Chỉ gọi ảnh theo số gốc đã liệt kê trong mục B ở tất cả các mục A–F. Gọi ảnh KOL là “ảnh KOL tham chiếu”. Viết mỗi prompt cô đọng, giàu tín hiệu thị giác (khoảng 1.200–2.200 ký tự), tập trung trực tiếp vào ảnh tĩnh cần tạo; KHÔNG viết câu giải thích mục đích video AI (như “để sau này quay/lia camera/làm video AI”), chỉ cần đặt bố cục thoáng và chừa khoảng không biên khung hợp lý. Với ảnh trám 2, 3, 5, 6 và 7 (đặc biệt cảnh 3 Sử dụng thực tế và cảnh 5 Ứng dụng khác), ưu tiên góc trung cận để chính sản phẩm là tâm điểm nổi bật (chiếm khoảng 25–35% vùng trọng tâm khung hình), hạn chế đạo cụ phụ hoặc màu nền quá rực lấn át sản phẩm. Sáu cảnh trám phải có ánh sáng có hướng, rim light mảnh tách khối và độ bóng/phản chiếu tự nhiên trên chất liệu, đồng thời tách lớp tiền cảnh–trung cảnh–hậu cảnh có chiều sâu và bokeh dịu (tránh tường phẳng lì hoặc ánh sáng phẳng đều, nhất là cảnh 2 Trưng bày). Tuyệt đối không vẽ VFX đồ họa giả (tia sáng, hạt lấp lánh, hào quang neon, khói lửa giả) vào ảnh tĩnh.';
const fullProductCloseUpGuidance = '\n\nPROMPT ẢNH 4 — CẬN CẢNH TOÀN BỘ SẢN PHẨM. Quy tắc này áp dụng cả khi viết mới và viết lại, ưu tiên hơn chỉ dẫn macro một bộ phận trong Master hoặc prompt cũ. Trong B, ưu tiên ảnh nguồn thấy trọn đúng biến thể và tương ứng với góc chụp để khóa hình dáng và cấu tạo. Lấy tỷ lệ theo ảnh cầm tay của biến thể đó khi có. Chỉ bổ sung ảnh chi tiết của cùng biến thể khi cần. Nếu thiếu ảnh thấy trọn ở góc mong muốn, chọn góc có căn cứ rõ nhất từ ảnh nguồn và tránh tự dựng mặt khuất hay chi tiết chưa xác nhận. Trong D, ghi rõ góc cận lấy trọn sản phẩm, chừa biên nhỏ quanh toàn bộ đường viền, giữ tổng thể và các chi tiết nhận diện sắc nét. Không cắt bộ phận ở mép khung, làm mờ mất cấu tạo hoặc để tay, đạo cụ che chi tiết quan trọng. Các mục A–F phải nhất quán với bố cục này.';

const videoShotImages = [1, 2, 1, 3];
const videoShotBoundaries = [0, 2, 5, 7, 10];
const videoShotPrefix = /^([1-4])\. (?:\[(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)s\] )?(?=ẢNH [1-3](?: \(KOL\))?\.)/gm;
const timedShotLine = /^([1-4])\. \[[^\]\r\n]+\] ẢNH [1-3](?: \(KOL\))?\.[^\r\n]*$/gm;
const textureLockLabel = 'Kết cấu theo ảnh gốc — ';

function sceneTexture(product, index) {
  const item = product.items?.[index - 1];
  return item?.textureCheck?.filename === item?.filename ? item?.textureCheck : undefined;
}

export function withSalesVideoTexture(prompt, product, references) {
  const locks = references.map(index => textureDescription(sceneTexture(product, index)?.textures, true));
  const directions = locks.flatMap((lock, index) => lock ? [`ẢNH ${index + 1}: ${lock}`] : []);
  const clean = prompt.split('\n').filter(line => !line.startsWith(textureLockLabel))
    .map(line => /^[1-4]\. (?:\[[^\]\r\n]+\] )?ẢNH /u.test(line) ? line.split(` ${textureLockLabel}`)[0] : line)
    .join('\n');
  if (!directions.length) return clean;
  const instruction = 'Giữ kết cấu sau ở mọi khung hình, kể cả khi quay cận. Chỉ áp dụng cho phần nhìn thấy và thao tác đã có trong cảnh. Ưu tiên mô tả này nếu các chỉ dẫn khác mâu thuẫn.';
  if ([...clean.matchAll(videoShotPrefix)].map(match => match[1]).join('') !== '1234') {
    return `${clean.trimEnd()}\n\n${textureLockLabel}${instruction} ${directions.join(' ')}`;
  }
  return clean.replace(/^([1-4])\. (?:\[[^\]\r\n]+\] )?ẢNH [1-3](?: \(KOL\))?\.[^\r\n]*$/gm, (line, shot) => {
    const lock = locks[videoShotImages[Number(shot) - 1] - 1];
    return lock ? `${line} ${textureLockLabel}${instruction} ${lock}` : line;
  });
}

const fullDialogueLabel = 'Lời thoại nguyên văn để đối chiếu (không đọc phần này): ';
const dialogueRhythmLine = /^Nhịp lời thoại — [^\r\n]*\r?\n/mu;
const continuousDialogueRule = 'Cùng giọng đó tiếp tục thuyết minh qua cảnh trám.';
const timedDialogueRule = 'Chỉ phát đoạn thoại ghi trong từng shot, đúng mốc giây và theo thứ tự. Dùng cùng một chất giọng. Mỗi đoạn đọc một lần, giữ nguyên từng chữ.';
const legacyLipSync = 'KOL khớp môi theo lời thoại đang phát.';
const timedLipSync = 'KOL khớp môi với đoạn thoại của shot này.';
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
    legacyShortStart: `Cắt thẳng sang đúng ẢNH 2 làm khung đầu, ${videoShotLock}`,
    shortStart: 'Cắt thẳng sang bố cục ẢNH 2, giữ màu sắc và cấu tạo sản phẩm theo ảnh.',
    legacyPreservation: 'Giữ nguyên góc nhìn ở khung đầu và vị trí tiếp xúc của sản phẩm theo ảnh. Giữ nguyên hình dáng và tỷ lệ của sản phẩm khi chuyển động.'
  },
  {
    start: 'Cắt thẳng về đúng ẢNH 1 làm khung đầu.',
    shortStart: `Cắt thẳng về đúng ẢNH 1 làm khung đầu, ${videoShotLock}`,
    legacyPreservation: 'Trở lại đúng bố cục, sản phẩm và vị trí các vật thể quanh KOL theo ảnh. Giữ đúng cách tương tác và tỷ lệ sản phẩm khi KOL nói tiếp.'
  },
  {
    start: 'Cắt thẳng sang đúng ẢNH 3 làm khung đầu.',
    legacyShortStart: `Cắt thẳng sang đúng ẢNH 3 làm khung đầu, ${videoShotLock}`,
    shortStart: 'Cắt thẳng sang bố cục ẢNH 3, giữ màu sắc và cấu tạo sản phẩm theo ảnh.',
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
  const shots = [...prompt.matchAll(videoShotPrefix)];
  if (shots.map(shot => shot[1]).join('') !== '1234') return prompt;
  if (Number(shots[3][3]) === duration && shots.every(([, , start, end], index) =>
    Number(start) === (index ? Number(shots[index - 1][3]) : 0) && Number(end) > Number(start))) return prompt;

  const boundaries = videoShotBoundaries.map(second => second * duration / 10);
  return prompt.replace(videoShotPrefix, (_, shot) => `${shot}. [${boundaries[shot - 1]}-${boundaries[shot]}s] `);
}

export function formatSalesVideoPrompt(prompt, duration, savedScript) {
  const timed = withSalesVideoTimecodes(restoreSalesDialogue(prompt), duration);
  const needsLook = legacyVideoLocks.some(lock => timed.startsWith(lock));
  if (!timed.includes('Cắt thẳng theo thứ tự:') || (!needsLook && !timed.startsWith(videoLook))) return timed;
  const referenceOnly = timed.replace(legacyVideoLook, videoLook).split('\n')
    .filter(line => !legacyVideoLocks.includes(line.trimEnd()) && !line.startsWith('Chi tiết cần giữ — '))
    .join('\n').trimStart();
  const restored = referenceOnly.replace(/^(([1-4])\. (?:\[[^\]\r\n]+\] )?ẢNH [1-3](?: \(KOL\))?\.)[ \t]+([^\r\n]*)/gm, (_, prefix, shot, direction) => {
    const opening = videoShotOpenings[shot - 1];
    const matchedOpening = [opening.shortStart, opening.legacyShortStart, opening.start]
      .find(value => value && direction.startsWith(value));
    const afterOpening = matchedOpening ? direction.slice(matchedOpening.length).trimStart() : direction;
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
  withAudio = withAudio.replace(legacyVideoVoiceLine, videoVoiceLine)
    .replace(/Đọc nhanh, rõ chữ và ngắt hơi ngắn để nói trọn câu trong \d+ giây\./gu, videoDefaultDelivery);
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
    const prompt = formatSalesVideoPrompt(withSalesVideoVoice(video.prompt, video.index, product), product.settings.duration, savedScript);
    const references = video.references ?? videoReferences[video.index - 1] ?? [];
    video.prompt = withSalesVideoTexture(withSalesVideoScale(prompt, product, references), product, references);
  }
}

function dialogueBudget(voice, wordLimit) {
  const fields = voice.match(dialogueSlotPattern) ?? [];
  const fixedWords = voice.replace(dialogueSlotPattern, 'BIEN').trim().split(/\s+/u).length - fields.length;
  return { wordLimit, fields, fixedWords, remainingWords: wordLimit - fixedWords };
}

function exactVideoOneLength(product) {
  return Number(product.template.index) === 15 && product.settings.duration === 10;
}

function salesVideoPayload(product, refs, profile, onlyIndex) {
  const { source, settings, template } = product;
  const { wordLimit, fields, fixedWords, remainingWords } = dialogueBudget(template.voice, getVideoOneWordLimit(template.index));
  if (remainingWords < fields.length) throw new Error(`Mẫu thoại Video 1 vượt ngân sách ${wordLimit} từ sau khi điền biến.`);
  const exact = exactVideoOneLength(product);
  const slotGuidance = fields.length
    ? `Video 1 bắt buộc có mảng slots gồm đúng ${fields.length} chuỗi theo thứ tự ${fields.join(', ')}. Mỗi chuỗi chỉ chứa cụm thay thế cho một ô. Bỏ tên ô, dấu ngoặc và phần câu cố định. Mẫu có ${fixedWords} từ cố định. Điền tổng ${exact ? 'đúng' : 'tối đa'} ${remainingWords} từ vào các ô biến. Dùng tên sản phẩm đủ để nhận diện và đặc điểm có căn cứ. Rút gọn tên nếu cần để điền đủ các ô.${exact ? ' Viết rõ từng tiếng cách nhau bằng khoảng trắng, ví dụ “bật tắt”.' : ''}`
    : 'Dùng slots rỗng cho mẫu đã đầy đủ lời thoại.';
  const scriptRequest = onlyIndex === undefined
    ? 'Soạn ba kịch bản TVC bằng tiếng Việt cho Google Flow Ingredients từ 7 ảnh kết quả đính kèm. Chỉ trả JSON thuần với khóa videoPrompts, gồm đúng ba mục index 1–3.'
    : `Soạn lại kịch bản Video ${onlyIndex} bằng tiếng Việt cho Google Flow Ingredients từ các ảnh kết quả đính kèm. Chỉ trả JSON thuần với khóa videoPrompts, gồm đúng một mục có index ${onlyIndex}. Chỉ áp dụng quy tắc dành cho Video ${onlyIndex}.`;
  return {
    model: BOT_MODEL, reasoning: { effort: 'low' }, store: false, stream: true,
    instructions: `${scriptRequest} Mỗi mục có cinematography dạng [{"action":"…","camera":"…","vfx":["…"]},{"action":"…","camera":"…","vfx":["…"]}]. Dùng trường slots cho Video 1 và trường dialogue dạng chuỗi cho Video 2 và 3.
- Bốn shot luôn lần lượt là KOL (ẢNH 1), cảnh trám (ẢNH 2), KOL (ẢNH 1), cảnh trám (ẢNH 3). Ứng dụng tự viết chuyển động của KOL và câu mở mỗi shot. Chỉ viết hai cảnh trám trong cinematography. Mục đầu dùng bố cục ẢNH 2 cho shot 2. Mục sau dùng bố cục ẢNH 3 cho shot 4.
- Chi tiết kết cấu trong textureCheck của từng cảnh là đối chiếu theo ảnh gốc. Máy quay và VFX không được làm từng hạt, thớ hay điểm sáng trông to hơn, tạo kết khối hoặc làm khác đặc tính khi vật liệu chuyển động. Dùng ánh sáng lên bao bì hoặc môi trường nếu hiệu ứng trực tiếp dễ làm sai vật liệu.
- Mỗi action tối đa 160 ký tự. Gọi chung là “sản phẩm” hoặc “các sản phẩm” và giữ đúng số lượng. Dùng action của đầu lọc theo đúng ảnh từng shot. Giữ trạng thái và điểm giữ nhìn thấy trong contact của cảnh. Nếu contact hoặc action rỗng, giữ sản phẩm và tay tại chỗ, chỉ tạo nhịp bằng máy quay và ánh sáng. Không lấy tư thế từ shot khác hay tả lại hình dáng, cấu tạo, màu và số đo. Bỏ từ quảng cáo kích thước cả trong lời thoại tự điền.
- Mỗi shot phải giữ chính sản phẩm làm tâm điểm; CẤM chuyển nét hoặc lia máy rời bỏ sản phẩm sang bàn tay hay đạo cụ phụ (như đĩa, trái cây). Camera tối đa 260 ký tự. Mô tả cú máy TVC mượt mà bằng hướng, tốc độ, độ sâu chuyển nét (chuyển nét dịu từ tiền cảnh vào toàn bộ sản phẩm hoặc giữ nét sắc sảo trên tổng thể sản phẩm) rồi hãm êm, dừng giữ hình một nhịp. Không chốt nét vào bộ phận riêng lẻ; tránh đổi góc mạnh, lộ mặt khuất và cắt thêm cảnh.
- Dùng ảnh thấy rõ sản phẩm trên tay làm mốc tỷ lệ cho các cảnh cùng biến thể. Ưu tiên ẢNH 1 khi KOL cầm sản phẩm, hoặc cảnh khác có mốc tay rõ. Nếu các cảnh thiếu mốc tay rõ, lấy tỷ lệ sản phẩm so với KOL và vật đối chiếu cùng độ sâu trong ẢNH 1 làm chuẩn. Giữ bàn tay đang có hoặc vật đối chiếu cùng mặt phẳng khi lấy cận. Tạo cận cảnh bằng khung hình, không dịch riêng sản phẩm về phía ống kính, làm nó to lên hoặc làm tay nhỏ đi.
- Shot 2 dùng cú tiến chéo êm hoặc trượt ngang mượt vào tổng thể sản phẩm rồi hãm êm, giữ nét sắc sảo trên toàn bộ sản phẩm ở tâm khung và dừng giữ hình một nhịp. Shot 4 dùng hướng máy khác shot 2, bám theo nhịp chuyển động gắn với sản phẩm hoặc lướt ngang êm giữ trọn sản phẩm sắc nét ở tâm khung rồi dừng hình một nhịp.
- Viết 2 VFX ánh sáng điện ảnh khác nhau cho mỗi shot trám, tối đa 140 ký tự mỗi hiệu ứng. Mỗi VFX phải có diễn biến nhìn thấy rõ sau khung đầu, gắn với cú máy, lấy nét hoặc thao tác để cảnh quay nổi khối cao cấp. Shot 2 dùng light sweep mềm trượt qua tổng thể bề mặt sản phẩm theo cú máy, kèm điểm nhấn phản sáng dịu xuất hiện rồi tắt êm. Shot 4 dùng biến đổi rim light tách viền, độ sáng hoặc ánh phản chiếu theo thao tác, kèm điểm glint mảnh ngắn khi máy dừng nét. Chỉ mô tả hiệu ứng lên bề mặt, đường viền hoặc tổng thể sản phẩm theo từng nhịp của shot (không gọi tên bộ phận cấu tạo). Dùng nguồn sáng tự nhiên phù hợp với ảnh, giữ màu thật và chi tiết nhãn; tránh vạch trắng cứng, viền neon, đồ họa phủ lên sản phẩm và hiệu ứng chuyển cảnh. Ứng dụng tự ghi timecode, cắt thẳng và cách phát lời thoại.
- ${slotGuidance} Ứng dụng ghép các ô Video 1 vào nguyên văn mẫu. Toàn câu ${exact ? 'đúng' : 'tối đa'} ${wordLimit} từ đếm theo khoảng trắng, vừa nhịp đọc rõ ràng, tự nhiên trong ${settings.duration} giây. Video 2 để dialogue rỗng vì ứng dụng đã có câu thoại giá. ${featureDialogueGuidance(settings.duration)} Mỗi ô biến hoặc lời thoại là một dòng, không bọc thêm ngoặc kép.
- Xuất đúng các trường trên, không chèn tiêu đề, thông số, mốc giây hay phần giải thích.`,
    input: [{ role: 'user', content: [
      { type: 'input_text', text: `Thời lượng: ${settings.duration} giây mỗi video.\nẢnh kết quả đính kèm theo thứ tự 1–7. Video 1 dùng ảnh ${videoReferences[0].join(', ')}. Video 2 dùng ảnh ${videoReferences[1].join(', ')}. Video 3 dùng ảnh ${videoReferences[2].join(', ')}. Đánh số lại từ 1 đến 3 trong từng video.\nĐầu lọc cung cấp name và facts chỉ để điền lời thoại, scenes theo số ảnh kết quả để khóa trạng thái từng shot:\n${JSON.stringify(profile)}` },
      { type: 'input_text', text: `Mẫu thoại Video 1: ${template.voice}\nMẫu thoại Video 3: ${featureVoice(source.master, source.templateFile)}` },
      ...refs.map(image_url => ({ type: 'input_image', image_url }))
    ] }]
  };
}

export function salesPayload(product, refs, stage, revisions, profile, onlyIndex) {
  if (stage === 'video') return salesVideoPayload(product, refs, profile, onlyIndex);
  const { source, settings, price } = product;
  const instructions = revisions
    ? 'Viết lại prompt ảnh theo từng yêu cầu chỉnh sửa của người dùng. Chỉ trả JSON thuần {"imagePrompts":[{"index":1,"prompt":"Prompt ảnh đã viết lại"}]}. Trả đúng các số thứ tự cần chỉnh theo thứ tự được gửi. Áp dụng yêu cầu vào các mục liên quan trong prompt, giữ cấu trúc A–F, tỷ lệ khung hình và khóa ảnh tham chiếu nguyên văn trong mục B. Nếu yêu cầu đổi nền KOL, cập nhật cả đoạn “Bối cảnh KOL đã chọn” cho khớp nền mới. Với ảnh trám 2–7, bỏ chỉ dẫn trong prompt cũ về việc chuẩn bị cú máy hoặc hành động kế tiếp của video. Giữ các chi tiết ngoài phạm vi chỉnh sửa và giữ đúng sản phẩm gốc. Chỉ viết prompt ảnh.'
    : `LUỒNG TỰ ĐỘNG, LƯỢT 1. Chỉ soạn 7 prompt ảnh theo Master. Trả JSON thuần {"imagePrompts":[{"index":1,"title":"Tên cảnh","prompt":"Nội dung đủ A–F"}]} với đúng 7 mục index 1–7. Mỗi prompt độc lập, cô đọng, giữ nguyên khóa ảnh trong B. Dùng tỷ lệ ${settings.aspect} cho cả 7 ảnh thay cho tỷ lệ mặc định trong tài liệu. Không nhắc tới “video AI” hay chuẩn bị cú máy trong nội dung prompt ảnh; chỉ mô tả bố cục tĩnh có khoảng thoáng, ánh sáng tách khối (rim light nhẹ, highlight vật liệu) và hậu cảnh có chiều sâu bokeh dịu. Giá được giữ cho lượt 2. Danh sách mẫu đã có trong tab, không lặp lại trong JSON.`;
  const filterGuidance = 'Đầu lọc được ưu tiên hơn Master và prompt cũ về nhận diện, biến thể, kích thước và cách giữ. Mục B ghi đúng references: primary trước rồi đến ảnh support đúng vai trò. Ảnh dùng đo tỷ lệ chỉ cung cấp kích thước, kể cả khi ảnh đó là ảnh chính. Dùng variant.identity và evidence để giữ mẫu thật, bỏ chi tiết trong confusable và unknown. Chỉ nêu recognition và góc tương ứng ở cảnh được gán. Trong D, lấy cách nắm, đỡ, treo, đeo hoặc đặt đúng theo placement.text. Góc tay và action phải phù hợp với điểm nắm hoặc điểm tựa đã chốt. Sửa mọi chỉ dẫn mâu thuẫn trong A–F, kể cả khi prompt cũ để vật nằm trên lòng bàn tay hướng thẳng vào camera. Giữ tỷ lệ theo scale, hoặc theo ảnh đã gán nếu scale rỗng.';
  const background = revisions ? '' : kolBackgroundGuidance(product);
  const kolGuidance = product.kolReference
    ? `\nChỉ PROMPT ẢNH 1 dùng ảnh KOL tham chiếu. Quy tắc này thay thế chỉ dẫn thiết kế ngoại hình KOL trong Master cho ảnh 1. Gọi nhân vật là “KOL trong ảnh KOL tham chiếu”. Không mô tả hay suy đoán đặc điểm nhận diện. ${kolIdentity} Mô tả cách KOL giới thiệu sản phẩm theo placement, cùng bố cục, ánh sáng và bối cảnh của cảnh. Ảnh 2–7 là các cảnh trám. Nếu cảnh cần có người, mô tả nhân vật theo hướng dẫn cũ của Master. Ứng dụng chỉ đính kèm ảnh KOL cho ảnh 1, giữ nguyên thứ tự và cách đánh số các ảnh sản phẩm.` : '';
  const outfit = !revisions || revisions.some(item => item.index === 1) ? kolOutfitGuidance : '';
  const kolFraming = !revisions || revisions.some(item => item.index === 1)
    ? '\nBỐ CỤC & CÁCH GIỚI THIỆU ẢNH 1: Lấy khung vừa đủ thấy rõ KOL, trọn sản phẩm và điểm giữ. Nếu sản phẩm tựa trên bàn, sàn hoặc giá, chọn khung thấy cả điểm tựa và KOL giới thiệu bên cạnh. Nếu đưa sản phẩm lên, giữ điểm nắm thật và đổi góc máy để lộ chi tiết. Lòng bàn tay ngửa đỡ bên dưới theo placement.'
    : '';
  const closeUp = !revisions || revisions.some(item => item.index === 4) ? fullProductCloseUpGuidance : '';
  const tail = `\nCó ${refs.length} ảnh nguồn, đánh số từ ẢNH 1 theo thứ tự đính kèm.${product.tet ? '\nTết' : ''}`;
  return {
    model: BOT_MODEL, store: false, stream: true,
    instructions: `${source.instructions}\n\n${instructions}\n\n${productReferenceGuidance}\n\nQUY TẮC KÍCH THƯỚC VẬT LÝ CỦA SẢN PHẨM\n${productScaleRules.join('\n')}\n${filterGuidance} Dùng variant.textures để mô tả đúng các phần có thể nhìn thấy ở mục B và D. Cỡ hạt, thớ và độ nhẵn phải bám ảnh gốc kể cả khi chụp cận. Không thêm chi tiết kết cấu chưa xác nhận.${kolGuidance}${background}${outfit}${kolFraming}${closeUp}`,
    input: [{ role: 'user', content: [
      { type: 'input_text', text: `Tài liệu ${masterName}\n${source.master}` },
      { type: 'input_text', text: `Tài liệu ${templatesName}\n${source.templateFile}` },
      ...refs.map(image => ({ type: 'input_image', image_url: image.dataUrl })),
      ...(revisions ? [{ type: 'input_text', text: `Prompt hiện tại và yêu cầu chỉnh sửa từng ảnh:\n${JSON.stringify(revisions)}` }] : []),
      { type: 'input_text', text: `Kết quả đầu lọc sản phẩm:\n${JSON.stringify(profile)}\nGiá bán: ${price}đ${tail}` }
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

function restoreSalesDialogue(prompt) {
  const section = prompt.split(/\r?\n/u).find(line => line.startsWith(fullDialogueLabel));
  if (!section || !prompt.includes('Cắt thẳng theo thứ tự:')) return prompt;
  const voice = section.slice(fullDialogueLabel.length).trim();
  const directions = prompt.replace(/\r\n/g, '\n').replace(section + '\n\n', '').replace(section, '')
    .replace(timedShotLine, line => line
      .replace(/ (?:KOL nói: .+|Cùng giọng KOL thuyết minh ngoài hình: .+|Shot này không có lời thoại\.)$/u, '')
      .replace(timedLipSync, '').replace(/ {2,}/gu, ' ').trimEnd())
    .replace(timedDialogueRule, continuousDialogueRule);
  return `${directions.trimEnd()}\nLời thoại: “${voice}”`;
}

export function formatSalesDialogueForFlow(prompt, duration) {
  prompt = formatSalesVideoPrompt(prompt, duration);
  if (!prompt.startsWith(videoLook) || !prompt.includes('Cắt thẳng theo thứ tự:')) return prompt;
  const section = salesVoiceSection(prompt);
  const shots = [...prompt.matchAll(videoShotPrefix)];
  if (!section || shots.map(shot => shot[1]).join('') !== '1234' || !shots.every(([, , start, end], index) =>
    Number(start) === (index ? Number(shots[index - 1][3]) : 0) && Number(end) > Number(start))) return prompt;
  const rhythm = 'Nhịp lời thoại — Nói tự nhiên như đang review sản phẩm với người xem, ngắt nghỉ theo cụm ý. Giữ lời nói liền mạch qua các cảnh cắt. Khi KOL lên hình và lời thoại đang phát, khớp môi theo giọng.';
  return prompt.replace(dialogueRhythmLine, '')
    .replace(timedShotLine, line => line.replace(legacyLipSync, '')
      .replace('KOL nhìn ống kính và nói tiếp, khẽ nghiêng đầu.', 'KOL nhìn ống kính, khẽ nghiêng đầu.')
      .replace(/ {2,}/gu, ' ').trimEnd())
    .replace(section, () => `${rhythm}\n${section}`);
}

export function refreshSalesVideoShots(previous, replacement, changedReferences) {
  previous = restoreSalesDialogue(previous);
  const shotLine = /^(([1-4])\. (?:\[[^\]\r\n]+\] )?)(ẢNH ([1-3])(?: \(KOL\))?\.[^\r\n]*)$/gm;
  const previousShots = [...previous.matchAll(shotLine)];
  const newShots = [...replacement.matchAll(shotLine)];
  const matchesLayout = shots => shots.map(shot => shot[2]).join('') === '1234' &&
    shots.every((shot, index) => Number(shot[4]) === videoShotImages[index]);
  if (previous.includes('Cắt thẳng theo thứ tự:') && matchesLayout(previousShots) && matchesLayout(newShots)) {
    const updated = previous.replace(shotLine, (line, prefix, shot, _direction, reference) =>
      changedReferences.includes(Number(reference)) ? prefix + newShots[Number(shot) - 1][3] : line);
    return updated.includes(videoReferenceIsolation) ? updated : updated.replace(videoScaleLine, videoScaleLine + videoReferenceIsolation);
  }
  const voice = salesVoiceSection(previous)?.match(quotedDialogue)?.[1];
  return voice ? replacement.replace(/^Lời thoại: .*$/mu, () => `Lời thoại: “${voice}”`) : replacement;
}

export function validateSalesVideoWordCount(prompt, index, duration) {
  if (index !== 3 || duration !== 10) return;
  const count = videoDialogueWordCount(prompt);
  if (count !== videoThreeWordsAtTenSeconds) {
    throw Object.assign(new Error(`Lời thoại Video 3 có ${count} từ. Clip 10 giây cần đúng ${videoThreeWordsAtTenSeconds} từ. Hãy tạo lại prompt Video 3 hoặc chỉnh lời thoại.`), { code: 'VIDEO_THREE_WORD_COUNT' });
  }
}

export function validateSalesVideoPrompt(value, index, product) {
  const prompt = formatSalesVideoPrompt(typeof value === 'string' ? value.trim() : '', product.settings?.duration);
  const voiceSection = salesVoiceSection(prompt);
  const voice = voiceSection?.match(quotedDialogue)?.[1];
  if (!voice || prompt.length > 40000 || prompt.split(voice).length !== 2) throw new Error(`Prompt video ${index} cần ghi nguyên văn lời thoại trong ngoặc kép đúng một lần.`);
  validateSalesVideoVoice(voice, index, product);
  validateSalesVideoWordCount(prompt, index, product.settings?.duration);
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

export function readSalesVideoItems(text) {
  const clean = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/iu, '$1');
  return JSON.parse(clean).videoPrompts;
}

async function repairSalesDialogue(item, product, ask, profile) {
  const { index } = item;
  const template = index === 1 ? product.template.voice : featureVoice(product.source.master, product.source.templateFile);
  const wordLimit = index === 1 ? getVideoOneWordLimit(product.template.index) : videoThreeWordsAtTenSeconds;
  const { remainingWords, fields } = dialogueBudget(template, wordLimit);
  if (!fields.length) { item.slots = []; return; }
  const exact = index === 3 || exactVideoOneLength(product);
  const format = exact
    ? `Chỉ trả JSON thuần dạng {"slotWords":[["từ","mẫu"]]}. Trả đúng ${fields.length} mảng con và đúng ${remainingWords} phần tử từ trên tất cả mảng con. Mỗi chuỗi chứa đúng một từ đếm theo khoảng trắng.`
    : `Chỉ trả JSON thuần dạng {"slots":${JSON.stringify(fields.map((_, i) => `cụm điền ô ${i + 1}`))}}. Trả đúng ${fields.length} chuỗi khác rỗng, tổng tối đa ${remainingWords} từ đếm theo khoảng trắng.`;
  const replacement = await ask({
    model: BOT_MODEL, reasoning: { effort: 'low' }, store: false, stream: true,
    instructions: `Viết nội dung điền vào lời thoại Video ${index}. ${format} Điền theo thứ tự ${fields.join(', ')}. Chỉ ghi cụm thay thế cho từng ô, bỏ tên ô, dấu ngoặc và chữ cố định của mẫu. Dùng tên, đặc điểm và công dụng có căn cứ. Rút gọn tên nếu cần để điền đủ ô. Tránh lặp ý, lời đệm và cách gọi kích thước mơ hồ. Cụm điền vào phải tự nhiên trong câu mẫu.`,
    input: [{ role: 'user', content: [{ type: 'input_text', text: JSON.stringify({
      template, previousSlots: item.slots, previousDialogue: item.dialogue, name: profile?.name, facts: profile?.facts,
    }) }] }],
  });
  let reply;
  try { reply = JSON.parse(replacement.trim().replace(/^\x60{3}(?:json)?\s*\n([\s\S]*?)\n\x60{3}\s*$/iu, '$1')); }
  catch { throw new Error(`Phản hồi sửa ô biến Video ${index} chưa đúng định dạng JSON.`); }
  if (!exact) { item.slots = reply?.slots; return; }
  const slotWords = reply?.slotWords;
  if (!Array.isArray(slotWords) || slotWords.length !== fields.length ||
      !slotWords.every(words => Array.isArray(words) && words.length && words.every(word => typeof word === 'string' && /^\S+$/u.test(word)))) {
    throw new Error(`Phản hồi sửa ô biến Video ${index} cần tách từng từ thành một phần tử.`);
  }
  const slots = slotWords.map(words => words.join(' '));
  if (index === 1) item.slots = slots;
  else {
    let slotIndex = 0;
    item.dialogue = template.replace(dialogueSlotPattern, () => slots[slotIndex++]);
  }
}

export async function completeSalesVideoScript(text, product, ask, profile, onlyIndex) {
  const options = { profile, onlyIndex };
  const repairs = new Map([['VIDEO_ONE_DIALOGUE', 1], ['VIDEO_THREE_WORD_COUNT', 3]]);
  for (;;) {
    try {
      return { text, prompts: parseSalesVideos(text, product, options) };
    } catch (error) {
      const index = repairs.get(error.code);
      if (!index) throw error;
      repairs.delete(error.code);
      const videoPrompts = readSalesVideoItems(text);
      await repairSalesDialogue(videoPrompts.find(item => item.index === index), product, ask, profile);
      text = JSON.stringify({ videoPrompts });
    }
  }
}

export function parseSalesVideos(text, product, { allowLegacy = false, profile, onlyIndex } = {}) {
  let items;
  try { items = readSalesVideoItems(text); } catch { throw new Error('Kịch bản video chưa đúng định dạng JSON.'); }
  const indices = onlyIndex === undefined ? [1, 2, 3] : [onlyIndex];
  if (!Array.isArray(items) || items.length !== indices.length) {
    throw new Error(onlyIndex === undefined ? 'Kịch bản cần đúng 3 prompt video.' : `Kịch bản cần đúng 1 prompt cho Video ${onlyIndex}.`);
  }
  return items.map((item, position) => {
    const index = indices[position];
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
      if (!shortLines(item.slots, fields.length, 400) || item.slots.some(slot => /["“”{}\[\]]/u.test(slot))) {
        throw Object.assign(new Error(`Kịch bản video 1 cần điền đủ ${fields.length} ô biến thoại theo mẫu.`), { code: 'VIDEO_ONE_DIALOGUE' });
      }
      let slotIndex = 0;
      voice = template.replace(dialogueSlotPattern, () => item.slots[slotIndex++].trim());
    }
    if (index === 1) {
      const wordLimit = getVideoOneWordLimit(product.template.index);
      const count = voice ? voice.trim().split(/\s+/u).length : 0;
      const exact = exactVideoOneLength(product);
      if (exact ? count !== wordLimit : count > wordLimit) {
        const limit = exact ? `Mẫu 15 cần đúng ${wordLimit} từ cho clip 10 giây.` : `Mẫu đã chọn cho phép tối đa ${wordLimit} từ.`;
        throw Object.assign(new Error(`Lời thoại Video 1 có ${count} từ. ${limit}`), { code: 'VIDEO_ONE_DIALOGUE' });
      }
    }
    const background = product.background === 'factory'
      ? ' Trong cảnh KOL, công nhân và dây chuyền có sẵn chỉ chuyển động nhẹ đúng công đoạn trong ảnh.'
      : product.background === 'product' ? ' Giữ nguyên địa điểm sử dụng và các chi tiết môi trường theo ảnh KOL.' : '';
    const shots = videoShotImages.map((image, shotIndex) => {
      const { shortStart } = videoShotOpenings[shotIndex];
      const shotNumber = shotIndex + 1;
      const sourceIndex = videoReferences[index - 1][image - 1];
      const scene = profile?.scenes[sourceIndex - 1];
      const stateLock = scene?.state ? ` Giữ đúng trạng thái của riêng ảnh này: ${scene.state.replace(/[.!?]+$/u, '')}.` : '';
      const contactLock = scene?.contact ? ` Giữ nguyên điểm nắm hoặc tựa trong ảnh: ${scene.contact.replace(/[.!?]+$/u, '')}.` : '';
      const recognitionLock = scene?.recognition ? ` ${scene.recognition.replace(/[.!?]+$/u, '')}.` : '';
      if (image === 1) {
        const motion = shotNumber === 1
          ? 'KOL nhìn ống kính, chớp mắt và gật nhẹ. Máy quay tiến nhẹ, giữ rõ mặt KOL và sản phẩm.'
          : 'KOL nhìn ống kính và nói tiếp, khẽ nghiêng đầu. Máy quay giữ ổn định.';
        const gesture = scene?.action ? ` ${scene.action.replace(/[.!?]+$/u, '')}.` : '';
        const hands = scene && !scene.action ? ' Giữ sản phẩm và tay ở nguyên tư thế.' : '';
        return `${shotNumber}. ẢNH ${image} (KOL). ${shortStart}${stateLock}${contactLock}${recognitionLock} ${motion}${gesture}${hands} Giữ KOL trong khung suốt shot, giữ cách tương tác với sản phẩm theo ảnh. ${legacyLipSync}${background}`;
      }
      const cutaway = cinema?.[image - 2];
      let action = cutaway?.action?.trim() ?? 'Giữ cảnh trám suốt shot, chỉ tiếp tục chuyển động có căn cứ trong ảnh.';
      if (scene) {
        action = scene.action ? scene.action.replace(/[.!?]+$/u, '') + '.'
          : 'Giữ sản phẩm và tay ở nguyên tư thế theo ảnh. Tạo chuyển động bằng máy quay và ánh sáng.';
      }
      const direction = hasDirections
        ? cutawayDirection(cutaway, defaultCutawayCinematography[shotNumber].vfx)
        : (cutaway ?? '').trim();
      return `${shotNumber}. ẢNH ${image}. ${shortStart}${stateLock}${contactLock}${recognitionLock} ${action} ${direction}`.trimEnd();
    }).join('\n');
    const delivery = index === 3 ? videoReviewDelivery : videoDefaultDelivery;
    const isolation = profile ? videoReferenceIsolation : '';
    const prompt = `${videoLook}\n\nCắt thẳng theo thứ tự:\n${shots}\n\n${videoScaleLine}${isolation}\n\n${videoVoiceLine} ${delivery} ${continuousDialogueRule} ${videoAudio} Giữ nhãn có sẵn trên sản phẩm, không chèn phụ đề, bảng giá, sticker, logo mới hoặc giao diện mua hàng.\nLời thoại: “${voice}”`;
    const references = videoReferences[index - 1];
    return validateSalesVideoPrompt(withSalesVideoTexture(withSalesVideoScale(prompt, product, references), product, references), index, product);
  });
}
