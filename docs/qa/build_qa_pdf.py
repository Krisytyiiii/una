# -*- coding: utf-8 -*-
"""Render the client-facing QA response PDF."""

import os
import sys
import json

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as rl_canvas
from reportlab.platypus import (
    BaseDocTemplate, Frame, PageTemplate, Paragraph, Spacer, Table, TableStyle,
    PageBreak, KeepTogether, ListFlowable, ListItem, HRFlowable, NextPageTemplate,
    CondPageBreak, Image,
)
from reportlab.platypus.flowables import Flowable
from reportlab.platypus.tableofcontents import TableOfContents

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import qa_content as C

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "Chekie-QA-Response-2026-12-01.pdf")
STATUS_PATH = os.environ.get("QA_STATUS", os.path.join(HERE, "status.json"))


# ---------------------------------------------------------------- status ledger
STATUS_TONE = {
    "not_started": "grey",
    "in_progress": "info",
    "blocked": "danger",
    "done": "ok",
    "deferred": "warn",
}
STATUS_LABEL = {
    "not_started": "Not started",
    "in_progress": "In progress",
    "blocked": "Blocked",
    "done": "Done \u00b7 verified",
    "deferred": "Deferred",
}


def load_status():
    base = {"items": {}, "decisions": {}, "revisions": [], "updated_at": ""}
    try:
        with open(STATUS_PATH, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return base
    base.update(data or {})
    base.setdefault("items", {})
    base.setdefault("decisions", {})
    base.setdefault("revisions", [])
    return base


STATUS = load_status()


def item_status(iid):
    return STATUS["items"].get(iid, {}).get("status", "not_started")


def status_counts():
    out = {k: 0 for k in STATUS_LABEL}
    for _, _, item in [(s["num"], s["title"], i) for s in C.SECTIONS for i in s.get("items", [])]:
        out[item_status(item["id"])] = out.get(item_status(item["id"]), 0) + 1
    return out


def percent_done():
    c = status_counts()
    total = sum(c.values()) or 1
    return 100.0 * c["done"] / total

# ---------------------------------------------------------------- fonts
F = r"C:\Windows\Fonts"
pdfmetrics.registerFont(TTFont("Segoe", os.path.join(F, "segoeui.ttf")))
pdfmetrics.registerFont(TTFont("SegoeB", os.path.join(F, "segoeuib.ttf")))
pdfmetrics.registerFont(TTFont("SegoeSB", os.path.join(F, "seguisb.ttf")))
pdfmetrics.registerFont(TTFont("SegoeI", os.path.join(F, "segoeuii.ttf")))
pdfmetrics.registerFont(TTFont("Mono", os.path.join(F, "consola.ttf")))
pdfmetrics.registerFontFamily("Segoe", normal="Segoe", bold="SegoeB", italic="SegoeI", boldItalic="SegoeB")
pdfmetrics.registerFontFamily("SegoeSB", normal="SegoeSB", bold="SegoeSB", italic="SegoeSB", boldItalic="SegoeSB")
pdfmetrics.registerFontFamily("Mono", normal="Mono", bold="Mono", italic="Mono", boldItalic="Mono")

INK = colors.HexColor("#1E3A5F")
INK_SOFT = colors.HexColor("#2D5A8E")
MUTED = colors.HexColor("#5A7FA0")
FAINT = colors.HexColor("#8BA4C4")
BLUE = colors.HexColor("#2563EB")
BLUE_DARK = colors.HexColor("#1D4ED8")
CREAM = colors.HexColor("#EFF6FF")
CREAM_2 = colors.HexColor("#DBEAFE")
SUN = colors.HexColor("#FBBF24")
DANGER = colors.HexColor("#DC2626")
WARN = colors.HexColor("#D97706")
SUCCESS = colors.HexColor("#16A34A")
LINE = colors.HexColor("#D7E5F5")
BODY = colors.HexColor("#33475B")

PAGE_W, PAGE_H = A4
MARGIN_L = 20 * mm
MARGIN_R = 18 * mm
MARGIN_T = 22 * mm
MARGIN_B = 20 * mm

# ---------------------------------------------------------------- styles
def st(name, **kw):
    base = dict(fontName="Segoe", fontSize=9.6, leading=14.2, textColor=BODY,
                spaceBefore=0, spaceAfter=0, alignment=TA_LEFT)
    base.update(kw)
    return ParagraphStyle(name, **base)

S = {
    "body": st("body"),
    "lead": st("lead", fontSize=10.6, leading=16, spaceAfter=6),
    "small": st("small", fontSize=8.4, leading=12, textColor=MUTED),
    "h1": st("H1c", fontName="SegoeB", fontSize=19, leading=23, textColor=INK,
             spaceBefore=2, spaceAfter=2),
    "h2": st("H2c", fontName="SegoeSB", fontSize=11.2, leading=15, textColor=INK,
             spaceBefore=0, spaceAfter=0),
    "h3": st("H3c", fontName="SegoeB", fontSize=9.2, leading=12, textColor=INK,
             spaceAfter=3),
    "label": st("label", fontName="SegoeB", fontSize=7.2, leading=9.5, textColor=MUTED,
                spaceBefore=0, spaceAfter=2),
    "bullet": st("bullet", fontSize=9.3, leading=13.4, leftIndent=11, bulletIndent=1,
                 spaceAfter=2.6),
    "note": st("note", fontSize=8.6, leading=12.4, textColor=INK_SOFT),
    "cell": st("cell", fontSize=8.3, leading=11.4),
    "cellb": st("cellb", fontName="SegoeSB", fontSize=8.3, leading=11.4, textColor=INK),
    "cellhead": st("cellhead", fontName="SegoeB", fontSize=7.0, leading=9, textColor=colors.white),
    "toc0": st("toc0", fontName="SegoeSB", fontSize=9.3, leading=12.6, textColor=INK,
               spaceBefore=2.5),
    "toc1": st("toc1", fontSize=8.4, leading=11.2, textColor=BODY, leftIndent=12),
}


def P(text, style="body"):
    return Paragraph(text, S[style])


def label(text):
    return Paragraph(text.upper(), S["label"])


def bullets(items, style="bullet"):
    out = []
    for it in items:
        out.append(Paragraph(it, S[style], bulletText="\u2022"))
    return out


class Rule(Flowable):
    """Thin coloured rule with optional accent block."""

    def __init__(self, width=None, thickness=1.0, color=LINE, space_before=0, space_after=0):
        Flowable.__init__(self)
        self.width = width
        self.thickness = thickness
        self.color = color
        self.sb = space_before
        self.sa = space_after

    def wrap(self, availWidth, availHeight):
        self.w = self.width or availWidth
        return (self.w, self.thickness + self.sb + self.sa)

    def draw(self):
        self.canv.setStrokeColor(self.color)
        self.canv.setLineWidth(self.thickness)
        self.canv.line(0, self.sa, self.w, self.sa)


class AccentBar(Flowable):
    def __init__(self, height=3.0, width=26 * mm, color=SUN):
        Flowable.__init__(self)
        self.h = height
        self.w = width
        self.color = color

    def wrap(self, aw, ah):
        return (self.w, self.h + 4)

    def draw(self):
        self.canv.setFillColor(self.color)
        self.canv.roundRect(0, 2, self.w, self.h, 1.2, stroke=0, fill=1)


# ---------------------------------------------------------------- doc
class Doc(BaseDocTemplate):
    def __init__(self, path, **kw):
        BaseDocTemplate.__init__(self, path, pagesize=A4,
                                 leftMargin=MARGIN_L, rightMargin=MARGIN_R,
                                 topMargin=MARGIN_T, bottomMargin=MARGIN_B,
                                 title="Chekie Guidance - Client QA Response & Remediation Plan",
                                 author="Chekie Platform Engineering",
                                 subject="Response to the guidance-office QA review",
                                 creator="Chekie")
        frame_cover = Frame(MARGIN_L, MARGIN_B, PAGE_W - MARGIN_L - MARGIN_R,
                            PAGE_H - MARGIN_T - MARGIN_B, id="cover",
                            leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        frame_body = Frame(MARGIN_L, MARGIN_B, PAGE_W - MARGIN_L - MARGIN_R,
                           PAGE_H - MARGIN_T - MARGIN_B, id="body",
                           leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
        self.addPageTemplates([
            PageTemplate(id="cover", frames=[frame_cover], onPage=self.cover_bg),
            PageTemplate(id="body", frames=[frame_body], onPage=self.body_bg),
        ])

    # -- decoration ------------------------------------------------------
    def cover_bg(self, canv, doc):
        canv.saveState()
        canv.setFillColor(colors.HexColor("#0F2743"))
        canv.rect(0, 0, PAGE_W, PAGE_H, stroke=0, fill=1)
        # soft bands
        canv.setFillColor(colors.HexColor("#14375C"))
        canv.rect(0, PAGE_H - 118 * mm, PAGE_W, 118 * mm, stroke=0, fill=1)
        canv.setFillColor(colors.HexColor("#17426C"))
        canv.rect(PAGE_W - 34 * mm, PAGE_H - 118 * mm, 34 * mm, 118 * mm, stroke=0, fill=1)
        # footer band
        canv.setFillColor(colors.HexColor("#0B1E33"))
        canv.rect(0, 0, PAGE_W, 34 * mm, stroke=0, fill=1)
        canv.restoreState()

    def body_bg(self, canv, doc):
        canv.saveState()
        canv.setStrokeColor(LINE)
        canv.setLineWidth(0.6)
        y = PAGE_H - MARGIN_T + 6 * mm
        canv.line(MARGIN_L, y, PAGE_W - MARGIN_R, y)
        canv.setFont("Segoe", 7.2)
        canv.setFillColor(FAINT)
        canv.drawString(MARGIN_L, y + 2.2 * mm,
                        "CHEKIE GUIDANCE  \u00b7  CLIENT QA RESPONSE & REMEDIATION PLAN")
        canv.drawRightString(PAGE_W - MARGIN_R, y + 2.2 * mm,
                             "%s  \u00b7  v%s" % (C.DOC["ref"], C.DOC["version"]))
        # footer
        fy = MARGIN_B - 7 * mm
        canv.line(MARGIN_L, fy + 4 * mm, PAGE_W - MARGIN_R, fy + 4 * mm)
        canv.setFont("Segoe", 7.2)
        canv.drawString(MARGIN_L, fy,
                        "Confidential \u2014 prepared for the DOrSU Guidance Office")
        canv.drawRightString(PAGE_W - MARGIN_R, fy, "Page %d" % doc.page)
        canv.restoreState()

    # -- toc / outline ---------------------------------------------------
    def afterFlowable(self, flowable):
        if isinstance(flowable, Paragraph):
            name = flowable.style.name
            text = flowable.getPlainText()
            if name in ("H1c", "H2c"):
                level = 0 if name == "H1c" else 1
                key = "s%d" % id(flowable)
                self.canv.bookmarkPage(key)
                self.canv.addOutlineEntry(text[:80], key, level=level, closed=(level == 0))
                self.notify("TOCEntry", (level, text, self.page, key))


# ---------------------------------------------------------------- cover
def cover():
    story = [Spacer(1, 22 * mm)]

    brand = Paragraph(
        "<font name='SegoeB' size='10.5' color='#FFFFFF'>CHEKIE</font>"
        "<font name='Segoe' size='10.5' color='#8BA4C4'>  \u00b7  DOrSU GUIDANCE</font>", S["body"])
    story.append(brand)
    story.append(Spacer(1, 30 * mm))
    story.append(AccentBar(width=28 * mm, height=2.6))
    story.append(Spacer(1, 5 * mm))

    title = Paragraph(C.DOC["title"].replace("\n", "<br/>"),
                      ParagraphStyle("cov", fontName="SegoeB", fontSize=33, leading=38,
                                     textColor=colors.white, spaceAfter=0))
    story.append(title)
    story.append(Spacer(1, 7 * mm))
    story.append(Paragraph(C.DOC["subtitle"],
                           ParagraphStyle("covsub", fontName="Segoe", fontSize=12, leading=17.5,
                                          textColor=colors.HexColor("#BFDBFE"))))
    story.append(Spacer(1, 54 * mm))

    meta_rows = [
        ("Document", C.DOC["ref"] + "  \u00b7  version " + C.DOC["version"]),
        ("Date", C.DOC["date"]),
        ("Prepared for", C.DOC["for"]),
        ("Prepared by", C.DOC["by"]),
        ("Build verified", C.DOC["branch"]),
        ("Classification", C.DOC["classification"]),
    ]
    data = []
    for k, v in meta_rows:
        data.append([
            Paragraph(k.upper(), ParagraphStyle("mk", fontName="SegoeB", fontSize=7,
                                                textColor=colors.HexColor("#8BA4C4"),
                                                leading=10)),
            Paragraph(v, ParagraphStyle("mv", fontName="Segoe", fontSize=8.8,
                                        textColor=colors.HexColor("#E6EEF8"), leading=12)),
        ])
    t = Table(data, colWidths=[34 * mm, PAGE_W - MARGIN_L - MARGIN_R - 34 * mm])
    t.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("LINEBELOW", (0, 0), (-1, -2), 0.4, colors.HexColor("#234C77")),
    ]))
    story.append(t)

    story.append(Spacer(1, 12 * mm))
    story.append(Paragraph(
        "This response answers every item in the QA document of 1 December 2026, states what the "
        "current build actually does, and separates confirmed defects from enhancements and from "
        "decisions that belong to the Guidance Office.",
        ParagraphStyle("covnote", fontName="Segoe", fontSize=9.2, leading=14,
                       textColor=colors.HexColor("#9DB6D4"))))
    return story


# ---------------------------------------------------------------- helpers
def stats_strip():
    cells = []
    for num, cap in C.EXEC_STATS:
        cells.append([
            Paragraph(num, ParagraphStyle("sn", fontName="SegoeB", fontSize=21, leading=24,
                                          textColor=INK)),
            Paragraph(cap.upper(), ParagraphStyle("sc", fontName="SegoeB", fontSize=6.6,
                                                  leading=9, textColor=MUTED)),
        ])
    inner = []
    for c in cells:
        tt = Table([[c[0]], [c[1]]], colWidths=[42 * mm])
        tt.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0),
                                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                                ("TOPPADDING", (0, 0), (-1, -1), 0),
                                ("BOTTOMPADDING", (0, 0), (-1, -1), 0)]))
        inner.append(tt)
    row = Table([inner], colWidths=[(PAGE_W - MARGIN_L - MARGIN_R) / 4.0] * 4)
    row.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 10),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 12),
        ("LINEABOVE", (0, 0), (-1, 0), 0.8, LINE),
        ("LINEBELOW", (0, 0), (-1, 0), 0.8, LINE),
    ]))
    return row


def section_head(num, title):
    block = [
        Spacer(1, 4 * mm),
        Paragraph('<font color="#8BA4C4">SECTION %s</font>' % num,
                  ParagraphStyle("sn2", fontName="SegoeB", fontSize=7.4, leading=10,
                                 textColor=FAINT, spaceAfter=3)),
        Paragraph(title, S["h1"]),
        AccentBar(),
        Spacer(1, 2 * mm),
    ]
    return block


def pill(text, kind):
    palette = {
        "danger": (colors.HexColor("#FEE2E2"), DANGER),
        "warn": (colors.HexColor("#FEF3C7"), colors.HexColor("#B45309")),
        "info": (colors.HexColor("#DBEAFE"), BLUE_DARK),
        "ok": (colors.HexColor("#DCFCE7"), colors.HexColor("#15803D")),
        "grey": (colors.HexColor("#EEF2F7"), INK_SOFT),
    }
    bg, fg = palette[kind]
    p = Paragraph(text,
                  ParagraphStyle("pill", fontName="SegoeB", fontSize=6.9, leading=9,
                                 textColor=fg, alignment=TA_CENTER))
    t = Table([[p]], colWidths=[None])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), bg),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 2.2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 2.6),
        ("ROUNDEDCORNERS", [4, 4, 4, 4]),
    ]))
    return t


KIND_TONE = {"Defect": "danger", "Enhancement": "info", "New feature": "ok", "Decision": "warn"}


def item_block(item):
    kind_label = C.KIND[item["kind"]]
    pr_label, pr_tone = C.PRIORITY[item["priority"]]
    mt = Table([[
        pill(kind_label, KIND_TONE[kind_label]),
        pill(pr_label, pr_tone),
        pill("Release " + item["release"], "grey"),
        pill("Effort " + item["effort"], "grey"),
    ]], colWidths=[34 * mm, 30 * mm, 30 * mm, 32 * mm], hAlign="LEFT")
    mt.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 2),
        ("TOPPADDING", (0, 0), (-1, -1), 0),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))

    head_block = [
        Paragraph('<font color="#8BA4C4">%s</font>&nbsp;&nbsp;%s' % (item["id"], item["title"]),
                  S["h2"]),
        Spacer(1, 3),
        mt,
        Spacer(1, 7),
        label("Reported"),
        P(item["reported"]),
        Spacer(1, 5),
        label("Verified in the current build"),
        P(item["verified"]),
        Spacer(1, 6),
    ]

    flow = [KeepTogether(head_block)]

    def block(lbl, content, gap=6):
        flow.append(label(lbl))
        if isinstance(content, str):
            flow.append(P(content))
        else:
            flow.extend(content)
        flow.append(Spacer(1, gap))

    block("What we will build", bullets(item["will"]), 6)
    block("Acceptance criteria", bullets(item["accept"]), 4)
    if item.get("decision"):
        d = Table([[Paragraph(item["decision"], S["note"])]], colWidths=[None])
        d.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#FFFBEB")),
            ("LINEBEFORE", (0, 0), (0, -1), 3, SUN),
            ("LEFTPADDING", (0, 0), (-1, -1), 8),
            ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ]))
        flow.append(d)
        flow.append(Spacer(1, 3))
    return flow


# ---------------------------------------------------------------- sections
def summary_table():
    head = [Paragraph(h.upper(), S["cellhead"]) for h in
            ["Item", "Feedback", "Type", "Priority", "Release"]]
    rows = [head]
    for iid, title, kind, pri, rel in C.SUMMARY_ROWS:
        rows.append([
            Paragraph(iid, S["cellb"]),
            Paragraph(title, S["cell"]),
            Paragraph(kind, S["cell"]),
            Paragraph(pri, S["cellb"] if pri == "P0" else S["cell"]),
            Paragraph(rel, S["cell"]),
        ])
    w = PAGE_W - MARGIN_L - MARGIN_R
    t = Table(rows, colWidths=[12 * mm, w - 12 * mm - 30 * mm - 18 * mm - 17 * mm, 30 * mm, 18 * mm, 17 * mm],
              repeatRows=1)
    style = [
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 4.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
    ]
    for i, row in enumerate(C.SUMMARY_ROWS, start=1):
        if row[3] == "P0":
            style.append(("TEXTCOLOR", (3, i), (3, i), DANGER))
        if i % 2 == 0:
            style.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#F7FAFE")))
    t.setStyle(TableStyle(style))
    return t


def decisions_table():
    head = [Paragraph(h.upper(), S["cellhead"]) for h in
            ["#", "Decision", "Question we cannot answer for you", "Our recommendation"]]
    rows = [head]
    for did, name, q, rec in C.DECISIONS:
        rows.append([Paragraph(did, S["cellb"]), Paragraph(name, S["cellb"]),
                     Paragraph(q, S["cell"]), Paragraph(rec, S["cell"])])
    w = PAGE_W - MARGIN_L - MARGIN_R
    t = Table(rows, colWidths=[9 * mm, 34 * mm, 62 * mm, w - 9 * mm - 34 * mm - 62 * mm],
              repeatRows=1)
    stl = [
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
    ]
    for i in range(1, len(rows)):
        if i % 2 == 0:
            stl.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#F7FAFE")))
    t.setStyle(TableStyle(stl))
    return t


def releases_table():
    head = [Paragraph(h.upper(), S["cellhead"]) for h in
            ["Release", "Theme", "Window", "Items", "Scope"]]
    rows = [head]
    for rid, theme, window, scope, items, effort in C.RELEASES:
        rows.append([
            Paragraph("<b>%s</b><br/><font size='7.4' color='#5A7FA0'>%s</font>" % (rid, effort), S["cell"]),
            Paragraph(theme, S["cellb"]),
            Paragraph(window, S["cell"]),
            Paragraph(items, S["cell"]),
            Paragraph(scope, S["cell"]),
        ])
    w = PAGE_W - MARGIN_L - MARGIN_R
    t = Table(rows, colWidths=[24 * mm, 36 * mm, 21 * mm, 30 * mm,
                               w - 24 * mm - 36 * mm - 21 * mm - 30 * mm],
              repeatRows=1)
    stl = [
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
    ]
    for i in range(1, len(rows)):
        if i % 2 == 0:
            stl.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#F7FAFE")))
    t.setStyle(TableStyle(stl))
    return t


def schema_table():
    head = [Paragraph(h.upper(), S["cellhead"]) for h in ["Migration", "Change", "What it does"]]
    rows = [head]
    for num, name, desc in C.SCHEMA:
        rows.append([Paragraph(num, S["cellb"]), Paragraph(name, S["cellb"]), Paragraph(desc, S["cell"])])
    w = PAGE_W - MARGIN_L - MARGIN_R
    t = Table(rows, colWidths=[18 * mm, 62 * mm, w - 18 * mm - 62 * mm], repeatRows=1)
    stl = [
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 4.4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.4),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
    ]
    for i in range(1, len(rows)):
        if i % 2 == 0:
            stl.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#F7FAFE")))
    t.setStyle(TableStyle(stl))
    return t


def qa_table():
    qa_cell = ParagraphStyle("qacell", fontName="Segoe", fontSize=7.9, leading=10.4, textColor=BODY)
    qa_head = ParagraphStyle("qahead", fontName="SegoeB", fontSize=6.8, leading=8.8, textColor=colors.white)
    head = [Paragraph(h.upper(), qa_head) for h in ["ID", "Area", "Test the office can run"]]
    rows = [head]
    for qid, area, test in C.QA_MATRIX:
        rows.append([Paragraph(qid, ParagraphStyle("qaid", parent=qa_cell, fontName="SegoeSB",
                                                   textColor=INK)),
                     Paragraph(area, ParagraphStyle("qaarea", parent=qa_cell, fontName="SegoeSB",
                                                    textColor=INK)),
                     Paragraph(test, qa_cell)])
    w = PAGE_W - MARGIN_L - MARGIN_R
    t = Table(rows, colWidths=[13 * mm, 32 * mm, w - 13 * mm - 32 * mm], repeatRows=1)
    stl = [
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 3.3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3.3),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
    ]
    for i in range(1, len(rows)):
        if i % 2 == 0:
            stl.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#F7FAFE")))
    t.setStyle(TableStyle(stl))
    return t


def trace_table():
    head = [Paragraph(h.upper(), S["cellhead"]) for h in ["Your document says", "Answered in"]]
    rows = [head]
    for text, ref in C.TRACE:
        rows.append([Paragraph(text, S["cell"]), Paragraph(ref, S["cellb"])])
    w = PAGE_W - MARGIN_L - MARGIN_R
    t = Table(rows, colWidths=[w - 40 * mm, 40 * mm], repeatRows=1)
    stl = [
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 4.4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.4),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
    ]
    for i in range(1, len(rows)):
        if i % 2 == 0:
            stl.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#F7FAFE")))
    t.setStyle(TableStyle(stl))
    return t


def callout(title, body, tone="info"):
    bg, bar = {
        "info": (colors.HexColor("#EFF6FF"), BLUE),
        "warn": (colors.HexColor("#FFFBEB"), SUN),
        "danger": (colors.HexColor("#FEF2F2"), DANGER),
    }[tone]
    inner = [Paragraph(title, ParagraphStyle("ct", fontName="SegoeSB", fontSize=9.2,
                                             leading=12.5, textColor=INK, spaceAfter=3)),
             Paragraph(body, ParagraphStyle("cb", fontName="Segoe", fontSize=8.8,
                                            leading=13, textColor=BODY))]
    t = Table([[inner]], colWidths=[PAGE_W - MARGIN_L - MARGIN_R])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), bg),
        ("LINEBEFORE", (0, 0), (0, -1), 3, bar),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
    ]))
    return t


# ---------------------------------------------------------------- build
def build():
    doc = Doc(OUT)

    toc = TableOfContents(tableStyle=TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 0),
        ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 1.2),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 1.2),
    ]))
    toc.levelStyles = [S["toc0"], S["toc1"]]
    toc.dotsMinLevel = 0

    story = cover() + [NextPageTemplate("body"), PageBreak()]

    # -- contents
    story.append(Paragraph("Contents", ParagraphStyle(
        "tochead", fontName="SegoeB", fontSize=19, leading=23, textColor=INK)))
    story.append(AccentBar(width=22 * mm))
    story.append(Spacer(1, 6 * mm))
    story.append(toc)
    story.append(PageBreak())

    # -- executive summary
    story.append(P("Executive summary", "h1"))
    story.append(AccentBar(width=22 * mm))
    story.append(Spacer(1, 5 * mm))
    story.append(P(C.EXEC_INTRO, "lead"))
    story.append(Spacer(1, 2 * mm))
    story.append(stats_strip())
    story.append(Spacer(1, 4 * mm))

    for head, text in C.EXEC_FINDINGS:
        story.append(Paragraph(head, ParagraphStyle("fh", fontName="SegoeSB", fontSize=10,
                                                    leading=14, textColor=INK, spaceAfter=2)))
        story.append(P(text))
        story.append(Spacer(1, 4 * mm))

    story.append(Spacer(1, 2 * mm))
    story.append(callout(
        "What we are not doing",
        "We are not changing any privacy rule, delivery guarantee or clinical gate as part of this "
        "response. Anything that would \u2014 blocking a student, auto-sharing identity, opening chat to every "
        "counselor, sending clinical text through a notification \u2014 is specified here and held for a written "
        "decision from the Guidance Office. That is the main reason this document separates \u201cverified\u201d "
        "findings from \u201crecommendations\u201d.", "warn"))

    story.append(Spacer(1, 9 * mm))
    story.append(label("Scope at a glance"))
    story.append(Spacer(1, 3 * mm))
    ws_head = [Paragraph(h.upper(), ParagraphStyle("wsh", fontName="SegoeB", fontSize=6.8,
                                                   leading=9, textColor=colors.white))
               for h in ["Workstream", "Items", "Releases"]]
    ws_rows = [ws_head]
    for name, count, rel in C.WORKSTREAMS:
        ws_rows.append([Paragraph(name, S["cellb"]),
                        Paragraph(count, S["cell"]),
                        Paragraph(rel, S["cell"])])
    wsw = PAGE_W - MARGIN_L - MARGIN_R
    wst = Table(ws_rows, colWidths=[wsw - 26 * mm - 26 * mm, 26 * mm, 26 * mm])
    wst.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), INK),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 4.6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.6),
        ("LINEBELOW", (0, 1), (-1, -1), 0.4, LINE),
        ("BACKGROUND", (0, 2), (-1, 2), colors.HexColor("#F7FAFE")),
        ("BACKGROUND", (0, 4), (-1, 4), colors.HexColor("#F7FAFE")),
        ("BACKGROUND", (0, 6), (-1, 6), colors.HexColor("#F7FAFE")),
    ]))
    story.append(wst)

    story.append(PageBreak())
    sec = C.SECTIONS
    # 1 how to read
    s1 = sec[0]
    story += section_head(s1["num"], s1["title"])
    story.append(P(s1["intro"]))
    story.append(Spacer(1, 4 * mm))
    for lbl, desc in s1["blocks"]:
        row = Table([[Paragraph(lbl.upper(), ParagraphStyle("bl", fontName="SegoeB", fontSize=7.2,
                                                            leading=9.5, textColor=BLUE_DARK)),
                      Paragraph(desc, S["cell"])]],
                    colWidths=[48 * mm, PAGE_W - MARGIN_L - MARGIN_R - 48 * mm])
        row.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE),
        ]))
        story.append(row)
    story.append(Spacer(1, 5 * mm))
    story.append(callout("Estimates and scope", s1["note"]))
    story.append(PageBreak())

    # 2 summary
    s2 = sec[1]
    story += section_head(s2["num"], s2["title"])
    story.append(P(s2["intro"]))
    story.append(Spacer(1, 4 * mm))
    story.append(summary_table())
    story.append(Spacer(1, 4 * mm))
    story.append(P("P0 items are the ones that make the system tell you something untrue \u2014 counts that "
                   "disagree with the rows below them, a notification that never marks itself read, a link that "
                   "opens the wrong place, a check-in that exists but is reported missing. They ship first and are "
                   "re-tested before anything else in R1 is accepted.", "small"))
    story.append(PageBreak())

    # 3..8 workstreams
    for s in sec[2:]:
        story.append(Spacer(1, 8 * mm))
        story.append(CondPageBreak(120 * mm))
        story += section_head(s["num"], s["title"])
        # section intro with a workstream tag
        story.append(P(s["intro"]))
        story.append(Spacer(1, 5 * mm))
        for i, item in enumerate(s["items"]):
            block = item_block(item)
            if i == 0:
                story.extend(block)
            else:
                story.append(Spacer(1, 7 * mm))
                story.append(Rule(thickness=0.5))
                story.append(Spacer(1, 7 * mm))
                story.extend(block)

    # -- decisions
    story.append(PageBreak())
    story += section_head("9", "Decisions we need from the Guidance Office")
    story.append(P("These are product and privacy questions, not engineering gaps. Each has our recommendation; "
                   "none is implemented until it is confirmed in writing, because a wrong default here affects a "
                   "student's safety or anonymity rather than their convenience."))
    story.append(Spacer(1, 5 * mm))
    story.append(decisions_table())
    story.append(Spacer(1, 5 * mm))
    story.append(callout(
        "How to respond",
        "Reply with the decision IDs and either \u201caccept recommendation\u201d or your alternative. D1, D2 and D5 "
        "unblock Release 1 and 2; D4, D8, D9 and D14 are needed before Release 3 can be scheduled.", "info"))
    story.append(PageBreak())

    # -- release plan
    story += section_head("10", "Delivery plan")
    story.append(P("Sequencing is driven by risk, not by the order of the feedback. Release 1 repairs what is "
                   "currently incorrect and cheap to fix, so the office stops receiving misleading numbers while "
                   "the larger changes are built behind it."))
    story.append(Spacer(1, 5 * mm))
    story.append(releases_table())
    story.append(Spacer(1, 6 * mm))
    story.append(Paragraph("Dependencies", ParagraphStyle("hd", fontName="SegoeB", fontSize=10,
                                                          leading=13, textColor=INK, spaceAfter=3)))
    story.append(P("R1 has no external dependency and can start immediately. R2 needs D5 and D6 before the chat "
                   "items are built; the notification and evidence work can proceed in parallel. R3 needs D4, D8, "
                   "D9, D12 and D14, plus the Expo push credentials for the DOrSU organisation."))
    story.append(Spacer(1, 4 * mm))
    story.append(Paragraph("How we verify", ParagraphStyle("hd2", fontName="SegoeB", fontSize=10,
                                                           leading=13, textColor=INK, spaceAfter=3)))
    story.append(P("This build has no automated test runner, and we are not going to invent one mid-project. "
                   "Each item instead ships with the acceptance test in Section 12, a typecheck and a production "
                   "build, and \u2014 for items that touch counts or permissions \u2014 a scripted database check that can be "
                   "re-run by your team before sign-off."))
    story.append(PageBreak())

    # -- schema appendix
    story += section_head("11", "Technical appendix \u2014 data model changes")
    story.append(P("Migration numbers are shown as the next free positions (the repository is at 00080). Actual "
                   "numbers are assigned in order at implementation time and are never renumbered. Every change "
                   "below is additive: no destructive migration, no rewrite of existing rows, and RLS is tightened "
                   "rather than relaxed."))
    story.append(Spacer(1, 4 * mm))
    story.append(schema_table())
    story.append(Spacer(1, 5 * mm))
    story.append(callout(
        "Privacy rules that do not change",
        "No notification, push payload, audit row or report exported by this work will contain a concern, a "
        "session note, a chat body, a check-in answer or score, or a revealed identity. Aliases only. That rule "
        "already exists in the codebase and every item above is designed to satisfy it.", "danger"))
    story.append(PageBreak())

    # -- QA matrix
    story += section_head("12", "Acceptance matrix for your QA team")
    story.append(P("Use these as the re-test script. Each row states the outcome, not the implementation, so it "
                   "stays valid even if we change the approach during the build."))
    story.append(Spacer(1, 4 * mm))
    story.append(qa_table())
    story.append(PageBreak())

    # -- traceability
    story += section_head("13", "Traceability")
    story.append(P("Every bullet in your document maps to at least one item above. Nothing was dropped, and "
                   "nothing in your list was reclassified out of scope."))
    story.append(Spacer(1, 4 * mm))
    story.append(trace_table())
    story.append(Spacer(1, 6 * mm))
    story.append(callout(
        "One note on your screenshots",
        "The review document contained screenshots with a real student's name, student number, email, program "
        "and contact details, visible on the Emergency access page. We did not reproduce them here, and we "
        "recommend removing that document from shared drives once the review is closed. They also illustrate the "
        "design question behind 4.2: the revealed-identity panel is the only place in the product where a "
        "student's full record is shown, which is why evidence access there is restricted to the head and the "
        "uploading counselor only.", "warn"))
    story.append(Spacer(1, 8 * mm))
    story.append(Rule(thickness=0.8, color=INK))
    story.append(Spacer(1, 5 * mm))
    story.append(P("Prepared by Chekie Platform Engineering \u00b7 %s \u00b7 %s" % (C.DOC["ref"], C.DOC["date"]), "small"))

    doc.multiBuild(story)
    return OUT


if __name__ == "__main__":
    path = build()
    print("WROTE", path, os.path.getsize(path))
