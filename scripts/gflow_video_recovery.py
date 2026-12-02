"""Classify timeouts inside gflow's guarded pre-submit video steps."""
from functools import wraps

from gflow_cli.api.client import FlowApiClient
from gflow_cli.api.transports import agent_only_composer, migrated_composer
from gflow_cli.errors import TransportTimeoutError, nothing_submitted
from playwright.async_api import TimeoutError as PlaywrightTimeoutError


class VideoPreparationTimeoutError(TransportTimeoutError):
    pass


def guard_video_setup(action, step):
    @wraps(action)
    async def guarded(*args, **kwargs):
        try:
            return await action(*args, **kwargs)
        except (TimeoutError, PlaywrightTimeoutError, TransportTimeoutError) as exc:
            raise VideoPreparationTimeoutError(
                detail=f"Timed out {step} before sending a video generation request",
                charged="no",
            ) from exc

    return guarded


class VideoPreparation(nothing_submitted):
    def __init__(self, sent=None):
        super().__init__(sent=sent)
        self.submit_seen = sent

    def __exit__(self, exc_type, exc, traceback):
        super().__exit__(exc_type, exc, traceback)
        if isinstance(exc, (TimeoutError, PlaywrightTimeoutError)) and not (
            self.submit_seen is not None and self.submit_seen()
        ):
            raise VideoPreparationTimeoutError(
                detail="Timed out while preparing video before sending a generation request",
                charged="no",
            ) from exc


def install_video_recovery():
    # This worker runs one video command. Opening the session and creating its empty
    # project both precede the generation request in gflow 0.110.0.
    FlowApiClient.__aenter__ = guard_video_setup(FlowApiClient.__aenter__, "opening the Flow session")
    FlowApiClient.create_project = guard_video_setup(FlowApiClient.create_project, "creating the Flow project")

    # These contexts already watch for an accidental submit while editing.
    migrated_composer.nothing_submitted = VideoPreparation
    agent_only_composer.nothing_submitted = VideoPreparation
