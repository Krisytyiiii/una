# -*- coding: utf-8 -*-
"""
qa.py - status ledger for the Chekie QA response.

The ledger (status.json) is the single source of truth for what is finished.
The client PDF is generated FROM it, so a status can never drift from the file
the client is reading.

Commands
--------
  sync                      add newly specified items / decisions, keep existing state
  list                      print every item with its status
  show <id>                 print one item in detail
  start <id>                mark in_progress
  block <id> --reason "..." mark blocked (reason is required)
  done <id> ...             mark done - refuses without evidence, flow and QA results
  decide <D#> --answer "..." record a client decision
  report <id>               (re)write reports/<id>-<slug>.md
  build                     regenerate STATUS.md and the client PDF
  check                     validate the ledger; non-zero exit on problems
  progress                  one-line progress summary

Definition of "done" (enforced by this tool)
--------------------------------------------
  1. every linked QA row has a passing result recorded
  2. at least one evidence file exists and is referenced with a caption
  3. the reproduction flow has a step, an expected and an observed value
  4. at least one verification command is recorded with its outcome
  5. no linked decision (D#) is still unanswered
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
QA_DIR = os.path.dirname(HERE)
STATUS_PATH = os.path.join(QA_DIR, "status.json")
REPORTS_DIR = os.path.join(QA_DIR, "reports")
EVIDENCE_DIR = os.path.join(QA_DIR, "evidence")
PDF_NAME = "Chekie-QA-Response-2026-12-01.pdf"

sys.path.insert(0, QA_DIR)
import qa_content as C  # noqa: E402

STATUSES = ["not_started", "in_progress", "blocked", "done", "deferred"]
STATUS_LABEL = {
    "not_started": "Not started",
    "in_progress": "In progress",
    "blocked": "Blocked",
    "done": "Done",
    "deferred": "Deferred",
}
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp"}


# ---------------------------------------------------------------- ledger io
def now():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def slug(text):
    s = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return s[:60]


def md_inline(text):
    """Render the PDF's inline HTML as Markdown for client-readable reports."""
    text = re.sub(r"<font[^>]*>(.*?)</font>", r"`\1`", text, flags=re.I | re.S)
    text = re.sub(r"<b>(.*?)</b>", r"**\1**", text, flags=re.I | re.S)
    text = re.sub(r"<i>(.*?)</i>", r"*\1*", text, flags=re.I | re.S)
    return text


def load():
    if not os.path.exists(STATUS_PATH):
        return {"schema": 1, "updated_at": now(), "revisions": [], "decisions": {}, "items": {}}
    with open(STATUS_PATH, encoding="utf-8") as f:
        return json.load(f)


def save(data):
    data["updated_at"] = now()
    with open(STATUS_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")


def spec_items():
    for section in C.SECTIONS:
        for item in section.get("items", []):
            yield section["num"], section["title"], item


def spec_decisions():
    for did, name, question, rec in C.DECISIONS:
        yield did, name, question, rec


# ---------------------------------------------------------------- commands
def cmd_sync(args):
    data = load()
    added = 0
    for sec_num, sec_title, item in spec_items():
        iid = item["id"]
        if iid not in data["items"]:
            added += 1
            data["items"][iid] = {
                "id": iid,
                "section": sec_num,
                "section_title": sec_title,
                "title": item["title"],
                "kind": item["kind"],
                "priority": item["priority"],
                "release": item["release"],
                "effort": item["effort"],
                "status": "not_started",
                "qa": C.ITEM_QA.get(iid, []),
                "decisions": re.findall(r"\bD\d+\b", item.get("decision", "") or ""),
                "summary": "",
                "files": [],
                "migrations": [],
                "commits": [],
                "verification": [],
                "qa_results": {},
                "flow": [],
                "evidence": [],
                "notes": "",
                "blocked_reason": "",
                "started_at": None,
                "completed_at": None,
                "report": None,
            }
    # keep titles in step with the document without touching state
    for sec_num, sec_title, item in spec_items():
        rec = data["items"][item["id"]]
        rec["title"] = item["title"]
        rec["section"] = sec_num
        rec["section_title"] = sec_title
        rec["release"] = item["release"]
        rec["priority"] = item["priority"]
        rec["kind"] = item["kind"]
        rec["qa"] = C.ITEM_QA.get(item["id"], [])
        rec["decisions"] = re.findall(r"\bD\d+\b", item.get("decision", "") or "")

    for did, name, question, rec in spec_decisions():
        d = data["decisions"].setdefault(did, {})
        d["name"] = name
        d["question"] = question
        d.setdefault("recommendation", rec)
        d.setdefault("answered", False)
        d.setdefault("answer", None)
        d.setdefault("answered_at", None)
        d.setdefault("answered_by", None)

    save(data)
    print("sync: %d item(s) added, %d total, %d decision(s)"
          % (added, len(data["items"]), len(data["decisions"])))
    return 0


def cmd_list(args):
    data = load()
    seen_section = None
    for sec_num, sec_title, item in spec_items():
        rec = data["items"].get(item["id"], {})
        if sec_num != seen_section:
            print("\n%s  %s" % (sec_num.rjust(4), sec_title))
            seen_section = sec_num
        st = rec.get("status", "not_started")
        extra = ""
        if st == "done":
            extra = "  [%d evidence, %s]" % (len(rec.get("evidence", [])),
                                             (rec.get("completed_at") or "")[:10])
        elif st == "blocked":
            extra = "  [%s]" % (rec.get("blocked_reason") or "no reason recorded")[:60]
        print("  %-4s %-11s %-58s%s" % (item["id"], STATUS_LABEL[st], item["title"][:58], extra))
    print()
    return 0


def cmd_show(args):
    data = load()
    rec = data["items"].get(args.id)
    if not rec:
        die("no such item: %s" % args.id)
    print(json.dumps(rec, indent=2, ensure_ascii=False))
    return 0


def require(data, iid):
    rec = data["items"].get(iid)
    if not rec:
        die("no such item: %s (run `qa.py sync` first)" % iid)
    return rec


def cmd_start(args):
    data = load()
    rec = require(data, args.id)
    if rec["status"] == "done":
        die("item %s is already done; reopen it first" % args.id)
    rec["status"] = "in_progress"
    rec["started_at"] = rec["started_at"] or now()
    rec["blocked_reason"] = ""
    save(data)
    print("%s -> in_progress" % args.id)
    return 0


def cmd_block(args):
    data = load()
    rec = require(data, args.id)
    rec["status"] = "blocked"
    rec["blocked_reason"] = args.reason
    save(data)
    print("%s -> blocked: %s" % (args.id, args.reason))
    return 0


def parse_kv(pairs, sep):
    out = []
    for p in pairs or []:
        if sep not in p:
            die("expected '%s' with a %r separator, got: %r" % (sep, sep, p))
        left, right = p.split(sep, 1)
        out.append((left.strip(), right.strip()))
    return out


def cmd_done(args):
    data = load()
    rec = require(data, args.id)

    problems = []

    # 1. decisions
    unanswered = [d for d in rec.get("decisions", [])
                  if not data["decisions"].get(d, {}).get("answered")]
    if unanswered:
        problems.append("unanswered decision(s): %s" % ", ".join(unanswered))

    # 2. QA results
    qa_results = dict(rec.get("qa_results") or {})
    for qid, verdict in parse_kv(args.qa, "="):
        qa_results[qid] = verdict
    missing_qa = [q for q in rec.get("qa", []) if qa_results.get(q, "").lower() != "pass"]
    if missing_qa:
        problems.append("QA rows without a pass: %s" % ", ".join(missing_qa))
    unknown = [q for q in qa_results if q not in {r[0] for r in C.QA_MATRIX}]
    if unknown:
        problems.append("unknown QA id(s): %s" % ", ".join(unknown))

    # 3. evidence
    evidence = list(rec.get("evidence") or [])
    for spec in args.evidence or []:
        path, _, caption = spec.partition("|")
        path = path.strip()
        caption = caption.strip()
        full = path if os.path.isabs(path) else os.path.join(QA_DIR, path)
        if not os.path.exists(full):
            problems.append("evidence file not found: %s" % path)
            continue
        if os.path.splitext(full)[1].lower() not in IMAGE_EXT:
            problems.append("evidence must be a screenshot (png/jpg/webp): %s" % path)
            continue
        if not caption:
            problems.append("evidence needs a caption (path|caption): %s" % path)
            continue
        evidence.append({
            "type": "screenshot",
            "path": path.replace("\\", "/"),
            "caption": caption,
            "width": args.width,
            "height": args.height,
            "taken_at": now(),
        })
    if not evidence:
        problems.append("no evidence attached (at least one screenshot is required)")

    # 4. flow
    flow = list(rec.get("flow") or [])
    for spec in args.flow or []:
        parts = [p.strip() for p in spec.split("|")]
        if len(parts) != 3 or not all(parts):
            problems.append("flow needs 'action|expected|observed': %r" % spec)
            continue
        flow.append({"step": len(flow) + 1, "action": parts[0],
                     "expected": parts[1], "observed": parts[2]})
    if not flow:
        problems.append("no reproduction flow recorded (--flow 'action|expected|observed')")

    # 5. verification
    verification = list(rec.get("verification") or [])
    for cmd, outcome in parse_kv(args.verify, "=>"):
        verification.append({"command": cmd, "outcome": outcome, "at": now()})
    if not verification:
        problems.append("no verification command recorded (--verify 'command => outcome')")

    if not args.summary:
        problems.append("--summary is required (what changed, in one sentence)")

    if problems:
        print("REFUSED: %s is not done yet.\n" % args.id)
        for p in problems:
            print("  - " + p)
        print("\nNothing was written. Fix the list above, then run the command again.")
        return 2

    rec.update({
        "status": "done",
        "summary": args.summary,
        "files": rec.get("files", []) + list(args.file or []),
        "migrations": rec.get("migrations", []) + list(args.migration or []),
        "commits": rec.get("commits", []) + list(args.commit or []),
        "verification": verification,
        "qa_results": qa_results,
        "flow": flow,
        "evidence": evidence,
        "notes": args.notes or rec.get("notes", ""),
        "blocked_reason": "",
        "completed_at": now(),
        "started_at": rec.get("started_at") or now(),
    })
    # de-duplicate path lists
    for key in ("files", "migrations", "commits"):
        seen, out = set(), []
        for v in rec[key]:
            if v not in seen:
                seen.add(v)
                out.append(v)
        rec[key] = out

    data.setdefault("revisions", []).append({
        "at": now(),
        "kind": "item_done",
        "item": args.id,
        "text": "%s completed - %s" % (args.id, args.summary),
        "evidence": len(evidence),
    })
    save(data)

    write_report(data, args.id)
    print("%s -> done (%d evidence file(s), report written)" % (args.id, len(evidence)))

    if not args.no_build:
        cmd_build(argparse.Namespace(quiet=True))
    return 0


def cmd_decide(args):
    data = load()
    d = data["decisions"].get(args.id)
    if not d:
        die("no such decision: %s" % args.id)
    d["answered"] = True
    d["answer"] = args.answer
    d["answered_at"] = now()
    d["answered_by"] = args.by or "Guidance Office"
    data.setdefault("revisions", []).append({
        "at": now(), "kind": "decision", "item": args.id,
        "text": "%s answered: %s" % (args.id, args.answer),
    })
    save(data)
    print("%s recorded: %s" % (args.id, args.answer))
    return 0


# ---------------------------------------------------------------- outputs
def counts(data):
    c = {s: 0 for s in STATUSES}
    for rec in data["items"].values():
        c[rec.get("status", "not_started")] = c.get(rec.get("status", "not_started"), 0) + 1
    c["total"] = len(data["items"])
    return c


def progress_line(data):
    c = counts(data)
    pct = (100.0 * c["done"] / c["total"]) if c["total"] else 0.0
    return "%.0f%% complete - %d of %d items done, %d in progress, %d blocked" % (
        pct, c["done"], c["total"], c["in_progress"], c["blocked"])


def write_status_md(data):
    lines = []
    lines.append("# Chekie QA - build status")
    lines.append("")
    lines.append("_Generated by `tools/qa.py build`. Do not edit by hand._")
    lines.append("")
    lines.append("- Updated: `%s`" % data.get("updated_at", ""))
    lines.append("- %s" % progress_line(data))
    lines.append("")
    lines.append("| Item | Status | Release | Evidence | Completed | Title |")
    lines.append("| --- | --- | --- | --- | --- | --- |")
    for sec_num, sec_title, item in spec_items():
        rec = data["items"].get(item["id"], {})
        st = rec.get("status", "not_started")
        ev = len(rec.get("evidence", []))
        comp = (rec.get("completed_at") or "")[:10]
        lines.append("| %s | %s | %s | %s | %s | %s |" % (
            item["id"], STATUS_LABEL[st], item["release"], ev or "", comp, item["title"]))
    lines.append("")
    done_items = [i for i in data["items"].values() if i.get("status") == "done"]
    if done_items:
        lines.append("## Evidence index")
        lines.append("")
        for rec in sorted(done_items, key=lambda r: r["id"]):
            lines.append("### %s - %s" % (rec["id"], rec["title"]))
            lines.append("")
            if rec.get("summary"):
                lines.append("_%s_" % rec["summary"])
                lines.append("")
            for ev in rec.get("evidence", []):
                lines.append("- `%s` - %s" % (ev["path"], ev["caption"]))
            if rec.get("flow"):
                lines.append("")
                lines.append("| # | Action | Expected | Observed |")
                lines.append("| --- | --- | --- | --- |")
                for f in rec["flow"]:
                    lines.append("| %s | %s | %s | %s |" % (
                        f["step"], f["action"], f["expected"], f["observed"]))
            lines.append("")
    with open(os.path.join(QA_DIR, "STATUS.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return os.path.join(QA_DIR, "STATUS.md")


def write_report(data, iid):
    rec = data["items"][iid]
    os.makedirs(REPORTS_DIR, exist_ok=True)
    name = "%s-%s.md" % (iid, slug(rec["title"]))
    path = os.path.join(REPORTS_DIR, name)

    spec = {i["id"]: i for _, _, i in spec_items()}.get(iid, {})
    lines = []
    lines.append("# %s - %s" % (iid, rec["title"]))
    lines.append("")
    lines.append("**Status:** %s  " % STATUS_LABEL[rec["status"]])
    lines.append("**Release:** %s  " % rec.get("release", ""))
    lines.append("**Priority:** %s  " % rec.get("priority", ""))
    lines.append("**Completed:** %s  " % (rec.get("completed_at") or "-"))
    lines.append("**Build:** %s" % data.get("build", {}).get("ref", "-"))
    lines.append("")
    if rec.get("summary"):
        lines.append("## What changed")
        lines.append("")
        lines.append(md_inline(rec["summary"]))
        lines.append("")
    if spec.get("reported"):
        lines.append("## Reported")
        lines.append("")
        lines.append(md_inline(spec["reported"]))
        lines.append("")
    if spec.get("will"):
        lines.append("## Planned change")
        lines.append("")
        for w in spec["will"]:
            lines.append("- " + md_inline(w))
        lines.append("")
    if rec.get("flow"):
        lines.append("## How it was reproduced and verified")
        lines.append("")
        lines.append("| # | Action | Expected | Observed |")
        lines.append("| --- | --- | --- | --- |")
        for f in rec["flow"]:
            lines.append("| %s | %s | %s | %s |" % (
                f["step"], md_inline(f["action"]), md_inline(f["expected"]),
                md_inline(f["observed"])))
        lines.append("")
    if rec.get("evidence"):
        lines.append("## Evidence")
        lines.append("")
        for i, ev in enumerate(rec["evidence"], start=1):
            lines.append("![%s](../../%s)" % (ev["caption"], ev["path"]))
            lines.append("")
            lines.append("*%d. %s (%s)*" % (i, ev["caption"], ev.get("taken_at", "")))
            lines.append("")
    if rec.get("verification"):
        lines.append("## Verification")
        lines.append("")
        lines.append("| Command | Outcome | When |")
        lines.append("| --- | --- | --- |")
        for v in rec["verification"]:
            lines.append("| `%s` | %s | %s |" % (v["command"], v["outcome"], v.get("at", "")[:16]))
        lines.append("")
    if rec.get("qa"):
        lines.append("## QA matrix rows")
        lines.append("")
        for q in rec["qa"]:
            lines.append("- %s - **%s**" % (q, rec.get("qa_results", {}).get(q, "not run")))
        lines.append("")
    if rec.get("files") or rec.get("migrations") or rec.get("commits"):
        lines.append("## Touched")
        lines.append("")
        for f_ in rec.get("files", []):
            lines.append("- `%s`" % f_)
        for m in rec.get("migrations", []):
            lines.append("- migration %s" % m)
        for c in rec.get("commits", []):
            lines.append("- commit `%s`" % c)
        lines.append("")

    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    rec["report"] = os.path.join("reports", name).replace("\\", "/")
    save(data)
    return path


def cmd_report(args):
    data = load()
    require(data, args.id)
    print("wrote", write_report(data, args.id))
    return 0


def cmd_build(args):
    data = load()
    md = write_status_md(data)
    build_pdf = os.path.join(QA_DIR, "build_qa_pdf.py")
    if os.path.exists(build_pdf) and not getattr(args, "no_pdf", False):
        env = dict(os.environ, QA_STATUS=STATUS_PATH)
        r = subprocess.run([sys.executable, build_pdf], cwd=QA_DIR, env=env,
                           capture_output=True, text=True)
        if r.returncode != 0:
            sys.stderr.write(r.stdout + r.stderr)
            die("PDF build failed")
        data = load()
        data.setdefault("build", {})
        data["build"]["pdf"] = PDF_NAME
        data["build"]["built_at"] = now()
        save(data)
        print(r.stdout.strip())
        print("PDF rebuilt from the ledger: %s/%s" % (QA_DIR, PDF_NAME))
    print("status board:", md)
    print(progress_line(data))
    return 0


def cmd_progress(args):
    print(progress_line(load()))
    return 0


def cmd_check(args):
    data = load()
    problems = []
    known_qa = {r[0] for r in C.QA_MATRIX}
    known_items = {i["id"] for _, _, i in spec_items()}
    for iid, rec in data["items"].items():
        if iid not in known_items:
            problems.append("%s: not in the specification" % iid)
        if rec.get("status") not in STATUSES:
            problems.append("%s: bad status %r" % (iid, rec.get("status")))
        if rec.get("status") == "done":
            if not rec.get("evidence"):
                problems.append("%s: done without evidence" % iid)
            for ev in rec.get("evidence", []):
                full = os.path.join(QA_DIR, ev["path"])
                if not os.path.exists(full):
                    problems.append("%s: missing evidence file %s" % (iid, ev["path"]))
            if not rec.get("flow"):
                problems.append("%s: done without a reproduction flow" % iid)
            if not rec.get("verification"):
                problems.append("%s: done without verification" % iid)
            for q in rec.get("qa", []):
                if rec.get("qa_results", {}).get(q, "").lower() != "pass":
                    problems.append("%s: QA %s not passing" % (iid, q))
        for q in rec.get("qa", []):
            if q not in known_qa:
                problems.append("%s: unknown QA row %s" % (iid, q))
        for d in rec.get("decisions", []):
            if d not in data.get("decisions", {}):
                problems.append("%s: unknown decision %s" % (iid, d))
    if problems:
        print("check: %d problem(s)" % len(problems))
        for p in problems:
            print("  - " + p)
        return 1
    print("check: clean (%d items, %d done)" % (len(data["items"]),
                                                counts(data)["done"]))
    return 0


def die(msg):
    sys.stderr.write(msg + "\n")
    raise SystemExit(1)


# ---------------------------------------------------------------- cli
def main(argv=None):
    p = argparse.ArgumentParser(prog="qa.py", description="Chekie QA status ledger")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("sync").set_defaults(fn=cmd_sync)
    sub.add_parser("list").set_defaults(fn=cmd_list)
    sub.add_parser("progress").set_defaults(fn=cmd_progress)
    sub.add_parser("check").set_defaults(fn=cmd_check)

    s = sub.add_parser("show"); s.add_argument("id"); s.set_defaults(fn=cmd_show)
    s = sub.add_parser("start"); s.add_argument("id"); s.set_defaults(fn=cmd_start)
    s = sub.add_parser("block"); s.add_argument("id"); s.add_argument("--reason", required=True)
    s.set_defaults(fn=cmd_block)
    s = sub.add_parser("report"); s.add_argument("id"); s.set_defaults(fn=cmd_report)

    s = sub.add_parser("done")
    s.add_argument("id")
    s.add_argument("--summary", required=True)
    s.add_argument("--file", action="append", default=[])
    s.add_argument("--migration", action="append", default=[])
    s.add_argument("--commit", action="append", default=[])
    s.add_argument("--verify", action="append", default=[])
    s.add_argument("--qa", action="append", default=[])
    s.add_argument("--flow", action="append", default=[])
    s.add_argument("--evidence", action="append", default=[])
    s.add_argument("--width", type=int, default=1440)
    s.add_argument("--height", type=int, default=900)
    s.add_argument("--notes", default="")
    s.add_argument("--no-build", action="store_true")
    s.set_defaults(fn=cmd_done)

    s = sub.add_parser("decide")
    s.add_argument("id")
    s.add_argument("--answer", required=True)
    s.add_argument("--by", default="")
    s.set_defaults(fn=cmd_decide)

    s = sub.add_parser("build")
    s.add_argument("--no-pdf", action="store_true")
    s.set_defaults(fn=cmd_build)

    args = p.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
