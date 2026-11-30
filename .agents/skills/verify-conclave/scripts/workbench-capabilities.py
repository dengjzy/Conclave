"""Exercise a built Web client, Core, daemon and independent transcription node."""

import argparse
import base64
import json
import os
from pathlib import Path
import secrets
import signal
import socket
import sqlite3
import subprocess
import tempfile
import time
import uuid
from contextlib import ExitStack, contextmanager
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[4]
SANDBOX = Path(__file__).with_name("sandbox.mjs")


def sandbox(command, *args):
    subprocess.run(["node", SANDBOX, command, *args], cwd=ROOT, check=True,
                   stdout=subprocess.DEVNULL)


@contextmanager
def verification_sandbox(evidence):
    evidence.mkdir(exist_ok=True, parents=True)
    descriptor = evidence / "sandbox.json"
    if descriptor.exists():
        raise ValueError("Use a fresh evidence directory")
    print(f"Evidence: {evidence}", flush=True)
    # Resolve the installed Chromium before isolating OS home and provider credentials.
    with sync_playwright() as pw, tempfile.TemporaryDirectory(prefix="conclave-profile-") as profile:
        runtime = {key: os.environ[key] for key in ("PATH", "LANG", "LC_ALL", "TMPDIR", "SystemRoot") if key in os.environ}
        with patch.dict(os.environ, {**runtime, "HOME": profile, "USERPROFILE": profile}, clear=True):
            sandbox("start", "--out", evidence)
            try:
                sandbox("doctor", "--sandbox", descriptor)
                with pw.chromium.launch(env=dict(os.environ)) as browser, ExitStack() as cleanup:
                    yield browser, json.loads(descriptor.read_text()), cleanup
            finally:
                sandbox("stop", "--sandbox", descriptor)


def rpc(page, info, method, **params):
    response = page.evaluate("""([url, method, params]) => new Promise((resolve, reject) => {
      const ws = new WebSocket(url)
      const timer = setTimeout(() => { ws.close(); reject(Error(method + ' timed out')) }, 20000)
      ws.onerror = () => { clearTimeout(timer); reject(Error(method + ' connection failed')) }
      ws.onopen = () => ws.send(JSON.stringify({jsonrpc:'2.0',id:1,method,params}))
      ws.onmessage = ({data}) => {
        const message = JSON.parse(data)
        if (message.id !== 1) return
        clearTimeout(timer)
        ws.close()
        resolve(message)
      }
    })""", [info["wsUrl"], method, params])
    if "error" in response:
        raise ValueError(f"{method}: {response['error']}")
    return response["result"]


def visit(page, info):
    page.goto(info["url"], wait_until="networkidle")
    expect(page.locator(".workbench-switcher-trigger")).to_be_visible()
    dismiss = page.locator("aside.setup-guide button.setup-guide-dismiss")
    if dismiss.is_visible():
        dismiss.click()


def open_task(page, space, title):
    page.locator(".workbench-switcher-trigger").click()
    page.get_by_role("menuitemradio", name=space, exact=False).click()
    page.locator(".sidebar-tasks-entry .inbox-entry").click()
    page.get_by_role("button", name=title, exact=True).click()
    expect(page.get_by_role("region", name="录音转写")).to_be_visible()


def submit(page, audio, action, node):
    panel = page.get_by_role("region", name="录音转写")
    panel.locator("input[type=file]").set_input_files(audio)
    panel.get_by_role("combobox", name="执行节点").select_option(node)
    panel.get_by_role("button", name=action, exact=True).click()


def wait_success(page, count):
    rows = page.locator('article[data-run-id][data-status="succeeded"]')
    expect(rows).to_have_count(count, timeout=60000)
    for row in rows.all():
        expect(row).to_contain_text("one")
        expect(row).to_contain_text("ten")
    return rows


def restart_core(info, evidence, cleanup):
    os.kill(info["corePid"], signal.SIGTERM)
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        with socket.socket() as sock:
            if sock.connect_ex(("127.0.0.1", info["port"])) != 0:
                break
        time.sleep(0.1)
    else:
        raise AssertionError("sandbox core did not stop")
    with (evidence / "core.log").open("a") as log:
        core = subprocess.Popen(["node", "--import", "tsx", "packages/core/src/main.ts",
                                 "--host", "127.0.0.1", "--port", str(info["port"])], cwd=ROOT,
                                env={**os.environ, "CONCLAVE_HOME": info["home"]},
                                stdout=log, stderr=log)
    cleanup.callback(stop_process, core)
    info["corePid"] = core.pid
    descriptor = evidence / "sandbox.json"
    descriptor.write_text(json.dumps(info))
    for _ in range(150):
        assert core.poll() is None, "restarted Core exited"
        try:
            with urlopen(f"http://127.0.0.1:{info['port']}/conclave", timeout=1):
                break
        except OSError:
            time.sleep(0.1)
    endpoint = json.loads((Path(info["home"]) / "core.json").read_text())
    info["token"] = endpoint["token"]
    info["url"] = f"http://127.0.0.1:{info['port']}/conclave?token={endpoint['token']}"
    info["wsUrl"] = f"ws://127.0.0.1:{info['port']}/?token={endpoint['token']}"
    descriptor.write_text(json.dumps(info))
    sandbox("doctor", "--sandbox", descriptor)


def stop_process(process):
    if process.poll() is None:
        process.terminate()
        process.wait(timeout=15)


def exercise(evidence, info, cleanup, browser):
    scratch = Path(info["scratchDir"])
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    token = secrets.token_urlsafe(32)
    audio = scratch / "number-words.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                    "flite=text=one two three four five six seven eight nine ten:voice=slt",
                    "-af", "aresample=16000,adelay=500,apad=pad_dur=1", audio], check=True)

    errors = []
    with browser.new_context(viewport={"width": 1440, "height": 900}) as context:
        def new_page():
            page = context.new_page()
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("requestfailed", lambda r: errors.append(r.failure or "request failed"))
            return page

        page = new_page()
        visit(page, info)
        spaces = {}
        tasks = {}
        for template in ("editorial", "research"):
            rpc(page, info, "plugins.install", source={
                "kind": "local", "path": str(ROOT / "templates" / (template + "-workbench"))})
            space = rpc(page, info, "workbenches.save", name=template, templateId=template)
            spaces[template] = space["id"]
            tasks[template] = rpc(page, info, "tasks.create", spaceId=space["id"], title=template+" interview")["id"]
        config = Path(info["home"]) / "workbench-nodes.json"
        config.write_text(json.dumps({"nodes": [{"id": "studio", "label": "Studio worker",
            "url": f"http://127.0.0.1:{port}", "token": token, "spaces": [spaces["editorial"]]}]}))
        config.chmod(0o600)
        page.close()
        restart_core(info, evidence, cleanup)
        page = new_page()
        visit(page, info)
        open_task(page, "editorial", "editorial interview")
        submit(page, audio, "转写采访", "local")
        wait_success(page, 1)
        submit(page, audio, "转写采访", "studio")
        offline = page.locator('article[data-status="unreachable"]')
        expect(offline).to_be_visible(timeout=30000)
        remote_id = offline.get_attribute("data-run-id")
        page.screenshot(path=evidence / "offline.png")
        page.close()
        restart_core(info, evidence, cleanup)
        with (evidence / "node.log").open("w") as log:
            worker = subprocess.Popen(["node", "--import", "tsx", "packages/core/src/capability-node-main.ts",
                                       "--port", str(port), "--directory", str(scratch / "worker")],
                                      cwd=ROOT, env={**os.environ, "CONCLAVE_NODE_TOKEN": token}, stdout=log, stderr=log)
        cleanup.callback(stop_process, worker)
        for _ in range(120):
            try:
                urlopen(f"http://127.0.0.1:{port}/runs/{remote_id}", timeout=1).close()
                raise AssertionError("node accepted an unauthenticated request")
            except HTTPError as e:
                assert e.code in (401, 403)
                break
            except OSError:
                assert worker.poll() is None, "worker exited"
                time.sleep(0.1)
        else:
            raise AssertionError("worker failed to listen")
        page = new_page()
        visit(page, info)
        open_task(page, "editorial", "editorial interview")
        wait_success(page, 2)
        row = page.locator(f'article[data-run-id="{remote_id}"]')
        row.get_by_role("button", name="标记为已复核").click()
        expect(row).to_contain_text("人工复核于")
        page.reload(wait_until="networkidle")
        open_task(page, "editorial", "editorial interview")
        expect(row).to_contain_text("人工复核于")
        page.screenshot(path=evidence / "reviewed.png")
        open_task(page, "research", "research interview")
        expect(page.locator("article[data-run-id]")).to_have_count(0)
        expect(page.get_by_role("combobox", name="执行节点").locator("option")).to_have_count(1)
        try:
            rpc(page, info, "capabilities.start", taskId=tasks["research"], nodeId="studio",
                requestId=str(uuid.uuid4()), actionId="transcribe-observation",
                audioBase64=base64.b64encode(audio.read_bytes()).decode())
        except ValueError as error:
            assert "node" in str(error).lower(), error
        else:
            raise AssertionError("Core accepted a node outside the space allowlist")
        submit(page, audio, "转写访谈记录", "local")
        wait_success(page, 1)
        page.screenshot(path=evidence / "research.png")
        page.close()
        restart_core(info, evidence, cleanup)
        page = new_page()
        visit(page, info)
        open_task(page, "editorial", "editorial interview")
        expect(page.locator(f'article[data-run-id="{remote_id}"]')).to_contain_text("人工复核于")
        rpc(page, info, "plugins.setEnabled", id="conclave.editorial", enabled=False)
        page.reload(wait_until="networkidle")
        open_task(page, "editorial", "editorial interview")
        expect(page.get_by_role("button", name="转写采访", exact=True)).to_have_count(0)
        expect(page.locator(f'article[data-run-id="{remote_id}"]')).to_contain_text("人工复核于")
        history = {name: rpc(page, info, "capabilities.list", taskId=task)["runs"] for name, task in tasks.items()}
        assert len(history["editorial"]) == 2 and len(history["research"]) == 1
        assert all(r["taskId"] == tasks[s] for s, rows in history.items() for r in rows)
        with sqlite3.connect(Path(info["home"]) / "conclave.db") as db:
            assert db.execute("SELECT count(*) FROM capability_runs").fetchone() == (3,)
            assert db.execute("SELECT count(audio_base64) FROM capability_runs").fetchone() == (0,)
        assert not errors, errors
        (evidence / "result.json").write_text(json.dumps({"history": history, "browserErrors": errors,
            "coreRestarted": True, "reviewAfterRestart": True, "historyAfterPluginDisabled": True,
            "sqliteRuns": 3, "retainedQueueAudio": 0, "remoteRun": remote_id}, indent=2, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    evidence = args.out or Path(tempfile.mkdtemp(prefix="conclave-capabilities-"))
    evidence = evidence.resolve()
    with verification_sandbox(evidence) as (browser, info, cleanup):
        exercise(evidence, info, cleanup, browser)



if __name__ == "__main__":
    main()
