import { spawn } from 'node:child_process';
import { access, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { parseFlowCredits, parseFlowCreditText } from './flow-accounts.js';

const FLOW_URL = 'https://flow.google.com/';
export function isFlowURL(input) { try { const url = new URL(input); return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') && ['flow.google.com', 'labs.google'].includes(url.hostname); } catch { return false; } }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function chromePath() {
  for (const candidate of ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe')]) {
    try { await access(candidate); return candidate; } catch {}
  }
  throw new Error('Chưa tìm thấy Google Chrome trên máy.');
}
export class FlowBrowser {
  constructor(accounts) { this.accounts = accounts; this.sessions = new Map(); this.opening = new Map(); }
  isOpen(id) { return this.sessions.get(id)?.browser.connected === true; }
  async connectProfile(profile) {
    const text = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'), [port, endpoint] = text.trim().split(/\r?\n/);
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535 || !/^\/devtools\/browser\/[a-z0-9-]+$/i.test(endpoint)) throw new Error('Chrome chưa sẵn sàng.');
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000), redirect: 'error' });
    const info = await response.json(), url = new URL(info.webSocketDebuggerUrl);
    if (!response.ok || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.protocol !== 'ws:' || url.port !== port || url.pathname !== endpoint) throw new Error('Kết nối hồ sơ Chrome không hợp lệ.');
    return puppeteer.connect({ browserWSEndpoint: url.href, defaultViewport: null });
  }
  async browser(id) {
    if (this.isOpen(id)) return this.sessions.get(id).browser;
    if (this.opening.has(id)) return this.opening.get(id);
    const opening = this.launch(id); this.opening.set(id, opening);
    try { return await opening; } finally { this.opening.delete(id); }
  }
  async launch(id) {
    const profile = await this.accounts.profile(id); let browser, child, launchError;
    try { browser = await this.connectProfile(profile); } catch {}
    if (!browser) {
      const executable = await chromePath(); await rm(path.join(profile, 'DevToolsActivePort'), { force: true });
      child = spawn(executable, [`--user-data-dir=${profile}`, '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--new-window', FLOW_URL], { stdio: 'ignore', windowsHide: false });
      child.once('error', () => { launchError = new Error('Không mở được cửa sổ Chrome cho Flow.'); });
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline && !launchError) {
        try { browser = await this.connectProfile(profile); break; } catch {}
        if (child.exitCode !== null) break;
        await delay(200);
      }
      if (!browser) { child.kill(); throw launchError ?? new Error('Chrome chưa kết nối được. Hãy đóng cửa sổ hồ sơ này rồi mở lại từ ứng dụng.'); }
    }
    const entry = { browser, child, credits: null, creditAt: 0 }; this.sessions.set(id, entry);
    browser.once('disconnected', () => { if (this.sessions.get(id) === entry) this.sessions.delete(id); });
    for (const page of await browser.pages()) this.observe(page, entry);
    browser.on('targetcreated', async target => { try { const page = await target.page(); if (page) this.observe(page, entry); } catch {} });
    return browser;
  }
  observe(page, entry) {
    page.on('response', async response => {
      try {
        const url = new URL(response.url());
        if (url.hostname !== 'aisandbox-pa.googleapis.com' || url.pathname !== '/v1/credits' || !response.ok() || Number(response.headers()['content-length']) > 65536) return;
        const bytes = await response.buffer(); if (bytes.length > 65536) return;
        const credits = parseFlowCredits(JSON.parse(bytes.toString('utf8')));
        if (credits !== null) { entry.credits = credits; entry.creditAt = Date.now(); }
      } catch {}
    });
  }
  async page(id) {
    const browser = await this.browser(id), pages = await browser.pages();
    let page = pages.find(page => !page.isClosed() && isFlowURL(page.url()));
    if (!page) { page = await browser.newPage(); await page.goto(FLOW_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
    return page;
  }
  async open(id) { const page = await this.page(id); await page.bringToFront(); return { opened: true }; }
  async check(id) {
    const page = await this.page(id), entry = this.sessions.get(id); entry.credits = null; entry.creditAt = 0;
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    if (!isFlowURL(page.url())) return { loggedIn: false, credits: null };
    const session = await page.evaluate(async () => {
      const findToken = (value, depth = 0) => value && depth < 5 && typeof value === 'object' && (typeof value.access_token === 'string' && !!value.access_token || typeof value.accessToken === 'string' && !!value.accessToken || Object.values(value).some(item => findToken(item, depth + 1)));
      const paths = location.hostname === 'flow.google.com' ? ['/api/auth/session', '/fx/api/auth/session'] : ['/fx/api/auth/session', '/api/auth/session'];
      for (const path of paths) {
        try {
          const response = await fetch(path, { credentials: 'include', signal: AbortSignal.timeout(10000) });
          if ([403, 429].includes(response.status)) return { loggedIn: false, verificationRequired: true };
          if (!response.ok) continue; const text = await response.text(); if (text.length > 65536) continue;
          const value = JSON.parse(text); if (findToken(value)) return { loggedIn: true, email: value.user?.email ?? value.email };
        } catch {}
      }
      return { loggedIn: false };
    });
    if (!session.loggedIn) return { ...session, credits: null };
    await page.waitForSelector('flow-account-panel, .flow-account-panel-overlay, .credits-count, [aria-label*="Google Account"], [aria-label*="Google account"], [data-ogsr-up]', { timeout: 6000 }).catch(() => {});
    await page.evaluate(() => {
      if (document.querySelector('flow-account-panel, .flow-account-panel-overlay')) return;
      const button = document.querySelector('[aria-label*="Google Account"], [aria-label*="Google account"], [aria-label*="Tài khoản Google"], button[class*="account"], [data-ogsr-up]'); button?.click();
    });
    if (entry.credits === null) await page.waitForFunction(() => document.querySelector('.credits-count')?.textContent?.trim() || document.querySelector('flow-account-panel, .flow-account-panel-overlay')?.textContent?.match(/\d[\d,.\s]*\s*credits?/i), { timeout: 4000 }).catch(() => {});
    const panel = await page.evaluate(() => {
      const root = document.querySelector('flow-account-panel, .flow-account-panel-overlay');
      const text = root?.textContent ?? '', creditElement = document.querySelector('.credits-count');
      const credits = creditElement?.textContent ?? text.match(/\d[\d,.\s]*\s*(?:(?:google\s+flow|ai)\s+)?credits?/i)?.[0];
      const labels = [...document.querySelectorAll('[aria-label*="@"], [title*="@"]')].map(element => (element.getAttribute('aria-label') ?? '') + ' ' + (element.getAttribute('title') ?? '')).join(' ');
      return { credits: credits ? String(credits).trim() : null, email: (text + ' ' + labels).match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0] };
    });
    const uiCredit = panel.credits && /^\d[\d,.\s]*$/.test(panel.credits) ? parseFlowCreditText(panel.credits + ' credits') : parseFlowCreditText(panel.credits);
    return { ...session, email: session.email ?? panel.email, credits: entry.credits ?? uiCredit };
  }
  async close(id) {
    await this.opening.get(id)?.catch(() => {});
    let browser = this.sessions.get(id)?.browser;
    if (!browser) { try { browser = await this.connectProfile(await this.accounts.profile(id)); } catch { return; } }
    await browser.close(); this.sessions.delete(id);
  }
  async closeAll() { await Promise.allSettled([...new Set([...this.sessions.keys(), ...this.opening.keys()])].map(id => this.close(id))); }
}
