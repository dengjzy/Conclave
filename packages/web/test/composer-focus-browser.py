"""Verify composer focus in a new draft and an existing Line against the built client."""
import argparse
import json
from pathlib import Path
import re
import subprocess

from playwright.sync_api import expect, sync_playwright

SANDBOX = Path(__file__).resolve().parents[3] / ".agents/skills/verify-conclave/scripts/sandbox.mjs"
NEW = re.compile(r"^(New conversation|新会话)$")
PERMISSION_MODE = re.compile(r"^(Permission mode|权限模式)")
SEND = re.compile(r"^(Send \(Enter\)|发送（Enter）)$")
FIRST_MESSAGE = "Check composer focus"
FOLLOW_UP = "Unsent follow-up"


def sandbox(*args):
    return subprocess.check_output(["node", str(SANDBOX), *map(str, args)], text=True)


def verify_blank_focus(page, card, editor):
    expect(editor).to_be_focused()
    options = card.locator(".chat-options")
    gap = options.locator(".chat-dock-spacer").bounding_box()
    gap_x = gap["x"] + gap["width"] / 2
    # Keep focus in the toolbar gap, then regain it from the card border and row padding.
    for target, bottom_inset in [(options, None), (card, 0.5), (options, 3)]:
        if bottom_inset is not None:
            editor.evaluate("element => element.blur()")
            expect(editor).not_to_be_focused()
        box = target.bounding_box()
        x = gap_x if target is options else box["x"] + box["width"] / 2
        y = box["y"] + box["height"] - (box["height"] / 2 if bottom_inset is None else bottom_inset)
        assert target.evaluate("""(element, [x, y]) => {
          const hit = document.elementFromPoint(x, y)
          return hit === element || (element.contains(hit) && hit.matches('.chat-dock-spacer'))
        }""", [x, y]), box
        page.mouse.click(x, y)
        active_tag = page.evaluate("document.activeElement.tagName")
        assert editor.evaluate("element => document.activeElement === element"), f"Blank target {target}: focused {active_tag}"


def click_with_native_focus(page, button):
    # Check focus before mouseup can open a menu or replace the draft editor.
    button.hover()
    page.mouse.down()
    expect(button).to_be_focused()
    page.mouse.up()


def drive(page, info, out, locale):
    page.goto(info["url"])
    expect(page.locator("html")).to_have_attribute("lang", "en" if locale == "en-US" else locale)
    page.get_by_test_id("sidebar-new-conversation").and_(page.get_by_role("button", name=NEW)).click()
    draft = page.get_by_role("region", name=NEW)
    draft.get_by_role("radio", name=re.compile(r"^Claude Code")).click()
    card = draft.locator(".chat-input-card")
    editor = card.locator('[contenteditable="true"]')
    editor.fill(FIRST_MESSAGE)
    send = card.get_by_role("button", name=SEND)
    expect(send).to_be_enabled()
    verify_blank_focus(page, card, editor)
    page.screenshot(path=out / "composer-focus.png")

    click_with_native_focus(page, card.get_by_role("button", name=PERMISSION_MODE))
    menu = page.get_by_role("menu", name=PERMISSION_MODE)
    expect(menu).to_be_visible()
    page.keyboard.press("Escape")
    expect(menu).to_have_count(0)
    editor.focus()
    click_with_native_focus(page, send)
    expect(draft).to_have_count(0)
    reply = page.get_by_text("Fake Claude sandbox response.", exact=True)
    expect(reply).to_be_visible(timeout=25_000)

    card = page.locator(".chat-input-card")
    editor = card.locator('[contenteditable="true"]')
    editor.fill(FOLLOW_UP)
    page.reload()
    expect(reply).to_be_visible(timeout=25_000)
    expect(editor).to_have_text(FOLLOW_UP)
    editor.focus()
    verify_blank_focus(page, card, editor)
    page.screenshot(path=out / "existing-composer-focus.png")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--locale", choices=["zh-CN", "en-US"], default="zh-CN")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    sandbox("start", "--out", out, "--fake-agents", "--fixture-quota")
    descriptor = out / "sandbox.json"
    errors = []
    try:
        (out / "doctor.json").write_text(sandbox("doctor", "--sandbox", descriptor))
        info = json.loads(descriptor.read_text())
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale=args.locale)
            if args.locale == "en-US":
                page.add_init_script("if (!localStorage.getItem('conclave.preferences')) "
                                     "localStorage.setItem('conclave.preferences', JSON.stringify({language: 'en'}))")
            page.on("console", lambda event: errors.append(event.text) if event.type == "error" else None)
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("requestfailed", lambda req: errors.append([req.url, req.failure]))
            page.on("response", lambda res: errors.append([res.url, res.status]) if res.status >= 400 else None)
            try:
                drive(page, info, out, args.locale)
                assert not errors, errors
            except Exception:
                page.screenshot(path=out / "failure.png")
                raise
            finally:
                browser.close()
    finally:
        (out / "browser-errors.json").write_text(json.dumps(errors, indent=2))
        sandbox("stop", "--sandbox", descriptor)
    snapshot = json.loads((out / "db-and-git-snapshot.json").read_text())
    assert snapshot["database"]["tables"]["conversations"]["count"] == 1
    assert snapshot["gitWorktrees"]["exists"] and "error" not in snapshot["gitWorktrees"]
    assert snapshot["daemonSessions"]["ok"]
    print(f"Composer focus verified (draft, send, existing Line after reload; {args.locale}): {out}")


if __name__ == "__main__":
    main()
