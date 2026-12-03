export function validatePrompts(prompts) {
  if (!Array.isArray(prompts) || !prompts.length || prompts.length > 50) throw new Error('Nhập từ 1 đến 50 prompt.');
  if (prompts.some(prompt => typeof prompt !== 'string' || !prompt.trim() || prompt.length > 100_000)) throw new Error('Mỗi ô prompt từ 1 đến 100.000 ký tự.');
  prompts = prompts.map(prompt => prompt.trim());
  if (prompts.reduce((length, prompt) => length + prompt.length, 0) > 500_000) throw new Error('Tổng prompt tối đa 500.000 ký tự.');
  return prompts;
}

export function isFlowVideoDownloadError(item) {
  return item?.status === 'error' && (item.attempts?.at(-1)?.kind === 'MediaDownloadError' ||
    /\(MediaDownloadError, mã 6\)/u.test(item.error ?? ''));
}

const projectTasks = {
  writing: ['terminal', 'Đang viết prompt ảnh'],
  writingVideos: ['terminal', 'Đang viết prompt video'],
  generating: ['image', 'Đang tạo ảnh'],
  generatingVideos: ['video', 'Đang tạo video'],
  queuedPreparation: ['terminal', 'Chờ lượt viết prompt ảnh'],
  queuedImages: ['image', 'Chờ lượt tạo ảnh'],
  queuedVideoPrompts: ['terminal', 'Chờ lượt viết prompt video'],
  queuedVideos: ['video', 'Chờ lượt tạo video'],
  imageWork: ['image', 'Đang xử lý ảnh'],
  videoWork: ['video', 'Đang xử lý tệp Flow'],
  enhancingVideo: ['video-enhance', 'Đang xóa logo và nâng lên Ultra HD'],
  queuedVideoEnhancement: ['video-enhance', 'Chờ lượt xóa logo và nâng lên Ultra HD'],
  updating: ['terminal', 'Đang cập nhật dự án'],
  deleting: ['terminal', 'Đang xóa dự án']
};

export function updateProjectAction(button, status, blocked = false) {
  const task = Object.hasOwn(projectTasks, status) ? projectTasks[status] : null;
  const [icon, title] = task || ['trash', button.dataset.deleteLabel ?? ''];
  if (button.title !== title || !button.firstElementChild) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const use = document.createElementNS(ns, 'use');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    use.setAttribute('href', '#i-' + icon);
    svg.append(use);
    button.replaceChildren(svg);
    button.title = title;
    button.setAttribute('aria-label', title);
  }
  button.classList.toggle('project-task-indicator', Boolean(task));
  button.classList.toggle('project-task-running', Boolean(task) && !status.startsWith('queued'));
  button.disabled = Boolean(task || blocked || !title);
  button.hidden = !title;
}

export function videoDialogueWordCount(prompt) {
  const line = prompt.match(/^Lời thoại:[ \t]*(.+)$/mu)?.[1]
    ?? prompt.match(/^Lời thoại nguyên văn để đối chiếu \(không đọc phần này\):[ \t]*(.+)$/mu)?.[1]
    ?? prompt.match(/^### 5\.[ \t][\s\S]*?(?=^### 6\.[ \t])/mu)?.[0].match(/[“"]([^”"\r\n]+)[”"]/u)?.[1];
  const dialogue = line?.trim().replace(/^[“"]\s*|\s*[”"]$/gu, '');
  return dialogue ? dialogue.split(/\s+/u).length : 0;
}
