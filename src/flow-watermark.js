import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const run = promisify(execFile);

function watermarkRemoverScript() {
  const defaultPath = 'D:\\Phomai\\tools\\gemini-watermark-remover\\bin\\gwr.mjs';
  const script = process.env.GWR_CLI_PATH || (existsSync(defaultPath) ? defaultPath : path.resolve(import.meta.dirname, '../../tools/gemini-watermark-remover/bin/gwr.mjs'));
  if (!existsSync(script)) throw new Error('Không tìm thấy công cụ xóa logo.');
  return script;
}

export async function cleanWatermarkImage(input, output) {
  const args = [watermarkRemoverScript(), 'remove', input, '--output', output, '--json'];
  if (!process.env.GWR_CLI_PATH) args.push('--flow-image');
  const { stdout } = await run(process.execPath, args, {
    windowsHide: true, timeout: 120_000, maxBuffer: 2 * 1024 * 1024
  });
  const report = JSON.parse(stdout);
  if (report.kind !== 'image' || typeof report.meta?.applied !== 'boolean') throw new Error('Công cụ xóa logo không trả báo cáo ảnh hợp lệ.');
  return report.meta;
}

export function cleanWatermarkFrames(input, output, reportProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [watermarkRemoverScript(), 'remove', input, '--output', output, '--video-frame-regions', '--json'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || 'D:\\Phomai\\tools\\playwright-browsers' }
    });
    let stdout = '', stderr = '', percent = 0;
    child.stdout.setEncoding('utf8').on('data', data => {
      stdout += data;
      if (stdout.length > 8 * 1024 * 1024) {
        child.kill();
        reject(new Error('Báo cáo vùng logo quá lớn.'));
      }
    });
    createInterface({ input: child.stderr }).on('line', line => {
      const match = /^\[video\] (\d{1,3})%/.exec(line);
      if (!match) { stderr = (stderr + line + '\n').slice(-1000); return; }
      const next = Math.min(90, Math.floor(Number(match[1]) * 0.9));
      if (next > percent) { percent = next; reportProgress(percent); }
    });
    child.once('error', reject);
    child.once('close', code => {
      if (code !== 0) { reject(new Error(stderr.trim() || `gwr exit ${code}`)); return; }
      try {
        const regions = JSON.parse(stdout).meta?.frameRegions;
        if (!Array.isArray(regions)) throw new Error();
        resolve(regions);
      } catch { reject(new Error('Bộ xóa logo thiếu dữ liệu vị trí theo khung hình.')); }
    });
  });
}

async function probeVideo(file) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=width,height,pix_fmt,color_range,color_space,color_transfer,color_primaries:frame=best_effort_timestamp_time:format=start_time',
    '-of', 'json', file
  ], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  const result = JSON.parse(stdout);
  const frames = result.frames?.map(frame => Number(frame.best_effort_timestamp_time)) ?? [];
  if (!result.streams?.[0] || !frames.length || frames.some((time, index) => !Number.isFinite(time) || index && time <= frames[index - 1])) {
    throw new Error('Không xác định được thứ tự khung hình của video.');
  }
  return { video: result.streams[0], frames, start: Number(result.format?.start_time ?? 0) };
}

function commandTime(frames, index) {
  // Start midway between frames to allow for rounding to the filter time base.
  return (index ? (frames[index - 1] + frames[index]) / 2 - frames[0] : 0).toFixed(6);
}

function maskCommands(regions, frames, { width, height }) {
  const offscreen = '-2 -2 2 2';
  let last = offscreen, hasRegion = false;
  const commands = [];
  for (const [index, region] of regions.entries()) {
    let coords = offscreen;
    if (region !== null) {
      if (!Array.isArray(region) || region.length !== 4 || !region.every(Number.isInteger)) throw new Error('Vùng logo không hợp lệ.');
      // Align the mask to chroma samples so pixels outside it are copied exactly.
      const [left, top, right, bottom] = region;
      const x = Math.max(0, Math.floor(left / 2) * 2), y = Math.max(0, Math.floor(top / 2) * 2);
      const w = Math.min(width, Math.ceil(right / 2) * 2) - x, h = Math.min(height, Math.ceil(bottom / 2) * 2) - y;
      if (w <= 0 || h <= 0 || w === width && h === height) throw new Error('Vùng logo nằm ngoài phạm vi xử lý.');
      coords = `${x} ${y} ${w} ${h}`;
      hasRegion = true;
    }
    if (coords === last) continue;
    last = coords;
    const values = coords.split(' ');
    commands.push(`${commandTime(frames, index)} ${['x', 'y', 'w', 'h'].map((key, i) => `[enter] drawbox@logo ${key} ${values[i]}`).join(', ')};`);
  }
  if (!hasRegion) throw new Error('Bộ xóa logo chưa xử lý được vùng nào trong video này.');
  return commands.join('\n');
}

function timestampCommands(source, cleaned) {
  const commands = [];
  let previous = 0;
  for (const [index, time] of cleaned.entries()) {
    const timestamp = Math.round((source[index] - source[0]) * 1_000_000);
    const offset = timestamp - Math.round((time - cleaned[0]) * 1_000_000);
    if (offset === previous) continue;
    previous = offset;
    commands.push(`${commandTime(cleaned, index)} [enter] setpts@align expr PTS+(${offset});`);
  }
  return commands.join('\n');
}

export async function composeLosslessWatermark(input, cleaned, regions, workDir, output) {
  const [source, patch] = await Promise.all([probeVideo(input), probeVideo(cleaned)]);
  const { video, frames } = source;
  if (video.pix_fmt !== 'yuv420p' || patch.video.pix_fmt !== 'yuv420p' || video.width !== patch.video.width || video.height !== patch.video.height) {
    throw new Error('Bản lossless cần video YUV 4:2:0 8-bit và cùng độ phân giải ở cả hai bản.');
  }
  if (regions.length !== frames.length || frames.length !== patch.frames.length) throw new Error('Số khung hình bản xóa logo khác bản nguồn.');
  await writeFile(path.join(workDir, 'regions.txt'), maskCommands(regions, frames, video), { flag: 'wx' });
  const timing = timestampCommands(frames, patch.frames);
  if (timing) await writeFile(path.join(workDir, 'timestamps.txt'), timing, { flag: 'wx' });

  const offset = Number.isFinite(source.start) ? frames[0] - source.start : 0;
  const align = timing ? ',sendcmd=f=timestamps.txt,setpts@align=PTS' : '';
  const filters = [
    '[0:v:0]settb=AVTB,setpts=PTS-STARTPTS,split[base][clock]',
    "[clock]format=gray,lut=y=0,sendcmd=f=regions.txt,drawbox@logo=x=-2:y=-2:w=2:h=2:c=white:t=fill,lut=y='if(gt(val,0),maxval,0)',setrange=full[mask]",
    `[1:v:0]settb=AVTB,setpts=PTS-STARTPTS${align}[cleaned]`,
    '[cleaned][mask]alphamerge=ts_sync_mode=nearest[patch]',
    `[base][patch]overlay=format=yuv420:alpha=straight:ts_sync_mode=nearest,setpts=PTS+${offset.toFixed(6)}/TB[out]`
  ];
  const colors = ['color_range', 'color_space', 'color_transfer', 'color_primaries'].flatMap((key, index) => {
    const value = video[key];
    return value && !['unknown', 'reserved', 'unspecified'].includes(value) ? [['-color_range', '-colorspace', '-color_trc', '-color_primaries'][index], value] : [];
  });
  await run('ffmpeg', [
    '-hide_banner', '-v', 'error', '-nostdin', '-n', '-i', input, '-i', cleaned,
    '-filter_complex', filters.join(';'), '-map', '[out]', '-map', '0:a?', '-map_metadata', '0',
    '-fps_mode', 'passthrough', '-enc_time_base:v', 'filter', '-c:v', 'libx264', '-crf', '0', '-preset', 'veryfast',
    '-pix_fmt', 'yuv420p', ...colors, '-c:a', 'copy', '-movflags', '+faststart', output
  ], { cwd: workDir, windowsHide: true });
}
