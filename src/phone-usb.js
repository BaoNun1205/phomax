import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/phone-usb.ps1', import.meta.url));

async function usbCommand(action, deviceId, file) {
  if (process.platform !== 'win32') throw new Error('Gửi qua USB hiện hỗ trợ Phomax trên Windows.');
  let stdout;
  try {
    ({ stdout } = await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, action
    ], {
      windowsHide: true,
      timeout: action === 'list' ? 15_000 : 180_000,
      env: { ...process.env, PHOMAX_USB_DEVICE: deviceId ?? '', PHOMAX_USB_FILE: file ?? '' }
    }));
  } catch (error) {
    if (action === 'send' && error.killed) throw new Error('Chưa xác nhận được kết quả gửi qua USB. Hãy kiểm tra thư mục Movies trên điện thoại.');
    throw new Error('Không gọi được dịch vụ truyền tệp USB của Windows.');
  }
  const result = JSON.parse(stdout);
  if (result.error) throw new Error(result.error);
  return result;
}

export const phoneUsb = {
  list: () => usbCommand('list'),
  send: (deviceId, file) => usbCommand('send', deviceId, file)
};
