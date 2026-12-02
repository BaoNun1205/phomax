"""Read Flow's displayed video percentage; emit numbers only, never page content."""
import asyncio
from contextlib import suppress
from functools import wraps
from urllib.parse import urlsplit


VIDEO_PROGRESS_JS = r"""() => {
  const pending = [...document.querySelectorAll('flow-video-tile flow-pending-tile')]
    .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  // shortcut: this app creates one fresh Flow project per video; suppress ambiguous tiles.
  if (pending.length !== 1) return null;
  const values = [...pending[0].querySelectorAll('.loading-percentage, [role="progressbar"][aria-valuenow]')]
    .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
    .map(el => {
      const aria = el.getAttribute('aria-valuenow');
      const text = aria === null ? el.textContent.trim() : aria.trim() + '%';
      if (!/^\d{1,3}(?:[.,]\d+)?\s*[%％]$/.test(text)) return null;
      const value = Number(text.replace(/[%％\s]/g, '').replace(',', '.'));
      return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
    }).filter(value => value !== null);
  return values.length && values.every(value => value === values[0]) ? values[0] : null;
}"""


async def watch_video_progress(page, project_id, emit):
    previous = None
    while True:
        percent = None
        try:
            parts = urlsplit(page.url).path.split('/')
            on_project = any(parts[i:i + 2] == ['project', project_id] for i in range(len(parts)))
            if urlsplit(page.url).hostname in ('flow.google.com', 'labs.google') and on_project:
                percent = await asyncio.wait_for(page.evaluate(VIDEO_PROGRESS_JS), timeout=2)
            if type(percent) not in (int, float) or not 0 <= percent <= 100:
                percent = None
        except Exception:
            # Navigation, missing selectors and closed pages must never fail a paid generation.
            percent = None
        if percent != previous:
            emit(percent)
            previous = percent
        await asyncio.sleep(1)


def install_video_progress(emit):
    from gflow_cli.api.transports.ui_automation_video import VideoGenerationMixin

    original = VideoGenerationMixin._generate_video_locked

    @wraps(original)
    async def generate(self, *args, **kwargs):
        # The worker reads DOM progress only on gflow's browser-driven video path.
        page, project_id = self._page, kwargs.get('project_id')
        observer = asyncio.create_task(watch_video_progress(page, project_id, emit)) if page and project_id else None
        try:
            return await original(self, *args, **kwargs)
        finally:
            if observer:
                observer.cancel()
                with suppress(asyncio.CancelledError, Exception):
                    await observer

    VideoGenerationMixin._generate_video_locked = generate
