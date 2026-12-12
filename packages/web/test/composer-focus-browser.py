"""Exercise the draft launchpad, live permissions, handoff toolbar and composer focus."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
import uuid

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[3]
SANDBOX = ROOT / ".agents/skills/verify-conclave/scripts/sandbox.mjs"
NEW = re.compile(r"^(New conversation|新会话)$")
PERMISSION_MODE = re.compile(r"^(Permission mode|权限模式)")
MODEL = re.compile(r"^(Model:|模型：)")
SEND = re.compile(r"^(Send \(Enter\)|发送（Enter）)$")
FIRST_MESSAGE = "Check composer focus"
FOLLOW_UP = "Unsent follow-up"


def sandbox(*args):
    return subprocess.check_output(["node", str(SANDBOX), *map(str, args)], text=True)


def seed_launchpad(info):
    codex = Path(info["scratchDir"], "bin", "codex")
    shutil.copyfile(SANDBOX.parent / "fixtures" / "fake-codex.mjs", codex)
    codex.chmod(0o755)
    extra = {"gemini": "0.40.0", "opencode": "2.0.29"}
    for name, version in extra.items():
        command = Path(info["scratchDir"], "bin", name)
        command.write_text(f"#!/bin/sh\n[ \"$1\" = --version ] && echo {version}\n")
        command.chmod(0o755)
    detected = subprocess.check_output(["node", "--input-type=module", "-e", """
      import { connectLocalCore, readLocalCore } from './scripts/local-core-rpc.mjs'
      const rpc = await connectLocalCore(await readLocalCore(process.argv[1]))
      try {
        await rpc.request('nodes.save', {id: 'ubuntu-build', label: 'ubuntu-build', supportsAgentHost: true,
          transport: {kind: 'core', url: 'http://127.0.0.1:1'}})
        const peer = await rpc.request('nodes.testConnection', {id: 'ubuntu-build'})
        if (peer.status !== 'offline') throw new Error('Expected an offline node')
        const {checks} = await rpc.request('system.environment', {refresh: true}, 60_000)
        console.log(JSON.stringify(checks.filter(check => check.status !== 'missing').map(check => check.tool)))
      } finally {
        rpc.close()
      }
    """, info["home"]], cwd=ROOT, text=True)
    return [name for name in json.loads(detected) if name not in {"git", "claude", "pi", "antigravity", "codex", *extra}]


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


def seed_resumable(info, project):
    root = Path(info["home"], "profile/.pi/agent/sessions/composer")
    root.mkdir(parents=True)
    session_id = str(uuid.uuid4())
    now = datetime.now(timezone.utc).isoformat()
    rows = [
        {"type": "session", "version": 3, "id": session_id, "cwd": str(project), "timestamp": now},
        {"type": "message", "id": "user", "timestamp": now, "message": {"role": "user",
         "content": [{"type": "text", "text": "Review sample project"}]}}
    ]
    (root / f"{session_id}.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))


def verify_popup(menu):
    expect(menu).to_be_visible()
    assert menu.evaluate("""el => {
      const {left, right, top, bottom} = el.getBoundingClientRect()
      return [left + 6, right - 6].every(x => [top + 6, bottom - 6].every(y =>
        el.contains(document.elementFromPoint(x, y))))
    }"""), f"Popup clipped or obscured: {menu}"


def verify_toolbar(page, card, action, out, name, *, context=False):
    model = card.get_by_role("button", name=MODEL)
    mode = card.get_by_role("button", name=PERMISSION_MODE)
    ordered = [model, card.locator(".chat-dock-sep"), mode, card.locator(".chat-dock-spacer")]
    if context:
        ordered.append(card.get_by_role("img", name=re.compile("25%")))
    ordered.append(action)
    previous = None
    for control in ordered:
        expect(control).to_be_visible(timeout=25_000)
        box = control.bounding_box()
        if previous:
            assert box["x"] >= previous["x"] + previous["width"] - 1, (name, previous, box)
        previous = box
    model.click()
    menu = page.get_by_role("menu", name=re.compile(r"^(Model and reasoning effort|模型和推理强度)$"))
    verify_popup(menu)
    assert abs(menu.bounding_box()["x"] - model.bounding_box()["x"]) < 2, name
    page.screenshot(path=out / f"{name}-model.png")
    page.keyboard.press("Escape")


def verify_launchpad(page, draft, out, width, height):
    page.set_viewport_size({"width": width, "height": height})
    page.mouse.move(0, 0)
    expect(draft.locator(".chat-draft")).to_have_attribute("data-width", "full")
    expect(draft.locator(".chat-draft-tip, .conversation-draft-resumable-hint, .chat-draft-footer")).to_have_count(0)
    radios = draft.get_by_role("radio")
    expect(radios).to_have_count(6)
    buttons = [radio.bounding_box() for radio in radios.all()]
    node = draft.get_by_test_id("draft-node")
    expect(node).to_have_value("local")
    expect(node.get_by_role("option", name=re.compile("^ubuntu-build"))).to_be_disabled()
    node_width = node.bounding_box()["width"]
    assert node_width < 80, node_width
    boxes = [el.bounding_box() for el in [
        draft.locator(".chat-draft"), draft.locator(".chat-draft-title"), draft.get_by_role("radiogroup"),
        draft.locator(".chat-draft-projects"), draft.locator(".chat-input-card"), draft.locator(".chat-input"),
    ]]
    view, title, agents, projects, card, editor = boxes

    def bottom(box):
        return box["y"] + box["height"]

    def center(box):
        return box["x"] + box["width"] / 2

    gap = projects["y"] - bottom(agents)
    assert 12 <= gap <= 32, boxes
    assert bottom(projects) <= card["y"] and editor["height"] >= 52, boxes
    assert all(abs(center(box) - center(view)) < 2 for box in [title, agents, projects, card]), boxes
    assert abs(card["width"] - min(view["width"] - 32, 896)) < 1, boxes
    rows = len({round(button["y"]) for button in buttons})
    if card["width"] == 896:
        assert rows == 1, buttons
        assert abs(buttons[0]["x"] - card["x"]) < 1, buttons
        assert abs(buttons[-1]["x"] + buttons[-1]["width"] - card["x"] - card["width"]) < 1, buttons
    else:
        assert rows > 1, buttons
    top_space = title["y"] - view["y"]
    bottom_space = bottom(view) - bottom(card)
    assert top_space >= 0 and bottom_space >= 0 and abs(top_space - bottom_space) < 8, boxes
    page.screenshot(path=out / f"launchpad-{width}x{height}.png")
    return {"viewport": [width, height], "cardsToProjectRow": gap, "topSpace": top_space,
            "bottomSpace": bottom_space, "card": card, "agentRows": rows, "agentCards": buttons,
            "editorHeight": editor["height"], "nodePickerWidth": node_width}


def verify_short_launchpad(page, draft):
    page.set_viewport_size({"width": 390, "height": 360})
    scroller = draft.locator(".chat-draft")
    dimensions = scroller.evaluate("el => [el.clientWidth, el.scrollWidth, el.clientHeight, el.scrollHeight]")
    assert dimensions[0] == dimensions[1] and dimensions[2] < dimensions[3], dimensions
    for target in [draft.locator(".chat-input-card"), draft.locator(".chat-draft-title")]:
        target.scroll_into_view_if_needed()
        expect(target).to_be_in_viewport(ratio=1)


def composer_widths(page, card, *, draft):
    # Follow the same preference updates the page receives from a second settings window.
    page.set_viewport_size({"width": 2560, "height": 1440})
    widths = {}
    for width in ["narrow", "medium", "full"]:
        page.evaluate("""width => {
          const key = 'conclave.preferences'
          localStorage.setItem(key, JSON.stringify({...JSON.parse(localStorage.getItem(key) || '{}'), chatWidth: width}))
          window.dispatchEvent(new StorageEvent('storage', {key}))
        }""", width)
        view = page.locator(".chat-view:visible")
        expect(view).to_have_attribute("data-width", width)
        widths[width] = round(card.bounding_box()["width"])
        if draft:
            assert round(view.locator(".chat-draft-start").bounding_box()["width"]) == widths[width], widths
    expected = {"narrow": 800, "medium": 896, "full": 896} if draft else {
        "narrow": 800, "medium": 1200, "full": round(view.bounding_box()["width"]) - 48}
    assert widths == expected, (widths, expected)
    page.set_viewport_size({"width": 1440, "height": 900})
    return widths


def verify_codex_efforts(page, out, locale):
    labels = (["Low", "Medium", "High", "Extra high", "Maximum", "Ultra", "Persistent"] if locale == "en-US"
              else ["低", "中", "高", "很高", "最高", "超高", "持久"])
    page.get_by_test_id("sidebar-new-conversation").click()
    draft = page.get_by_role("region", name=NEW)
    draft.get_by_role("radio", name=re.compile("^Codex")).click()
    card = page.locator(".chat-input-card:visible")
    picker = card.get_by_role("button", name=MODEL)
    expect(picker).to_be_visible(timeout=25_000)
    picker.click()
    menu = page.get_by_role("menu")
    menu.get_by_role("menuitemradio", name=re.compile("^GPT-6.3 Astra")).click()
    chips = menu.locator(".chat-picker-chips").get_by_role("menuitemradio")
    expect(chips).to_have_text(labels)
    chips.last.click()
    expect(chips.last).to_have_attribute("aria-checked", "true")
    page.mouse.move(0, 0)
    page.screenshot(path=out / "codex-astra-efforts.png")
    page.keyboard.press("Escape")
    editor = card.locator('[contenteditable="true"]')
    send = card.get_by_role("button", name=SEND)
    editor.fill("Check Astra effort")
    send.click()
    first = page.get_by_text("Codex received gpt-6.3-astra / persistent", exact=True)
    expect(first).to_be_visible(timeout=25_000)
    page.reload()
    expect(first).to_be_visible(timeout=25_000)
    expect(picker).to_contain_text(labels[-1])
    picker.click()
    menu.get_by_role("menuitemradio", name=re.compile("^GPT-6 Luna")).click()
    expect(chips).to_have_text(labels[:-2])
    page.keyboard.press("Escape")
    expect(picker).to_contain_text("GPT-6 Luna")
    editor.fill("Check Luna effort")
    send.click()
    expect(page.get_by_text("Codex received gpt-6-luna / medium", exact=True)).to_be_visible(timeout=25_000)
    expect(picker).to_contain_text(labels[1])
    page.screenshot(path=out / "codex-switched-model.png")


def drive(page, info, out, locale, project):
    seed_resumable(info, project)
    page.goto(info["url"])
    expect(page.locator("html")).to_have_attribute("lang", "en" if locale == "en-US" else locale)
    page.get_by_test_id("sidebar-new-conversation").and_(page.get_by_role("button", name=NEW)).click()
    draft = page.get_by_role("region", name=NEW)
    card = draft.locator(".chat-input-card")
    editor = card.locator('[contenteditable="true"]')
    send = card.get_by_role("button", name=SEND)
    draft.get_by_role("radio", name=re.compile(r"^Claude Code")).click()
    page.set_viewport_size({"width": 900, "height": 640})
    draft.locator(".chip-add-button").click()
    dialog = page.get_by_role("dialog")
    verify_popup(dialog)
    path = dialog.get_by_role("textbox")
    path.fill(str(project))
    path.press("Enter")
    draft.get_by_role("button", name="main").click()
    verify_popup(dialog)
    dialog.get_by_role("button", name=re.compile("^main")).click()
    for trigger, selector in [("@", ".chat-mention-menu"), ("/", ".chat-command-menu")]:
        editor.fill(trigger)
        verify_popup(page.locator(selector))
        editor.press("Escape")
        editor.fill("")
    schedule = card.locator(".chat-schedule-anchor")
    expect(schedule).to_be_visible()
    assert card.locator(".chat-dock-spacer").bounding_box()["x"] < schedule.bounding_box()["x"] < send.bounding_box()["x"]

    draft.get_by_role("radio", name=re.compile(r"^Antigravity")).click()
    expect(schedule).to_have_count(0)
    expect(card.get_by_role("button", name=MODEL)).to_be_visible(timeout=25_000)
    verify_short_launchpad(page, draft)
    layouts = [verify_launchpad(page, draft, out, width, height) for width, height in [(900, 640), (1440, 900), (2560, 1440)]]
    draft_widths = composer_widths(page, card, draft=True)
    verify_toolbar(page, card, send, out, "draft")
    editor.fill(FIRST_MESSAGE)
    expect(send).to_be_enabled()
    verify_blank_focus(page, card, editor)
    page.screenshot(path=out / "composer-focus.png")

    click_with_native_focus(page, card.get_by_role("button", name=PERMISSION_MODE))
    menu = page.get_by_role("menu", name=PERMISSION_MODE)
    verify_popup(menu)
    bypass = "Allow everything" if locale == "en-US" else "全部放行"
    expect(menu.locator(".chat-picker-item-label")).to_have_text(["Default", "Accept Edits", "Plan", "Auto", bypass])
    expect(menu.get_by_role("menuitemradio", checked=True)).to_have_count(1)
    page.screenshot(path=out / "antigravity-permissions.png")
    page.keyboard.press("Escape")
    expect(menu).to_have_count(0)
    card.get_by_role("button", name=PERMISSION_MODE).click()
    menu.get_by_role("menuitemradio", name=re.compile("^" + bypass)).click()
    editor.focus()
    click_with_native_focus(page, send)
    expect(draft).to_have_count(0)
    reply = page.get_by_text("Fixture search completed (1).", exact=True)
    expect(reply).to_be_visible(timeout=25_000)
    expect(page.locator(".chat-request[data-waiting]")).to_have_count(0)

    card = page.locator(".chat-input-card")
    editor = card.locator('[contenteditable="true"]')
    mode = card.get_by_role("button", name=PERMISSION_MODE)
    send = card.get_by_role("button", name=SEND)
    editor.fill(FOLLOW_UP)
    page.reload()
    expect(reply).to_be_visible(timeout=25_000)
    expect(editor).to_have_text(FOLLOW_UP)
    expect(mode).to_have_text(bypass)
    editor.focus()
    verify_blank_focus(page, card, editor)
    page.screenshot(path=out / "existing-composer-focus.png")
    active_widths = composer_widths(page, card, draft=False)
    (out / "composer-layout.json").write_text(json.dumps({
        "launchpad": layouts, "draftWidths": draft_widths, "activeWidths": active_widths
    }, indent=2))
    verify_toolbar(page, card, send, out, "active", context=True)

    mode.click()
    menu.get_by_role("menuitemradio", name=re.compile("^Auto ")).click()
    expect(mode).to_have_text("Auto")
    send.click()
    approval = page.locator(".chat-request[data-waiting]")
    expect(approval).to_contain_text("search_web")
    page.screenshot(path=out / "native-auto-approval.png")
    approval.get_by_role("radio", name=re.compile("Allow once")).click()
    approval.locator(".chat-approve-footer button").click()
    expect(page.get_by_text("Fixture search completed (2).", exact=True)).to_be_visible()
    card.get_by_role("button", name=re.compile("^Agent")).click()
    page.get_by_role("menuitemradio", name="Claude Code").click()
    verify_toolbar(page, card, card.locator(".chat-handoff-send"), out, "handoff")
    verify_codex_efforts(page, out, locale)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--locale", choices=["zh-CN", "en-US"], default="zh-CN")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    sandbox("start", "--out", out, "--fake-agents", "--fake-agy", "--fake-pi", "--fixture-quota")
    descriptor = out / "sandbox.json"
    errors = []
    try:
        (out / "doctor.json").write_text(sandbox("doctor", "--sandbox", descriptor))
        info = json.loads(descriptor.read_text())
        preferences = {"disabledAgents": seed_launchpad(info)}
        if args.locale == "en-US":
            preferences["language"] = "en"
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale=args.locale)
            page.add_init_script("if (!localStorage.getItem('conclave.preferences')) "
                                 f"localStorage.setItem('conclave.preferences', JSON.stringify({json.dumps(preferences)}))")
            page.on("console", lambda event: errors.append(event.text) if event.type == "error" else None)
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("requestfailed", lambda req: errors.append([req.url, req.failure]))
            page.on("response", lambda res: errors.append([res.url, res.status]) if res.status >= 400 else None)
            try:
                # Core omits native sessions whose project lives in a scratch directory.
                with TemporaryDirectory(prefix=".composer-project-", dir=Path(__file__).parent) as folder:
                    project = Path(folder) / "sample-project"
                    shutil.copytree(info["sampleRepo"], project)
                    drive(page, info, out, args.locale, project)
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
    conversations = snapshot["database"]["tables"]["conversations"]
    assert conversations["count"] == 2
    options = {row["agent"]: json.loads(row["chat_options"]) for row in conversations["rows"]}
    assert options["antigravity"]["permissionMode"] == "auto"
    assert options["codex"]["codex"] == {"model": "gpt-6-luna", "effort": "medium"}
    assert snapshot["gitWorktrees"]["exists"] and "error" not in snapshot["gitWorktrees"]
    assert snapshot["daemonSessions"]["ok"]
    print(f"Launchpad, toolbar, composer focus, Codex efforts, live permissions and F5 verified ({args.locale}): {out}")


if __name__ == "__main__":
    main()
