"""Exercise node build identity, the restart-pending badge, and idle self reload."""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

SANDBOX = Path(__file__).resolve().parents[3] / ".agents/skills/verify-conclave/scripts/sandbox.mjs"


def sandbox(*args, env=None):
    return subprocess.check_output(
        ["node", str(SANDBOX), *map(str, args)], text=True, env={**os.environ, **(env or {})}
    )


def rpc(page, info, method, params=None):
    return page.evaluate("""([url, method, params]) => new Promise((resolve, reject) => {
      const socket = new WebSocket(url)
      socket.onerror = () => reject(new Error(`${method} failed to connect`))
      socket.onopen = () => socket.send(JSON.stringify({jsonrpc: '2.0', id: 1, method, params}))
      socket.onmessage = ({data}) => {
        const {id, error, result} = JSON.parse(data)
        if (id !== 1) return
        socket.close()
        if (error) reject(new Error(`${method}: ${JSON.stringify(error)}`))
        else resolve(result)
      }
    })""", [info["wsUrl"], method, params or {}])


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def short_head(repo):
    return subprocess.check_output(["git", "-C", str(repo), "rev-parse", "--short=7", "HEAD"], text=True).strip()


def node_runtime(page, sha):
    hub = page.get_by_test_id("nodes-hub")
    hub.locator('[data-testid="node-select"][data-node-id="local"]').click()
    detail = hub.get_by_test_id("node-detail")
    inspection = detail.get_by_test_id("node-inspection")
    expect(inspection).to_be_visible(timeout=30_000)
    expect(inspection.get_by_text(re.compile(rf"Core 0\.2\.0 \({re.escape(sha)}\) · 协议 19"))).to_be_visible(timeout=30_000)
    return inspection


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    result = {"ok": False}
    first = second = None
    try:
        errors = []
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()

            def new_page():
                page = browser.new_page(viewport={"width": 1440, "height": 900})
                page.on("console", lambda message: message.type == "error" and errors.append(f"console: {message.text}"))
                page.on("pageerror", lambda error: errors.append(f"pageerror: {error}"))
                page.on("requestfailed", lambda request: errors.append(f"requestfailed: {request.url}"))
                return page

            # A source checkout reports the commit it runs from, without a build-info.json.
            first = json.loads(sandbox("start", "--out", out / "source"))
            sandbox("doctor", "--sandbox", out / "source" / "sandbox.json")
            page = new_page()
            page.goto(first["url"])
            sha = short_head(first["repoRoot"])
            hello = rpc(page, first, "system.hello", {"protocolVersion": 19})
            assert hello["commit"] == sha, hello
            assert "builtAt" not in hello, hello
            health = rpc(page, first, "system.nodeHealth", {})
            assert health["commit"] == sha and health["pendingRestart"] is False, health
            inspection = rpc(page, first, "nodes.inspect", {"id": "local"})
            assert inspection["core"]["commit"] == sha, inspection
            page.get_by_test_id("nav-nodes").click()
            inspection = node_runtime(page, sha)
            expect(inspection.get_by_text(re.compile("^(Version differs|版本不同)$"))).to_have_count(0)
            expect(inspection.get_by_text(re.compile("^(Restart pending|待重启)$"))).to_have_count(0)
            page.screenshot(path=out / "node-build-info.png")
            page.close()

            # A supervised Core holding a terminal must wait for the newer build.
            simulated = out / "build-info.json"
            simulated.write_text(json.dumps({"version": "0.2.0", "commit": "aaaaaaa", "builtAt": "2026-01-02T03:04:05.000Z"}))
            second = json.loads(sandbox(
                "start", "--out", out / "self-reload",
                env={
                    "CONCLAVE_BUILD_INFO": str(simulated),
                    "CONCLAVE_SELF_RELOAD": "1",
                    "CONCLAVE_SELF_RELOAD_MS": "400",
                },
            ))
            sandbox("doctor", "--sandbox", out / "self-reload" / "sandbox.json")
            page = new_page()
            page.goto(second["url"])
            assert rpc(page, second, "system.hello", {"protocolVersion": 19})["commit"] == "aaaaaaa"
            page.get_by_test_id("nav-nodes").click()
            node_runtime(page, "aaaaaaa")
            terminal = rpc(page, second, "terminals.open", {})
            simulated.write_text(json.dumps({"version": "0.2.0", "commit": "bbbbbbb", "builtAt": "2026-01-02T04:04:05.000Z"}))
            page.wait_for_function("""async ([url]) => {
              const call = (method) => new Promise((resolve, reject) => {
                const socket = new WebSocket(url)
                socket.onerror = () => reject(new Error(method))
                socket.onopen = () => socket.send(JSON.stringify({jsonrpc: '2.0', id: 1, method, params: {}}))
                socket.onmessage = ({data}) => {
                  const {id, error, result} = JSON.parse(data)
                  if (id !== 1) return
                  socket.close()
                  if (error) reject(new Error(error.message))
                  else resolve(result)
                }
              })
              const health = await call('system.nodeHealth')
              return health.commit === 'aaaaaaa' && health.pendingRestart === true
            }""", arg=[second["wsUrl"]], timeout=15_000)
            assert alive(second["corePid"]), "Core exited while a terminal was open"
            page.reload()
            page.get_by_test_id("nav-nodes").click()
            inspection = node_runtime(page, "aaaaaaa")
            expect(inspection.get_by_text(re.compile("^(Restart pending|待重启)$")).first).to_be_visible(timeout=30_000)
            page.screenshot(path=out / "restart-pending.png")
            rpc(page, second, "terminals.close", {"id": terminal["id"]})
            deadline = 15_000
            waited = 0
            while alive(second["corePid"]) and waited < deadline:
                page.wait_for_timeout(250)
                waited += 250
            assert not alive(second["corePid"]), "Core did not hand over to the newer build once idle"
            page.close()
            browser.close()

        assert not errors, errors
        result = {
            "ok": True,
            "sourceCommit": sha,
            "sourcePendingRestart": False,
            "simulatedCommit": "aaaaaaa",
            "pendingRestartWithTerminal": True,
            "exitedWhenIdle": True,
            "browserErrors": errors,
            "screenshots": ["node-build-info.png", "restart-pending.png"],
        }
    except Exception as error:  # noqa: BLE001 - the journey reports what failed
        result = {"ok": False, "error": str(error)}
        raise
    finally:
        for name in ("source", "self-reload"):
            if (out / name / "sandbox.json").exists():
                try:
                    sandbox("stop", "--sandbox", out / name / "sandbox.json")
                except subprocess.CalledProcessError as stop_error:
                    result.setdefault("stopErrors", []).append(str(stop_error))
        (out / "result.json").write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
        print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
