import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const AGY_MODELS = [
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-xhigh',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-low',
  'gemini-3.8-flash-high',
  'gemini-3.8-flash-medium',
  'gemini-3.8-flash-low',
  'claude-sonnet-4-6',
  'claude-opus-4-6-thinking',
  'gpt-oss-120b-medium',
];

export const DEFAULT_AGY_MODEL = 'gemini-4-hydrogen-high';

async function exists(filePath) {
  try { await access(filePath); return true; }
  catch { return false; }
}

/**
 * Locate the installed Antigravity CLI (`agy.exe` / `agy`) binary.
 */
export async function findAgyCli() {
  const exeName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const candidates = [
    path.join(os.homedir(), '.gemini', 'bin', exeName),
    ...(process.env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, exeName)),
  ];
  for (const executable of [...new Set(candidates)]) {
    if (!(await exists(executable))) continue;
    let version = null;
    try {
      const { stdout } = await execFileAsync(executable, ['--version'], { windowsHide: true, timeout: 10_000 });
      version = stdout.trim() || null;
    } catch {}
    return { executable, version };
  }
  return null;
}

/**
 * Inspect whether Antigravity CLI (`agy`) is installed on this machine.
 */
export async function agyCliStatus() {
  const cli = await findAgyCli();
  return {
    installed: Boolean(cli),
    version: cli?.version ?? null,
    executable: cli?.executable ?? null,
    ready: Boolean(cli),
  };
}

function decodeImageDataUrl(dataUrl) {
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(dataUrl);
  if (!match) throw new Error('Ảnh tham chiếu gửi sang Antigravity CLI không hợp lệ.');
  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  return { ext, bytes: Buffer.from(match[2], 'base64') };
}

function formatAgyError(rawMessage) {
  const text = String(rawMessage || '').trim();
  if (/429|RESOURCE_EXHAUSTED|quota|rate limit|capacity/i.test(text)) {
    return `Antigravity CLI đang chạm giới hạn lượt hoặc công suất. Hãy thử lại sau hoặc đổi model. (${text.slice(0, 200)})`;
  }
  if (/auth|unauthenticated|login|sign in/i.test(text)) {
    return 'Antigravity CLI chưa đăng nhập. Hãy mở `agy` trong terminal để đăng nhập.';
  }
  return `Antigravity CLI không hoàn tất câu trả lời: ${text.slice(0, 350) || 'Lỗi không xác định.'}`;
}

/**
 * Execute a structured prompt (instructions + multi-part text/images) via headless Antigravity CLI (`agy`).
 */
export async function askAgyCli(payload, signal, update = () => {}, options = {}) {
  signal?.throwIfAborted?.();
  const cli = await findAgyCli();
  if (!cli) {
    throw new Error('Chưa tìm thấy Antigravity CLI (agy) trên máy.');
  }

  const model = AGY_MODELS.includes(options.model) ? options.model : DEFAULT_AGY_MODEL;
  const tempRoot = options.tempRoot ?? path.join(os.tmpdir(), 'phomax-agy');
  const workDir = path.join(tempRoot, `agy-${randomUUID()}`);
  await mkdir(workDir, { recursive: true });

  let imageCount = 0;
  const textSections = [];
  const attachedFiles = [];

  try {
    const instructions = [
      typeof payload?.instructions === 'string' ? payload.instructions.trim() : '',
      'QUY TẮC THỰC THI BẮT BUỘC:\n- Chỉ đọc các tệp được liệt kê bằng công cụ đọc file (`read_file` / `view_file`); không chạy lệnh shell, không sửa hoặc tạo tệp mới.\n- Các ảnh đính kèm tương ứng chính xác theo thứ tự ẢNH 1, ẢNH 2, ... như trong `user_input.md`.\n- Chỉ trả đúng nội dung hoặc JSON thuần theo yêu cầu trong `instructions.md`, không thêm lời giải thích bên ngoài.',
    ].filter(Boolean).join('\n\n');
    const instructionsFile = path.join(workDir, 'instructions.md');
    await writeFile(instructionsFile, instructions, 'utf8');

    const messages = Array.isArray(payload?.input) ? payload.input : [];
    for (const message of messages) {
      const rolePrefix = message?.role === 'assistant' ? '[Trợ lý trước đó]\n' : '';
      const parts = Array.isArray(message?.content) ? message.content : typeof message?.content === 'string' ? [{ type: 'input_text', text: message.content }] : [];
      const lineParts = [];
      for (const part of parts) {
        if (part?.type === 'input_text' && typeof part.text === 'string' && part.text.trim()) {
          lineParts.push(part.text);
        } else if (part?.type === 'input_image' && typeof part.image_url === 'string') {
          const { ext, bytes } = decodeImageDataUrl(part.image_url);
          const idx = ++imageCount;
          const filename = `ref-${String(idx).padStart(2, '0')}.${ext}`;
          const filePath = path.join(workDir, filename);
          await writeFile(filePath, bytes);
          attachedFiles.push({ idx, filePath });
          lineParts.push(`[ẢNH ${idx}: ${filePath}]`);
        }
      }
      if (lineParts.length) textSections.push(rolePrefix + lineParts.join('\n\n'));
    }

    const userInputFile = path.join(workDir, 'user_input.md');
    const userInputText = textSections.join('\n\n');
    if (!userInputText.trim()) throw new Error('Nội dung gửi cho Antigravity CLI bị trống.');
    await writeFile(userInputFile, userInputText, 'utf8');

    const filesToRead = [instructionsFile, userInputFile, ...attachedFiles.map(item => item.filePath)];
    const shortPrompt = [
      'Đọc đồng thời các tệp sau bằng công cụ đọc file (không chạy lệnh shell, không sửa/tạo file):',
      ...filesToRead.map(file => `- ${file}`),
      'Thực hiện đúng toàn bộ hướng dẫn trong instructions.md đối với nội dung trong user_input.md và các ảnh ref-XX theo đúng thứ tự ẢNH 1, ẢNH 2... Chỉ xuất câu trả lời cuối cùng đúng định dạng yêu cầu.',
    ].join('\n');

    const args = [
      '--output-format', 'stream-json',
      '--model', model,
      '--mode', 'plan',
      '--dangerously-skip-permissions',
      '-p', shortPrompt,
    ];

    return await new Promise((resolve, reject) => {
      const child = spawn(cli.executable, args, {
        cwd: workDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      let stdoutBuffer = '';
      let stderrText = '';
      let currentStepIndex = -1;
      let stepText = '';
      let finalResult = null;
      let conversationId = '';
      let settled = false;

      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        signal?.removeEventListener?.('abort', onAbort);
        if (err) reject(err);
        else resolve(value);
      };

      const onAbort = () => {
        try { child.kill('SIGTERM'); } catch {}
        finish(signal?.reason instanceof Error ? signal.reason : new Error('Đã dừng tác vụ Antigravity CLI.'));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener?.('abort', onAbort, { once: true });

      const timeoutId = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch {}
        finish(new Error('Antigravity CLI xử lý quá thời gian (5 phút).'));
      }, 300_000);

      const handleLine = line => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) return;
        let payloadLine;
        try { payloadLine = JSON.parse(trimmed); }
        catch { return; }

        if (payloadLine.conversation_id) conversationId = payloadLine.conversation_id;

        if (payloadLine.event === 'step_update' && payloadLine.step_update) {
          const step = payloadLine.step_update;
          if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
            if (step.step_index !== currentStepIndex) {
              currentStepIndex = step.step_index;
              stepText = '';
            }
            stepText += step.text_delta;
            if (stepText.length > 200_000) {
              try { child.kill('SIGTERM'); } catch {}
              finish(new Error('Phản hồi Antigravity CLI vượt 200.000 ký tự.'));
              return;
            }
            update(stepText);
          }
        } else if (payloadLine.event === 'result' && payloadLine.result) {
          finalResult = payloadLine.result;
        }
      };

      child.stdout.setEncoding('utf8').on('data', chunk => {
        stdoutBuffer += chunk;
        let nl;
        while ((nl = stdoutBuffer.indexOf('\n')) !== -1) {
          const line = stdoutBuffer.slice(0, nl);
          stdoutBuffer = stdoutBuffer.slice(nl + 1);
          handleLine(line);
        }
      });

      child.stderr.setEncoding('utf8').on('data', chunk => {
        if (stderrText.length < 16384) stderrText += chunk;
      });

      child.once('error', error => finish(new Error(`Không khởi chạy được Antigravity CLI: ${error.message}`)));
      child.once('close', code => {
        if (stdoutBuffer.trim()) handleLine(stdoutBuffer);
        if (settled) return;
        if (finalResult && finalResult.status && finalResult.status !== 'SUCCESS') {
          finish(new Error(formatAgyError(finalResult.error || finalResult.response || stderrText || finalResult.status)));
          return;
        }
        const text = (typeof finalResult?.response === 'string' && finalResult.response.trim() ? finalResult.response : stepText).trim();
        if (code !== 0 && !text) {
          finish(new Error(formatAgyError(stderrText || `Exit code ${code}`)));
          return;
        }
        if (!text) {
          finish(new Error('Antigravity CLI chưa trả về nội dung hoàn tất.'));
          return;
        }
        finish(null, { text, model: `agy:${model}`, responseId: conversationId || randomUUID() });
      });
    });
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
