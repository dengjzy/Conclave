"""Exercise the per-stage Context receipt against a real Core and built Web UI."""
import argparse
import json
import re
import sqlite3
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

SANDBOX = Path(__file__).resolve().parents[3] / ".agents/skills/verify-conclave/scripts/sandbox.mjs"
SECRET = "CONTEXT_RECEIPT_SHOULD_NEVER_ECHO_THIS_BODY"


def sandbox(*args):
    return subprocess.check_output(["node", str(SANDBOX), *map(str, args)], text=True)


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


def wait_for_receipt(page, info, conversation_id):
    return page.wait_for_function("""async ([url, id]) => {
      const call = (method, params) => new Promise((resolve, reject) => {
        const socket = new WebSocket(url)
        socket.onerror = () => reject(new Error(method))
        socket.onopen = () => socket.send(JSON.stringify({jsonrpc: '2.0', id: 1, method, params}))
        socket.onmessage = ({data}) => {
          const {id: frame, error, result} = JSON.parse(data)
          if (frame !== 1) return
          socket.close()
          if (error) reject(new Error(error.message))
          else resolve(result)
        }
      })
      const value = await call('conversations.contextReceipt', {id})
      return value && value.items.length ? value : false
    }""", arg=[info["wsUrl"], conversation_id], timeout=30_000).json_value()


def drive(page, info, out):
    repo = Path(info["sampleRepo"])
    (repo / "AGENTS.md").write_text(f"# Sample project\n\n{SECRET}\n")

    created = rpc(page, info, "lines.create", {
        "dir": str(repo), "title": "Context receipt Line", "agent": "claude",
        "autoStart": True, "prompt": "Summarize the sample repo."
    })["conversation"]
    expect(page.locator(f'.conversation-row[data-conversation-id="{created["id"]}"]')).to_be_visible(timeout=25_000)

    receipt = wait_for_receipt(page, info, created["id"])
    sources = {item["source"] for item in receipt["items"]}
    assert {"workspace", "project-instructions"} <= sources, sources
    assert "conclave-mcp" in sources or "role-instructions" in sources, sources
    by_source = {item["source"]: item for item in receipt["items"]}
    assert by_source["workspace"]["delivery"] == "file"
    assert by_source["project-instructions"]["label"] == "AGENTS.md", by_source["project-instructions"]
    assert by_source["project-instructions"]["load"] == "unverified"
    assert re.fullmatch(r"[0-9a-f]{12}", by_source["project-instructions"]["sha256"])
    assert SECRET not in json.dumps(receipt), "receipt leaked project file text"

    with sqlite3.connect(Path(info["home"], "conclave.db")) as db:
        row = db.execute(
            "SELECT context_receipt_json FROM conversation_stages WHERE id = ?", (receipt["stageId"],)
        ).fetchone()
    assert row and row[0], "receipt was not persisted"
    stored = json.loads(row[0])
    assert len(stored["items"]) == len(receipt["items"])
    assert SECRET not in row[0]

    def open_receipt_tab():
        button = page.locator(".conversation-header").get_by_role("button", name=re.compile("^(Inspector|检查器)$"))
        if button.get_attribute("aria-pressed") != "true":
            button.click()
        page.get_by_role("tab", name=re.compile("^(Context|上下文)$")).click()
        summary = page.get_by_text(re.compile("^(Context receipt|上下文回执)$"))
        expect(summary).to_be_visible()
        summary.click()
        return summary

    page.locator(f'.conversation-row[data-conversation-id="{created["id"]}"]').click()
    open_receipt_tab()
    table = page.locator("table.context-receipt-table")
    expect(table).to_be_visible()
    expect(table.get_by_text(re.compile("^(Workspace|工作区)$"))).to_be_visible()
    expect(table.get_by_text("AGENTS.md", exact=True)).to_be_visible()
    expect(table.get_by_text(re.compile("^(Unverified|未验证)$")).first).to_be_visible()
    expect(page.get_by_text(SECRET)).to_have_count(0)
    page.screenshot(path=out / "context-receipt.png")

    page.reload()
    expect(page.locator(f'.conversation-row[data-conversation-id="{created["id"]}"]')).to_be_visible(timeout=25_000)
    page.locator(f'.conversation-row[data-conversation-id="{created["id"]}"]').click()
    open_receipt_tab()
    expect(page.locator("table.context-receipt-table").get_by_text("AGENTS.md", exact=True)).to_be_visible()
    page.screenshot(path=out / "context-receipt-reloaded.png")
    return {"created": created, "receipt": receipt, "sources": sorted(sources)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    result = {"ok": False}
    info = None
    try:
        info = json.loads(sandbox("start", "--out", out, "--fake-agents"))
        sandbox("doctor", "--sandbox", out / "sandbox.json")
        errors = []
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="en-US")
            page.on("console", lambda message: message.type == "error" and errors.append(f"console: {message.text}"))
            page.on("pageerror", lambda error: errors.append(f"pageerror: {error}"))
            page.on("requestfailed", lambda request: errors.append(f"requestfailed: {request.url}"))
            page.goto(info["url"])
            driven = drive(page, info, out)
            browser.close()
        assert not errors, errors
        result = {
            "ok": True,
            "conversationId": driven["created"]["id"],
            "stageId": driven["receipt"]["stageId"],
            "sources": driven["sources"],
            "items": len(driven["receipt"]["items"]),
            "persisted": True,
            "browserErrors": errors,
            "screenshots": ["context-receipt.png", "context-receipt-reloaded.png"],
        }
    except Exception as error:  # noqa: BLE001 - the journey reports what failed
        result = {"ok": False, "error": str(error)}
        raise
    finally:
        if info is not None:
            sandbox("stop", "--sandbox", out / "sandbox.json")
        (out / "result.json").write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
        print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
