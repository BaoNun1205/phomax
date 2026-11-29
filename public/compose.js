export function validatePrompts(prompts) {
  if (!Array.isArray(prompts) || !prompts.length || prompts.length > 50) throw new Error('Nhập từ 1 đến 50 prompt.');
  if (prompts.some(prompt => typeof prompt !== 'string' || !prompt.trim() || prompt.length > 100_000)) throw new Error('Mỗi ô prompt từ 1 đến 100.000 ký tự.');
  prompts = prompts.map(prompt => prompt.trim());
  if (prompts.reduce((length, prompt) => length + prompt.length, 0) > 500_000) throw new Error('Tổng prompt tối đa 500.000 ký tự.');
  return prompts;
}
