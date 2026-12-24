"""Installed CLI exercise with synthetic PNG, intercepted fetch, isolated HOME."""
import base64
import json
import os
from pathlib import Path
import sys
from installed_pty import Terminal

cli, root = (Path(arg).resolve() for arg in sys.argv[1:3])
root.mkdir()
fixture = (Path(sys.argv[3]).read_bytes() if len(sys.argv) == 4 else
           base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
payload = base64.b64encode(fixture).decode()


def scenario(name, model, ocr="PAN AGENT 266"):
    stage = root / name
    work, home, memory = stage / "work", stage / "home", stage / "memory"
    work.mkdir(parents=True)
    (home / ".pan-agent").mkdir(parents=True)
    provider = "deepseek" if model.startswith("deepseek") else "kimi-code"
    vision = provider == "kimi-code"
    settings = home / ".pan-agent/settings.json"
    settings.write_text(json.dumps(dict(schemaVersion=1, provider=provider, modelId=model,
                                        thinkingLevel="high", credentialSource="environment")))
    log = stage / "wire.jsonl"
    log.touch()
    env = dict(PATH=os.environ["PATH"], HOME=str(home), TERM="xterm-256color",
               KIMI_API_KEY="synthetic", DEEPSEEK_API_KEY="synthetic", NO_COLOR="1",
               PAN_TEST_MODEL_LOG=str(log), PAN_SYNTHETIC_OCR=ocr,
               NODE_OPTIONS="--import=" + Path(__file__).with_name("image-model.mjs").as_uri())
    if len(sys.argv) == 4:
        env["PAN_REAL_OCR"] = "1"
    args = [] if sys.platform == "darwin" else ["--mode", "full-access"]
    term = Terminal(cli, args + ["--memory-root", str(memory)], work, env)
    shot = stage / "Agent Shot.png"
    shot.write_bytes(fixture)

    def requests():
        return [json.loads(row) for row in log.read_text().splitlines()]

    def draft(question):
        term.send("\x1b[200~" + str(shot) + " " + question + "\x1b[201~\r")
        term.wait("Review PNG")
        term.wait(str(shot))
        term.wait("Tab Load")

    def load():
        term.send("\t")
        term.wait("1 image attached" if vision else "OCR text only")
        if not vision:
            term.wait(ocr)
        term.wait("Enter Send")

    def complete():
        term.send("\r")
        term.wait("Offline response")
        term.wait("· idle ·")

    try:
        term.wait("· idle ·")
        draft("Read this")
        if name in ("empty", "missing"):
            term.send("\t")
            term.wait("Local OCR returned no usable text")
            term.send("\x07")
            term.wait("· idle ·")
            assert requests() == []
            return
        load()
        term.send("\x07")
        term.wait("· idle ·")
        assert requests() == []
        term.send("\r")
        term.wait("Tab Load")
        load()
        assert requests() == []
        shot.write_bytes(b"changed after snapshot")
        complete()
        first, = requests()
        assert first["model"] == model and not first.get("tools")
        user = first["messages"][-1]["content"]
        if vision:
            assert user == [dict(type="text", text="Read this"),
                            dict(type="image_url", image_url={"url":"data:image/png;base64," + payload})]
        else:
            assert ocr in user and "Read this" in user and payload not in log.read_text()
        if vision:
            shot.write_bytes(fixture)
            for bad in ["Reject this", "Echo this"]:
                draft(bad)
                load()
                term.send("\r")
                term.wait("Attachment request failed")
                term.wait("· idle ·")
        term.send("Ordinary question\r")
        term.wait("Offline response")
        term.wait("· idle ·")
        assert len(requests()) == (4 if vision else 2)
        followup = requests()[-1]
        assert followup["messages"][-1]["content"] == "Ordinary question"
        assert payload not in json.dumps(followup) and "Read this" not in json.dumps(followup)
        # A later attachment must leave the ordinary conversation intact too.
        shot.write_bytes(fixture)
        draft("Second image")
        load()
        complete()
        assert "Ordinary question" not in json.dumps(requests()[-1])
        term.send("Continue conversation\r")
        term.wait("Offline response")
        term.wait("· idle ·")
        assert "Ordinary question" in json.dumps(requests()[-1])
        assert "Second image" not in json.dumps(requests()[-1])
        events = list(memory.rglob("events.jsonl"))
        assert len(events) == len(requests())
        path = next(p for p in events if "Read this" in p.read_text())
        term.send(":replay " + path.parent.name + "\r")
        term.wait("REPLAY · view only")
        term.wait("Offline response")
        term.send("\x07")
        term.wait("· idle ·")
        assert len(requests()) == len(events)
        for f in memory.rglob("*"):
            if f.is_file():
                contents = f.read_bytes()
                assert payload.encode() not in contents and fixture not in contents and str(shot).encode() not in contents
        assert payload.encode() not in term.buffer
        term.send("\x04")
        assert term.process.wait(timeout=10) == 0
    finally:
        term.close(stage / "terminal.log")


scenario("vision", "k3-256k")
scenario("legacy-vision", "kimi-for-coding")
scenario("text", "deepseek-v4-flash")
if len(sys.argv) != 4:
    scenario("empty", "deepseek-v4-flash", " ")
    scenario("missing", "deepseek-v4-flash", "fail")
print("Installed image consent, wire, OCR, failures, isolation and replay passed")
