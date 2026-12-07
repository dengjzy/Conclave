"""Verify Freehand's browser picker, transcript replay and native resume."""
import argparse
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright

SCRIPTS = Path(__file__).resolve().parent
SHIM = SCRIPTS.parents[3] / "packages/core/src/agents/freehand/fixtures/fake-freehand.mjs"
FIRST = "Freehand browser first turn"
SECOND = "Freehand browser resumed turn"
SESSION = "20261207-221055-2c14bb"


def sandbox(*args, env=None):
    return subprocess.check_output(["node", str(SCRIPTS / "sandbox.mjs"), *map(str, args)], text=True, env=env)


def rpc(page, url, method, params=None):
    return page.evaluate("""([url, method, params]) => new Promise((resolve, reject) => {
      const ws = new WebSocket(url)
      ws.onerror = () => reject(new Error(`${method}: WebSocket failed`))
      ws.onopen = () => ws.send(JSON.stringify({jsonrpc: '2.0', id: 1, method, params}))
      ws.onmessage = ({data}) => {
        const {id, error, result} = JSON.parse(data)
        if (id !== 1) return
        ws.close()
        if (error) reject(new Error(`${method}: ${JSON.stringify(error)}`))
        else resolve(result)
      }
    })""", [url, method, params or {}])


def drive(out, info, errors, channel):
    url = info["wsUrl"]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True, channel=channel)
        page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="en-US")
        page.set_default_timeout(15_000)
        page.add_init_script("localStorage.setItem('conclave.preferences', JSON.stringify({ language: 'en' }))")
        page.on("console", lambda event: errors.append(event.text) if event.type == "error" else None)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("requestfailed", lambda req: errors.append([req.url, req.failure]))
        page.on("response", lambda res: errors.append([res.url, res.status]) if res.status >= 400 else None)
        try:
            page.goto(info["url"])
            check = next(entry for entry in rpc(page, url, "system.environment")["checks"] if entry["tool"] == "freehand")
            assert check["status"] == "ok" and check["version"] == "0.1.3" and check["signedIn"] is True, check
            page.get_by_test_id("topbar-create").click()
            page.get_by_test_id("topbar-new-conversation").click()
            page.get_by_role("radio", name="Freehand").click()
            page.get_by_role("button", name="Permission mode：Default").click()
            expect(page.get_by_role("menuitemradio", name="Default Freehand as it comes: tools run with your user permissions, without sandboxing or approval prompts", exact=True)).to_be_visible()
            page.screenshot(path=out / "freehand-permissions.png")
            page.keyboard.press("Escape")
            draft = page.get_by_role("textbox", name="First message")
            draft.fill(FIRST)
            draft.press("Enter")
            chat = page.locator(".chat-view")
            expect(chat.get_by_text(f"Freehand: {FIRST}", exact=True)).to_be_visible(timeout=30_000)
            chat.get_by_role("button", name=re.compile(r"^1 step\b")).click()
            expect(chat.get_by_text("printf fixture", exact=True)).to_be_visible()
            convo = next(entry for entry in rpc(page, url, "conversations.list") if entry["agent"] == "freehand")
            ref = {"id": convo["id"]}
            page.reload()
            page.get_by_test_id(f"overview-resume-{convo['id']}").click()
            expect(chat.get_by_text(f"Freehand: {FIRST}", exact=True)).to_be_visible()
            rpc(page, url, "conversations.stop", ref)
            rpc(page, url, "conversations.continue", ref)
            rpc(page, url, "conversations.send", {**ref, "text": SECOND})
            expect(chat.get_by_text(f"Resumed Freehand: {SECOND}", exact=True)).to_be_visible()
            stages = rpc(page, url, "conversations.stages", ref)
            assert len(stages) == 2 and all(stage["providerSessionId"] == SESSION for stage in stages), stages
            page.screenshot(path=out / "freehand-chat.png")
            return convo["id"]
        except Exception:
            page.screenshot(path=out / "freehand-failure.png")
            raise
        finally:
            browser.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--channel")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    errors = []
    with tempfile.TemporaryDirectory(prefix="conclave-freehand-bin-") as directory:
        command = Path(directory) / "freehand"
        shutil.copyfile(SHIM, command)
        command.chmod(0o700)
        env = {**os.environ, "PATH": directory + os.pathsep + os.environ["PATH"]}
        sandbox("start", "--out", out, env=env)
        descriptor = out / "sandbox.json"
        try:
            (out / "doctor.json").write_text(sandbox("doctor", "--sandbox", descriptor))
            conversation_id = drive(out, json.loads(descriptor.read_text()), errors, args.channel)
        finally:
            (out / "browser-errors.json").write_text(json.dumps(errors, indent=2))
            sandbox("stop", "--sandbox", descriptor)
    assert not errors, errors
    snapshot = json.loads((out / "db-and-git-snapshot.json").read_text())
    assert snapshot["daemonSessions"]["ok"], snapshot["daemonSessions"]
    tables = snapshot["database"]["tables"]
    stages = [row for row in tables["conversation_stages"]["rows"] if row["conversation_id"] == conversation_id]
    assert len(stages) == 2 and all(row["provider_session_id"] == SESSION for row in stages), stages
    replies = [row["text"] for row in tables["conversation_messages"]["rows"] if row["conversation_id"] == conversation_id and row["role"] == "assistant"]
    assert replies == [f"Freehand: {FIRST}", f"Resumed Freehand: {SECOND}"], replies
    print(f"Freehand browser journey passed: {out}")


if __name__ == "__main__":
    main()
