"""Call the installed gflow CLI with UTF-8 JSON input, preserving long prompts."""
import _thread
import json
import sys
import threading

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
request = json.loads(sys.stdin.buffer.readline(32 * 1024 * 1024))
args = request.get("args")
if not isinstance(args, list) or not all(isinstance(arg, str) for arg in args):
    raise ValueError("Expected CLI arguments")


def cancel_listener():
    for line in sys.stdin:
        if line.strip() == "cancel":
            _thread.interrupt_main()
            return


threading.Thread(target=cancel_listener, daemon=True).start()

if len(args) > 1 and args[0] == 'video' and args[1] in ('t2v', 'i2v', 'r2v'):
    from gflow_progress import install_video_progress
    from gflow_video_recovery import install_video_recovery

    def emit_progress(percent):
        sys.stderr.write('STUDIO_FLOW_PROGRESS ' + json.dumps({'percent': percent}) + '\n')
        sys.stderr.flush()

    install_video_progress(emit_progress)
    install_video_recovery()

if args[:2] == ['credits', 'user']:
    import asyncio

    from gflow_cli import cli_credits
    from gflow_cli.api.transports import migrated_composer
    from gflow_cli.auth.verification import find_emails

    account_email = None
    refresh_epoch_seconds = None
    rpc_reply = migrated_composer.rpc_reply
    read_credits = migrated_composer.read_credits
    inspect_profile = cli_credits.inspect_profile

    async def read_balance_reply(page, rpcid, *args, **kwargs):
        global refresh_epoch_seconds
        payload = await rpc_reply(page, rpcid, *args, **kwargs)
        if rpcid == migrated_composer.CREDITS_RPC:
            # Flow includes the next refresh as [epoch seconds, nanos] in slot 6.
            refresh = payload[6] if isinstance(payload, list) and len(payload) > 6 else None
            seconds = refresh[0] if isinstance(refresh, list) and refresh else None
            refresh_epoch_seconds = seconds if type(seconds) is int and seconds > 0 else None
        return payload

    async def read_credits_with_email(page, **kwargs):
        global account_email
        balance = await read_credits(page, **kwargs)
        if page.url == 'https://flow.google.com/':
            try:
                labels = await asyncio.wait_for(page.locator('a[href*="SignOutOptions"]').evaluate_all(
                    '(links) => links.map(link => link.getAttribute("aria-label") || "")'
                ), timeout=2)
                addresses = {address.lower() for label in labels for address in find_emails(label)}
                if len(addresses) == 1:
                    account_email = addresses.pop()
            except Exception:
                pass  # A missing account label must not discard a valid balance.
        return balance

    async def inspect_credit_profile(*args, **kwargs):
        result = await inspect_profile(*args, **kwargs)
        return {**result, 'email': account_email or result.get('email'), 'refresh_epoch_seconds': refresh_epoch_seconds}

    migrated_composer.rpc_reply = read_balance_reply
    migrated_composer.read_credits = read_credits_with_email
    cli_credits.inspect_profile = inspect_credit_profile

from gflow_cli.cli import main

main(args=args, prog_name="gflow")
