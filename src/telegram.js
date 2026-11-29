import { openAsBlob } from 'node:fs';

const maxDocumentBytes = 50 * 1024 * 1024;

export function parseTelegramSettings(input, savedToken) {
  const chatId = typeof input?.chatId === 'string' ? input.chatId.trim() : '';
  if (!/^(?:-?\d{1,20}|@[a-zA-Z0-9_]{1,64})$/.test(chatId)) {
    throw new Error('Nhập Chat ID dạng số hoặc @username của nhóm hoặc kênh công khai.');
  }
  const token = (typeof input?.token === 'string' ? input.token.trim() : '') || savedToken;
  if (!token || !/^\d{1,20}:[a-zA-Z0-9_-]{20,128}$/.test(token)) {
    throw new Error('Nhập Bot Token hợp lệ từ BotFather.');
  }
  return { token, chatId };
}

export async function sendTelegramDocument(settings, item, fetchImpl = fetch) {
  const document = await openAsBlob(item.file, { type: 'video/mp4' });
  if (document.size > maxDocumentBytes) {
    throw new Error('Video vượt giới hạn 50 MB của Telegram Bot API.');
  }
  const body = new FormData();
  body.set('chat_id', settings.chatId);
  body.set('document', document, item.metadata.filename);
  body.set('disable_content_type_detection', 'true');

  const signal = AbortSignal.timeout(180_000);
  let response, result;
  try {
    response = await fetchImpl(`https://api.telegram.org/bot${settings.token}/sendDocument`, {
      method: 'POST', body, signal, redirect: 'error',
    });
    result = await response.json().catch(() => null);
  } catch {
    if (signal.aborted) throw new Error('Hết thời gian chờ Telegram. Hãy kiểm tra cuộc trò chuyện trước khi gửi lại.');
    throw new Error('Mất kết nối khi gửi Telegram. Hãy kiểm tra cuộc trò chuyện trước khi gửi lại.');
  }
  if (response.ok && result?.ok === true) return;
  if (signal.aborted) throw new Error('Hết thời gian chờ Telegram. Hãy kiểm tra cuộc trò chuyện trước khi gửi lại.');
  switch (result?.error_code ?? response.status) {
    case 401:
    case 404:
      throw new Error('Telegram từ chối Bot Token. Hãy kiểm tra lại trong Cài đặt.');
    case 400:
    case 403:
      throw new Error('Bot không gửi được vào cuộc trò chuyện. Hãy kiểm tra Chat ID và quyền gửi tệp của bot.');
    case 413:
      throw new Error('Video vượt giới hạn tải lên của Telegram Bot API.');
    case 429:
      throw new Error('Telegram đang giới hạn lượt gửi. Hãy thử lại sau.');
    default:
      throw new Error('Chưa xác nhận được đã gửi qua Telegram. Hãy kiểm tra cuộc trò chuyện trước khi gửi lại.');
  }
}
