# -*- coding: utf-8 -*-
"""Content model for the client-facing QA response PDF."""

DOC = {
    "org": "Chekie Guidance Platform",
    "title": "Client QA Response\n& Remediation Plan",
    "subtitle": "Technical response to the guidance-office QA review of the staff portal and student app",
    "ref": "CHK-QA-RSP-2026-12-01",
    "version": "1.0",
    "date": "1 December 2026",
    "for": "DOrSU Guidance Office — QA review panel",
    "by": "Chekie Platform Engineering",
    "branch": "main @ f9b1e40 (15 Nov 2026)",
    "classification": "Confidential — no student data contained in this document",
}

PRIORITY = {
    "P0": ("P0 · Blocking", "danger"),
    "P1": ("P1 · High", "warn"),
    "P2": ("P2 · Normal", "info"),
}

KIND = {
    "defect": "Defect",
    "enhancement": "Enhancement",
    "feature": "New feature",
    "decision": "Decision",
}

EXEC_INTRO = (
    "Thank you for the detailed review. We treated every bullet in your document as a work item, "
    "then checked each one against the current build rather than answering from memory. Every "
    "\u201cVerified\u201d statement below points at the code path or database object that produces the "
    "behaviour you saw, which is why some answers may read differently from the original ticket."
)

EXEC_FINDINGS = [
    ("Five of your reports are confirmed defects, not preferences.",
     "The split between appointments and follow-up sessions is a real counting bug (one query is "
     "scoped by tab, the other is not). Three notification behaviours are also broken: opening an "
     "item does not mark it read, the inbox strips the detail line so rows render as title-only, and "
     "click-through only lands on the record for some notification types. On top of that, the "
     "pre-session check-in message describes a state the student cannot see. All five are fixed "
     "first, in Release 1."),
    ("Most of the notification list is enhancement on plumbing that already exists.",
     "Sidebar badges, type icons, read state, dedupe keys, deep links and a reminder scheduler are "
     "already in the platform. We are extending them, not replacing them, which is why the estimate "
     "is weeks rather than months."),
    ("Fourteen answers must come from the Guidance Office, not from engineering.",
     "Alias rotation, student identity sharing, blocking a student, open chat with any counselor and push "
     "delivery each change a privacy or duty-of-care rule. Six of the items below cannot be built at all "
     "until those rules are set. We have written our recommendation for each one and listed them in "
     "Section 9; we will not implement a default silently."),
]

EXEC_STATS = [
    ("27", "work items tracked"),
    ("5", "confirmed defects (P0)"),
    ("14", "decisions for the office"),
    ("3", "delivery releases"),
]

WORKSTREAMS = [
    ("Notifications and activity badges", "9", "R1 \u2013 R2"),
    ("Calendar alerts and reminders", "2", "R1 \u2013 R2"),
    ("Appointments, follow-ups and booking", "3", "R1 \u2013 R2"),
    ("Emergency access, evidence and blocking", "4", "R1 \u2013 R3"),
    ("Chat channels and student referrals", "3", "R1 \u2013 R2"),
    ("Identity, student profile, transfer and push", "6", "R1 \u2013 R3"),
]

# ---------------------------------------------------------------- sections

SECTIONS = [
    {
        "num": "1",
        "title": "How to read this response",
        "intro": (
            "Each item follows the same structure so that your QA team can test the outcome and our "
            "team can be held to it."
        ),
        "blocks": [
            ("REPORTED", "What your document asked for, in your terms, unchanged."),
            ("VERIFIED IN THE CURRENT BUILD", "What the platform actually does today, with the file, "
             "migration or function that causes it. This is the part that prevents guessing: if we say "
             "\u201cthe link has no thread id\u201d, we can show you the line that writes it."),
            ("WHAT WE WILL BUILD", "The proposed change, including the rule we will enforce server-side "
             "so it cannot be bypassed from the client."),
            ("ACCEPTANCE CRITERIA", "The test your QA team can run to accept or reject the item."),
            ("DECISION", "Present only where a product or privacy rule must come from you. Until it is "
             "answered, the item stays out of the build."),
        ],
        "note": (
            "Estimates are engineering effort in developer-days for one senior developer, excluding "
            "review and QA. They are planning figures, not commitments, and they assume the decisions "
            "in Section 6 are answered before the release that needs them."
        ),
    },
    {
        "num": "2",
        "title": "Summary of the response",
        "intro": "One row per item. \u201cRelease\u201d is the earliest delivery window in which the item can ship.",
        "blocks": [],
        "table": "summary",
    },
    {
        "num": "3",
        "title": "Notifications and activity badges",
        "workstream": "WS1",
        "intro": (
            "The notification system is already event-driven: database triggers and the notify API create "
            "rows, Supabase Realtime pushes them into a single provider, and the sidebar reads a "
            "SECURITY INVOKER RPC. What is missing is the presentation layer you described, plus a "
            "structured payload so a detail line can be rendered without putting clinical text into a "
            "notification."
        ),
        "items": [
            {
                "id": "1.1",
                "title": "Activity badges on sidebar items",
                "kind": "enhancement",
                "priority": "P1",
                "release": "R1",
                "effort": "2\u20133d",
                "reported": "Add badges to sidebar items that receive new activity (chat, appointments, "
                            "referrals) for Guidance Head, Counselor and Faculty.",
                "verified": "Badges already exist. The sidebar reads counts from two sources: the "
                            "<font name='Mono'>sidebar_counts()</font> RPC (migration 00063) and, while that "
                            "loads, unread notifications grouped by link. The RPC already returns eight "
                            "counters, including <font name='Mono'>unassigned_requests</font> and "
                            "<font name='Mono'>informational_unread</font>, which are computed but never "
                            "displayed. The Session calendar item has no counter at all. For Faculty the nav "
                            "exposes only Chat and Announcements as activity surfaces \u2014 there is no Referrals "
                            "or Appointments page for that role \u2014 so their coverage today is those two.",
                "will": [
                    "Add <font name='Mono'>sessions_upcoming</font> (confirmed sessions in the next 7 days) to "
                    "<font name='Mono'>sidebar_counts()</font>, surface the two unused counters, and render a badge "
                    "on the Session calendar item.",
                    "Add an urgency variant: the badge turns red when it contains an escalated referral or an "
                    "unresolved emergency, instead of a single neutral pill.",
                    "Keep the existing realtime refresh (appointments, referrals and notification inserts already "
                    "trigger a debounced count refresh).",
                    "Faculty keeps its Chat and Announcements badges. If the office expects a referral-progress "
                    "badge for Faculty as well, that requires a faculty referrals page, which is a separate item "
                    "we have not assumed here.",
                ],
                "accept": [
                    "A counselor is assigned a referral; their Referrals badge increments within 2 seconds "
                    "without a page refresh.",
                    "The badge returns to zero only when the queue is actually empty, not when the page is opened.",
                    "A Faculty account sees badges on Chat and Announcements and never sees counselor queue counts.",
                    "With the network offline, badges hold their last value and recover on reconnect.",
                ],
            },
            {
                "id": "1.2",
                "title": "Detail line that states what actually happened",
                "kind": "defect",
                "priority": "P0",
                "release": "R1",
                "effort": "3\u20134d",
                "reported": "Add a short detail line under each title (alias and date/time) and state "
                            "specifically what happened, e.g. \u201cSession rescheduled: Nov 25, 2:00 AM to "
                            "Nov 26, 9:00 AM\u201d. Aliases only; no concern or chat content.",
                "verified": "This is why your inbox looks title-only. The notify API intentionally blanks the "
                            "body for appointment, referral and chat notifications and normalises the title, and "
                            "migration 00063 scrubbed the bodies that already existed. The intent was privacy "
                            "safety, but the result is a row with no context. The <font name='Mono'>notifications</font> "
                            "table already has an unused <font name='Mono'>payload</font> jsonb column (00020) plus "
                            "<font name='Mono'>tone</font>, <font name='Mono'>ref_type</font> and <font name='Mono'>ref_id</font> (00044, 00063).",
                "will": [
                    "Define a strict, non-clinical payload contract: <font name='Mono'>{alias, from, to, when, urgent}</font>. "
                    "No concern, note text, PSS-10 value or chat body is permitted in it.",
                    "Write the payload from the service layer and from the appointment triggers, then render the detail "
                    "line deterministically on the client: <b>Client-4875 \u00b7 25 Nov, 2:00 AM \u2192 26 Nov, 9:00 AM</b>.",
                    "Keep the server-side stripping rule for free-text bodies; the payload is structured data, not prose.",
                    "Backfill nothing: old rows keep a neutral \u201cNo details recorded\u201d line rather than invented text.",
                ],
                "accept": [
                    "Rescheduling a session produces one row that reads \u201cSession rescheduled\u201d with the alias and "
                    "both timestamps, on the same second for counselor and head.",
                    "Searching the notifications table for a concern keyword returns zero rows.",
                    "A missing or malformed payload renders a safe fallback and never throws.",
                ],
            },
            {
                "id": "1.3",
                "title": "Distinct icon and colour per type, escalated referrals in red",
                "kind": "enhancement",
                "priority": "P2",
                "release": "R1",
                "effort": "1d",
                "reported": "Add a distinct icon or colour for each notification type, with escalated "
                            "referrals in red.",
                "verified": "The row component already maps each type to an icon and a tone (Session, Referral, "
                            "News, Chat, Check-in, System). Escalation is not distinguishable because it lives as a "
                            "status on the referral row, not as a property of the notification that was created.",
                "will": [
                    "Promote escalation into the payload (<font name='Mono'>urgent: true</font>) at the point the referral "
                    "is escalated, and render a red icon with a left accent rule.",
                    "Add a legend on the Notifications page so staff can decode the colours once.",
                    "Verify contrast against WCAG AA on the cream background; colour is never the only signal "
                    "(icon and label change too).",
                ],
                "accept": [
                    "An escalated referral is visually distinct from a normal referral update at a glance and in "
                    "greyscale.",
                    "The legend matches the rendered icons exactly.",
                ],
            },
            {
                "id": "1.4",
                "title": "\u201cMark all as read\u201d in the dropdown header",
                "kind": "enhancement",
                "priority": "P1",
                "release": "R1",
                "effort": "0.5d",
                "reported": "Add \u201cMark all as read\u201d in the dropdown header.",
                "verified": "The action exists, but only on the Notifications page, and it is already scoped to "
                            "informational rows: the <font name='Mono'>mark_informational_read()</font> RPC refuses to "
                            "clear rows flagged <font name='Mono'>is_action_required</font>.",
                "will": [
                    "Add the action to the dropdown header and make it clear every unread notice, including booking "
                    "notices: those are informational, and the pending request itself stays on the Appointments board.",
                    "Label it \u201cMark all read\u201d and show the resulting count; the badge returns to zero while the "
                    "read rows stay listed (greyed, no dot), and the Appointments/Referrals badges keep their pending totals.",
                ],
                "accept": [
                    "With 7 informational and 2 booking notices unread, the action marks 9, the bell drops from 9 to 0, "
                    "the rows stay listed in read state without dots, and the 2 pending requests are still on the "
                    "Appointments board with the sidebar badge unchanged.",
                    "The action is idempotent and survives a refresh.",
                ],
            },
            {
                "id": "1.5",
                "title": "All / Unread tabs, with counts that are actually exact",
                "kind": "enhancement",
                "priority": "P2",
                "release": "R1",
                "effort": "2d",
                "reported": "Add All / Unread tabs.",
                "verified": "The page has a status filter menu (All, Unread, Read) rather than tabs, and every "
                            "number on it is derived from at most 50 loaded rows because the list query hard-caps "
                            "at 50 with no pagination. The bell has the same weakness at 200 unread rows. This is a "
                            "correctness issue behind a cosmetic request.",
                "will": [
                    "Add real tabs to the dropdown and the page, with counts from a head-count query rather than "
                    "the length of the loaded page.",
                    "Add cursor pagination (<font name='Mono'>created_at, id</font>) so \u201cView all\u201d can actually show all.",
                    "Replace the bell's 200-row cap with an exact count plus a 5-row preview.",
                ],
                "accept": [
                    "With 350 unread notifications, the badge reads 350, not 200, and the Unread tab shows a "
                    "paged list with a matching total.",
                    "Switching tabs does not refetch the whole board or jump the scroll position.",
                ],
            },
            {
                "id": "1.6",
                "title": "Group repeated notifications",
                "kind": "enhancement",
                "priority": "P2",
                "release": "R2",
                "effort": "2d",
                "reported": "Group repeated notifications, e.g. \u201cReferral update (5)\u201d.",
                "verified": "Exact duplicates are already prevented by a unique <font name='Mono'>(profile_id, dedupe_key)</font> "
                            "index. Five \u201cReferral update\u201d rows therefore represent five genuinely different events, "
                            "so grouping must happen at display level and must stay expandable \u2014 collapsing them "
                            "without a way back would hide work.",
                "will": [
                    "Collapse consecutive items of the same type and reference within a configurable window into "
                    "\u201cReferral update (5)\u201d, expanding in place to the five individual rows.",
                    "Never merge action-required items, and never merge across different references.",
                    "Keep newest-first ordering and preserve deep links per child.",
                ],
                "accept": [
                    "Five updates on one referral collapse to one row showing (5); expanding shows all five, each "
                    "opening the correct record.",
                    "Updates on two different referrals do not merge.",
                ],
                "decision": "D13 \u2014 grouping window (we propose 24 hours).",
            },
            {
                "id": "1.7",
                "title": "Remove the unread dot when an item is opened",
                "kind": "defect",
                "priority": "P0",
                "release": "R1",
                "effort": "1d",
                "reported": "Remove the unread dot once a notification is opened.",
                "verified": "Confirmed defect. Clicking an item in the bell dropdown navigates but never writes read "
                            "state, and on the Notifications page the row itself is not clickable \u2014 only a separate "
                            "\u201cOpen\u201d link is, and that does not mark read either. The realtime provider only reacts "
                            "to an UPDATE event, so a second tab stays stale until the database row changes.",
                "will": [
                    "Make the whole row a single action: mark read (optimistic, with rollback) and navigate.",
                    "Expose the read state through the existing UPDATE subscription so other tabs and the sidebar "
                    "clear within one realtime tick.",
                    "Add a keyboard-accessible equivalent (Enter on a focused row) and announce the state change to "
                    "screen readers.",
                ],
                "accept": [
                    "Opening an item from the dropdown clears the dot in the bell, the row highlight, and the "
                    "sidebar badge, synchronously, within 2 seconds in a second tab.",
                    "If the write fails, the item returns to unread and a short error is shown.",
                ],
            },
            {
                "id": "1.8",
                "title": "Soft notification sound with a mute toggle",
                "kind": "enhancement",
                "priority": "P2",
                "release": "R2",
                "effort": "2d",
                "reported": "Add a soft notification sound for important items only, with a mute/unmute toggle.",
                "verified": "There is no audio code in either app today, so there is no existing preference to "
                            "extend. Browsers block audio until the user has interacted with the page, so a sound "
                            "toggle must also prime the audio context or the first alert will be silent.",
                "will": [
                    "Two short WebAudio tones: one for important items (escalated referral, emergency, session "
                    "starting now), one for routine ones; nothing for chat while the user is already on Chat.",
                    "A single mute toggle in the bell header, persisted per user so it follows them across devices.",
                    "Prime the audio context on the first click or keypress; if it is still locked, fall back to the "
                    "existing toast and tab-title flash rather than failing silently.",
                ],
                "accept": [
                    "With sound on, an escalated referral plays once, not once per listener or per tab.",
                    "Muting suppresses all sounds immediately and survives a reload and a re-login.",
                    "No sound ever contains or is triggered by clinical content.",
                ],
                "decision": "D10 \u2014 default state (we propose on) and whether sound plays when the tab is hidden.",
            },
            {
                "id": "1.9",
                "title": "Click-through to the exact record",
                "kind": "defect",
                "priority": "P0",
                "release": "R1",
                "effort": "2\u20133d",
                "reported": "Clicking a notification opens that specific referral, session or conversation, and "
                            "marks it read at the same time.",
                "verified": "Partly built, partly broken. The appointments, referrals and announcements boards "
                            "already highlight a row from a <font name='Mono'>#focus-&lt;id&gt;</font> hash, and those "
                            "notifications already write that link. But the chat trigger writes a bare "
                            "<font name='Mono'>/chat</font> with no thread id, security notifications write a bare "
                            "<font name='Mono'>/security</font>, the Session calendar has no focus parameter at all, "
                            "and on the notifications page the row is not a link \u2014 only a separate \u201cOpen\u201d control "
                            "is, which does not mark the item read.",
                "will": [
                    "Link every notification to the exact record: <font name='Mono'>/chat?thread=</font>, "
                    "<font name='Mono'>/security?event=</font>, <font name='Mono'>/sessions?appointment=</font>, keeping the "
                    "existing <font name='Mono'>#focus-</font> pattern for lists.",
                    "Make the whole inbox row the click target, and mark the notification read in the same action "
                    "(optimistic, with rollback).",
                    "On arrival, scroll to the record and apply a 3-second highlight; if the record has been deleted, "
                    "show a neutral \u201cThis item is no longer available\u201d instead of a broken anchor.",
                ],
                "accept": [
                    "From each notification type (session, referral, chat, feedback, emergency, announcement), one "
                    "click lands on the exact record with it highlighted.",
                    "The notification is read on arrival, and a deleted record produces the fallback message.",
                ],
            },
        ],
    },
    {
        "num": "4",
        "title": "Calendar notifications and reminders",
        "workstream": "WS2",
        "intro": (
            "A reminder scheduler already runs in the database every minute. The gaps are the second reminder "
            "window, the copy, and the deep link into the calendar."
        ),
        "items": [
            {
                "id": "2.1",
                "title": "Notify on new, changed and cancelled schedules",
                "kind": "enhancement",
                "priority": "P1",
                "release": "R1",
                "effort": "2d",
                "reported": "Notify when a new schedule is added to the calendar, and when a schedule is changed "
                            "or cancelled. Clicking it opens the Session calendar on that schedule. Add a badge "
                            "to the calendar item for new or upcoming schedules.",
                "verified": "The appointment triggers already notify the assigned counselor and the heads on insert "
                            "and on status or time changes, with per-status dedupe keys. Two things are wrong: the "
                            "link points at the Appointments list rather than the calendar, and there is no "
                            "\u201cadded to your calendar\u201d framing \u2014 the same event arrives as \u201cNew session request\u201d "
                            "for the queue and as nothing at all for the calendar.",
                "will": [
                    "Write calendar-scoped notifications with <font name='Mono'>/sessions?appointment=&lt;id&gt;</font> and copy "
                    "that names the change: scheduled, rescheduled (with the from \u2192 to detail), cancelled.",
                    "Cover all three creation paths \u2014 student booking, head assignment, referral confirmation \u2014 because "
                    "all of them insert into the same table and therefore the same trigger.",
                    "Add the Session calendar badge from item 1.1, counting confirmed sessions in the next 7 days.",
                ],
                "accept": [
                    "A student booking, a head assignment and a referral confirmation each produce exactly one "
                    "calendar notification per relevant staff member after a retry.",
                    "Reschedule copy shows both timestamps; cancellation copy states who cancelled (staff or student) "
                    "without exposing the student's reason.",
                ],
            },
            {
                "id": "2.2",
                "title": "Reminders at one day and thirty minutes",
                "kind": "enhancement",
                "priority": "P2",
                "release": "R2",
                "effort": "1\u20132d",
                "reported": "Send a reminder when a schedule is about to start (1 day before and 30 minutes "
                            "before, or any timing you think is best).",
                "verified": "A <font name='Mono'>pg_cron</font> job named <font name='Mono'>session-reminders</font> (migration 00065) "
                            "already inserts one reminder 9\u201311 minutes before a confirmed session, for the student and "
                            "the counselor, with an idempotent dedupe key. There is no day-ahead reminder.",
                "will": [
                    "Add T\u221224h and T\u221230min windows to the same job, keeping the per-window dedupe key so a retry "
                    "cannot double-send.",
                    "Skip the day-ahead reminder when the session was booked inside 24 hours, and skip both when the "
                    "session is cancelled between scheduling and the window.",
                    "Make the windows a small configurable list rather than three copy-pasted blocks, so the office "
                    "can tune them without a code change.",
                ],
                "accept": [
                    "A session created 3 days out produces exactly two reminders; cancel it before the window and "
                    "neither fires.",
                    "Restarting the cron job mid-window does not duplicate a reminder.",
                ],
                "decision": "D11 \u2014 keep the existing 10-minute reminder or replace it with 30 minutes.",
            },
        ],
    },
    {
        "num": "5",
        "title": "Appointments, follow-ups and booking integrity",
        "workstream": "WS3",
        "intro": (
            "This section contains the one item that most affects daily trust in the system: the numbers on the "
            "Appointments page disagree with the rows in the table. It is a single scoping bug, and we have "
            "named the exact query."
        ),
        "items": [
            {
                "id": "3.1",
                "title": "Appointments and follow-up sessions must be counted separately",
                "kind": "defect",
                "priority": "P0",
                "release": "R1",
                "effort": "1\u20132d",
                "reported": "The \u201cActive\u201d count shows 4 but the table shows 3 rows because the fourth is a "
                            "follow-up session listed under its own tab. Separate the counts everywhere: cards, "
                            "status tabs, \u201cof N total\u201d, \u201c~N sessions\u201d. Numbers must always match the visible rows.",
                "verified": "Confirmed root cause, and it is exactly as you described. In the appointments board hook, "
                            "the per-tab split is computed for the tab labels only: the <font name='Mono'>kindCounts</font> map "
                            "is filtered by <font name='Mono'>is_follow_up</font>. The summary statistics "
                            "(<font name='Mono'>total, pending, assigned, confirmed, completed, unassigned</font>) are built from a separate "
                            "query that never filters <font name='Mono'>is_follow_up</font>. The header card and the footer read those "
                            "unfiltered numbers, while the table applies the tab filter \u2014 so the card counts one tab "
                            "and the table shows another. It reappears with different numbers on the head view, which "
                            "is why it looked intermittent.",
                "will": [
                    "Scope every count query by the selected top-level tab, so cards, status tabs, \u201cof N total\u201d, "
                    "\u201c~N sessions\u201d and pagination all derive from one filter set.",
                    "Return the page and the total from the same query shape, so a count and its rows cannot drift "
                    "again.",
                    "Add a consistency test to the QA matrix: for every tab and status, card value equals row count "
                    "equals footer total.",
                ],
                "accept": [
                    "Given 7 appointments and 1 follow-up: the Appointments tab shows Active 3 with 3 rows, \u201cof 7 "
                    "total\u201d and \u201c~7 sessions\u201d; the Follow-up tab shows Active 1 with 1 row, \u201cof 1 total\u201d.",
                    "Status tab counts sum to the tab total; switching tabs never leaves a stale card value.",
                    "The same numbers hold for the head view with no counselor filter, and with \u201cAll counselors\u201d "
                    "applied.",
                ],
            },
            {
                "id": "3.2",
                "title": "One active booking per student",
                "kind": "enhancement",
                "priority": "P1",
                "release": "R1",
                "effort": "2d",
                "reported": "If the student already has an active booking, disable or hide \u201cBook session\u201d and show "
                            "\u201cYou already have an active session. Please complete or cancel it before booking "
                            "another.\u201d",
                "verified": "No such rule exists today. Booking validates a fresh check-in (30-day window), a future "
                            "slot and idempotency, and the database only guards one active window per counselor "
                            "(migration 00067). Nothing prevents a student from holding several pending bookings, "
                            "and the mobile home and Book screens do not check before rendering the call to action.",
                "will": [
                    "Enforce the rule in the database, not just the UI: a partial unique index on the student for "
                    "active statuses, so a double tap or two devices cannot create a second booking.",
                    "Return a typed error (<font name='Mono'>ACTIVE_BOOKING_EXISTS</font>) to the app and map it to the exact "
                    "message you supplied, with a link to the existing booking.",
                    "Hide or disable the call to action on Home and Book with the same message, and re-enable "
                    "immediately when the booking is cancelled, rejected, completed or marked no-show.",
                ],
                "accept": [
                    "Booking twice in quick succession, or from two devices, produces exactly one appointment.",
                    "Cancelling frees the student to book again in the same minute.",
                    "A staff-created walk-in or referral-minted appointment is not blocked by the rule.",
                ],
                "decision": "D1 \u2014 what counts as \u201cactive\u201d (we propose pending, assigned and confirmed, excluding staff-created walk-ins).",
            },
            {
                "id": "3.3",
                "title": "Always-visible reminder of what needs doing",
                "kind": "enhancement",
                "priority": "P2",
                "release": "R2",
                "effort": "2\u20133d",
                "reported": "The counselor and guidance head should see what they need to act on: pending session "
                            "reminders, outcomes still needed, and so on.",
                "verified": "That information exists but only inside the row of the appointments table (\u201cNeeds "
                            "outcome\u201d, \u201cIt's past the session time\u201d, reschedule) and in sidebar counts. On the dashboard "
                            "there is no consolidated action list, so an item can sit unaddressed unless someone "
                            "opens the table.",
                "will": [
                    "Add a compact \u201cNeeds your action\u201d strip at the top of the dashboard and the appointments page: "
                    "outcomes due, sessions starting within 30 minutes, escalated referrals, unreviewed emergency "
                    "access.",
                    "Source it from the same RPC as the sidebar counters so the two can never disagree, and let the "
                    "user collapse it without hiding the underlying counts.",
                    "Each entry links to the exact record and disappears when the item is resolved, not when the page "
                    "is refreshed.",
                ],
                "accept": [
                    "Complete a session without an outcome; the strip shows one item for that counselor only, and it "
                    "clears within 2 seconds of the outcome being saved.",
                    "The strip never shows another counselor's workload to a counselor.",
                ],
            },
        ],
    },
    {
        "num": "6",
        "title": "Emergency access",
        "workstream": "WS4",
        "intro": (
            "Emergency access is the most sensitive flow in the product and the one where we will move most "
            "conservatively. Today a break-glass log creates a generic system notification to heads with no "
            "severity, no persistence and no evidence attachment; identity reveal is already time-limited to 30 "
            "minutes and audited."
        ),
        "items": [
            {
                "id": "4.1",
                "title": "Red alert and urgent sound when an emergency is reported",
                "kind": "enhancement",
                "priority": "P1",
                "release": "R1",
                "effort": "3\u20134d",
                "reported": "Red indicator on Emergency access and on the profile avatar; a red notification; a "
                            "more noticeable sound that still obeys the mute toggle; click opens the specific "
                            "report; the indicator persists until the emergency is opened or resolved, not until "
                            "refresh.",
                "verified": "Break-glass logging notifies heads as a plain <font name='Mono'>system</font> item with the link "
                            "<font name='Mono'>/security</font> and no dedupe key, so there is no red treatment, no sound, and "
                            "no per-event target. The security page also clears its section badge on view, which "
                            "means the indicator disappears by visiting the page rather than by resolving the report "
                            "\u2014 the opposite of what you asked for.",
                "will": [
                    "Add an <font name='Mono'>emergency</font> notification type with <font name='Mono'>is_action_required</font> and "
                    "<font name='Mono'>resolved_at</font>, linked to the specific log id, so it can be opened and cleared "
                    "individually.",
                    "Drive a pulsing red dot on the Emergency access item and on the profile avatar from an exact "
                    "\u201cunresolved emergencies\u201d count, so it survives reload, navigation and a new login.",
                    "Remove the security section from the auto-clear behaviour and clear the dot only on review or "
                    "resolution.",
                    "Use a distinct double-tone for emergencies, subject to the same mute preference, and add a "
                    "visible textual alert for users with sound off.",
                ],
                "accept": [
                    "A counselor logs emergency access; every head sees the avatar dot, the sidebar dot and the "
                    "notification within 2 seconds without a refresh.",
                    "Visiting or reloading Security does not clear the dot; marking the event reviewed does, in every "
                    "session.",
                    "The notification contains the alias and time only \u2014 never the concern, the justification or the "
                    "revealed identity.",
                ],
            },
            {
                "id": "4.2",
                "title": "Screenshot evidence attached to a break-glass request",
                "kind": "feature",
                "priority": "P1",
                "release": "R2",
                "effort": "4\u20135d",
                "reported": "When a counselor opens emergency access, allow one or more screenshots or images as "
                            "proof, shown in the access event for the head, restricted to JPG/PNG with a size limit.",
                "verified": "No evidence support exists: <font name='Mono'>break_glass_logs</font> has no attachment column and "
                            "there is no storage bucket or upload route for it. The platform already has a proven "
                            "pattern for private, role-checked files (session-note attachments), which we will reuse "
                            "rather than invent a second one.",
                "will": [
                    "Private bucket <font name='Mono'>break-glass-evidence</font> and an append-only table recording log id, "
                    "uploader, storage path, MIME type, size and SHA-256.",
                    "Server-side upload route that re-checks role and caseload before writing, accepts JPG/PNG only, "
                    "caps at 3 files of 5 MB, verifies the file signature rather than trusting the extension, and "
                    "strips EXIF metadata (including GPS) on re-encode.",
                    "Read access through short-lived signed URLs, issued only to the head or the uploading counselor, "
                    "with each view written to the audit trail.",
                ],
                "accept": [
                    "Uploading a .txt renamed to .png is rejected; a 6 MB image is rejected with a clear message.",
                    "The head sees \u201cEvidence (2)\u201d on the access event and can open both files; a different counselor "
                    "receives 403.",
                    "No student, faculty or admin account can read the bucket directly.",
                ],
                "decision": "D3 \u2014 whether evidence is optional or required before head review, and the retention period.",
            },
            {
                "id": "4.3",
                "title": "Evidence is audited and cannot be deleted or replaced",
                "kind": "feature",
                "priority": "P1",
                "release": "R2",
                "effort": "1\u20132d",
                "reported": "Record the attachment in the audit trail and do not allow it to be deleted or replaced "
                            "after submission.",
                "verified": "The existing break-glass log is already append-only from the client's perspective (there "
                            "is no update or delete policy for staff; review is written server-side). The same "
                            "pattern applies to evidence, with the addition of view auditing.",
                "will": [
                    "No update or delete policy on the evidence table or bucket for any staff role, including head.",
                    "Audit rows for <font name='Mono'>break_glass.evidence_added</font> (hash and size only) and "
                    "<font name='Mono'>break_glass.evidence_viewed</font> (actor, log id, timestamp).",
                    "Admin export shows the evidence manifest with hashes so integrity can be checked independently.",
                ],
                "accept": [
                    "A second upload cannot overwrite the first; the UI offers no delete action and the API refuses "
                    "one.",
                    "The audit trail shows who added and who viewed the evidence, and neither entry contains the "
                    "image or its content.",
                ],
            },
            {
                "id": "4.4",
                "title": "Request to block or revoke a student, with proof",
                "kind": "decision",
                "priority": "P1",
                "release": "R3",
                "effort": "5\u20137d",
                "reported": "The counselor can ask the head to block the student, and can attach proof to that "
                            "request.",
                "verified": "There is no concept of a blocked student anywhere in the schema. The only related "
                            "control is caseload eligibility: a counselor may only open a break-glass record for a "
                            "student on their own caseload. The mobile <font name='Mono'>blocked.tsx</font> screen is "
                            "unrelated \u2014 it is a redirect for staff who sign in to the student app.",
                "will": [
                    "Build a request-and-approve flow mirroring break-glass: counselor files a request with a reason "
                    "and optional evidence, head approves or rejects, both decisions audited.",
                    "Only after your decision on effects: whether a block stops new bookings, stops chat, stops "
                    "emergency reveal, or all three \u2014 and whether the student is told.",
                    "Nothing is built until D4 is answered, because a block can remove a student's only route to "
                    "help.",
                ],
                "accept": [
                    "A request appears in the head's security queue with its evidence, and cannot be approved by the "
                    "requesting counselor.",
                    "Every approval, rejection and expiry is auditable and reversible by the head.",
                ],
                "decision": "D4 \u2014 scope and visibility of a block (see Section 7).",
            },
        ],
    },
    {
        "num": "7",
        "title": "Chat and referrals",
        "workstream": "WS5",
        "intro": (
            "Both requests here change who may talk to whom. The current code enforces a booking gate in the "
            "counselor list but not inside the thread function, so any change must move the rule server-side."
        ),
        "items": [
            {
                "id": "5.1",
                "title": "Student can chat any counselor without booking first",
                "kind": "decision",
                "priority": "P1",
                "release": "R2",
                "effort": "3\u20134d",
                "reported": "In the mobile app, students should be able to chat all counselors without booking first.",
                "verified": "The counselor picker is built from confirmed or completed appointments only, so a student "
                            "with no session sees no one to message. The thread-opening and message-sending functions "
                            "do not enforce that gate when called directly, which means the rule today lives in the "
                            "UI rather than in the data layer \u2014 something we would fix regardless of your decision.",
                "will": [
                    "Move the eligibility rule into the service and enforce it on thread creation and on every send, "
                    "so the UI cannot be bypassed.",
                    "For a directory-wide rule: allow a new conversation with any active counselor, with rate "
                    "limiting per thread, a clear \u201cfirst reply within one working day\u201d expectation, and an "
                    "auto-route to the guidance head when the counselor is on leave.",
                    "Our recommendation: unanswered first messages enter a shared intake queue that the head "
                    "triages, so no student message sits unseen in an inactive counselor's inbox.",
                ],
                "accept": [
                    "A student with no prior session can start a conversation with an available counselor.",
                    "Calling the service directly with an ineligible counselor id is rejected server-side.",
                    "Sending more than the configured rate returns a friendly limit message, not an error page.",
                ],
                "decision": "D5 \u2014 direct-to-counselor chat or head-triaged intake (see Section 8).",
            },
            {
                "id": "5.2",
                "title": "Guidance head can also receive student chats",
                "kind": "decision",
                "priority": "P1",
                "release": "R2",
                "effort": "2\u20133d",
                "reported": "The guidance head can also cater to student chats, so the student can chat the guidance "
                            "office too.",
                "verified": "Today the head's web chat handles staff direct messages only, and the mobile counselor "
                            "picker explicitly filters guidance heads out. Student\u2013counselor threads are private to "
                            "their participants; the head cannot list or open them.",
                "will": [
                    "Add the head (and a shared \u201cGuidance Office\u201d inbox) as a selectable target on mobile, with "
                    "the same server-side eligibility rule as 5.1.",
                    "Keep thread privacy intact: the head answers threads addressed to them, and oversight of another "
                    "counselor's thread only through an audited action, not silent reading.",
                    "Reuse the existing realtime unread plumbing so the head's badge and the student's badge stay in "
                    "step.",
                ],
                "accept": [
                    "A student can open a thread with the Guidance Office and receives a reply from the head.",
                    "The head cannot open a counselor's student thread without an audited oversight action.",
                ],
                "decision": "D6 \u2014 silent oversight versus audited oversight (we propose audited only).",
            },
            {
                "id": "5.3",
                "title": "Notify the student when a faculty member refers them",
                "kind": "enhancement",
                "priority": "P1",
                "release": "R1",
                "effort": "1d",
                "reported": "If the faculty refer a student, the student's mobile app should notify them so they know.",
                "verified": "Referral creation notifies the referring faculty and the heads only; no notification row is "
                            "created for the student. The mobile inbox is type-agnostic and will render any row "
                            "addressed to the student, so only the generator is missing. This is a genuine gap, not a "
                            "display problem.",
                "will": [
                    "Insert a student notification on referral creation and on each status change that matters "
                    "(session scheduled, resolved), with a link that opens the student's sessions screen.",
                    "Wording approved by the office, with no referral reason, no referrer name and no clinical "
                    "detail \u2014 for example \u201cA staff member referred you to the Guidance Office. Open the app to see "
                    "your schedule.\u201d",
                    "Respect the student's notification preferences once item 6.6 ships.",
                ],
                "accept": [
                    "Creating a referral produces exactly one student notification, visible in the mobile inbox and "
                    "badge within 2 seconds.",
                    "The payload contains no concern text and no referrer identity.",
                ],
                "decision": "D7 \u2014 whether the referrer may ever be identified to the student (we propose no).",
            },
        ],
    },
    {
        "num": "8",
        "title": "Identity, student profile, clinical flow and mobile delivery",
        "workstream": "WS6",
        "intro": (
            "The remaining items touch the anonymity model, the data we require from students, and how the app "
            "reaches them when it is closed. Two of these (alias rotation and the student reveal toggle) change "
            "the privacy promise, so they are specified but held for your approval."
        ),
        "items": [
            {
                "id": "6.1",
                "title": "Alias changes after an identity reveal",
                "kind": "decision",
                "priority": "P1",
                "release": "R3",
                "effort": "3\u20134d",
                "reported": "If the head or counselor reveals the student's information, the alias should change so "
                            "the staff member cannot remember the student by alias.",
                "verified": "Each student has one permanent alias generated at sign-up, stored as a unique value on "
                            "the student record. Revealing identity returns the real record and writes an audit row, "
                            "but never changes the alias, so the same alias can be matched to the same person later. "
                            "Your observation is correct.",
                "will": [
                    "Rotate the alias at the moment of reveal and store the history (student, previous alias, new "
                    "alias, reason, linked audit row) so records remain reconcilable by ID \u2014 never by name.",
                    "Because aliases are rendered from the current record and every relationship is keyed by UUID, "
                    "old threads, notifications and appointments display the new alias automatically without a "
                    "backfill.",
                    "Show the student a one-time notice in the app that their alias changed, with the new alias, so "
                    "they are not confused.",
                ],
                "accept": [
                    "After a reveal, every screen shows the new alias, the old alias appears nowhere in the UI, and "
                    "the audit trail links both aliases to the same student id.",
                    "Aliases remain unique across the student population.",
                    "A subsequent reveal rotates again and cannot be reverted by staff.",
                ],
                "decision": "D8 \u2014 rotate only after emergency reveal, or after any reveal (including a student sharing their name).",
            },
            {
                "id": "6.2",
                "title": "Student-controlled identity reveal",
                "kind": "decision",
                "priority": "P1",
                "release": "R3",
                "effort": "4\u20135d",
                "reported": "The student can reveal their information from the mobile app (chat or booking) using a "
                            "toggle; otherwise the counselor only sees the alias.",
                "verified": "No such control exists. The only privacy switch on the student profile is \u201cShare photo "
                            "with my counselor\u201d, off by default and scoped to staff who already have a session, "
                            "referral or chat with that student. Identity is already a display layer over a "
                            "UUID-keyed record, so the change is a permission plus a UI, not a data migration.",
                "will": [
                    "A sharing preference with a scope (all staff, or a specific counselor or conversation), "
                    "revocable at any time, defaulting to anonymous.",
                    "When shared, staff screens show the real name with a marker \u201cStudent shared identity \u00b7 1 Dec\u201d, so "
                    "it is never ambiguous whether anonymity was lifted.",
                    "Every grant and revoke writes an audit row, and revoking restores the alias immediately.",
                ],
                "accept": [
                    "A student shares their identity for one conversation; that counselor sees the name, every other "
                    "counselor still sees the alias.",
                    "Revoking restores the alias on the next load in every staff session.",
                ],
                "decision": "D9 \u2014 default state, scope, and whether sharing also grants the profile photo.",
            },
            {
                "id": "6.3",
                "title": "Require birthday, gender and contact number",
                "kind": "enhancement",
                "priority": "P2",
                "release": "R1",
                "effort": "2\u20133d",
                "reported": "In the mobile app, birthday, gender, age and contact number should be required.",
                "verified": "Registration requires full name, university email, student number, program and year "
                            "level. Gender and birthdate exist but are optional and only validated when filled; age "
                            "is computed at read time and never stored; contact number is displayed but not required.",
                "will": [
                    "Require gender, birthdate and a valid PH mobile number at registration and in profile completion. "
                    "Age stays derived, never stored, so it cannot go stale.",
                    "Add a non-blocking prompt for existing students with missing fields, and make the fields "
                    "blocking at their next booking so no new data is created without them.",
                    "Report the remaining gaps to the office (via a head-only count in Reports) rather than editing "
                    "student records on their behalf.",
                ],
                "accept": [
                    "A new registration cannot complete without the three fields.",
                    "An existing student with a missing field sees a prompt, can still browse, and cannot book until "
                    "it is filled.",
                    "The stored age is absent; the displayed age equals birthdate-derived age on the booking date.",
                ],
            },
            {
                "id": "6.4",
                "title": "\u201cPre-session check-in missing\u201d after the student already checked in",
                "kind": "defect",
                "priority": "P0",
                "release": "R1",
                "effort": "2\u20133d",
                "reported": "What does \u201cpre-session missing\u201d mean? I already completed the assessment before booking.",
                "verified": "This is a rule-versus-message problem, and your reading of it is right. A check-in completed "
                            "before booking is stored as a booking-mode assessment with no appointment attached. "
                            "\u201cPre-session\u201d means an assessment linked to that specific appointment and submitted "
                            "within 7 days before its start. So a valid check-in that predates the booking never "
                            "satisfies the gate, and the counselor sees a waiver dialog instead of the student's "
                            "answers.",
                "will": [
                    "On booking, automatically attach the student's most recent check-in if it is within the validity "
                    "window, so the common case needs no waiver.",
                    "When the session is more than 7 days away, show \u201cNot yet due\u201d and prompt the student 7 days "
                    "before, rather than implying something is missing.",
                    "Rewrite the dialog to name what was found and why it does not qualify (for example \u201cCheck-in "
                    "from 1 Dec is 9 days before this session\u201d), with a one-click \u201cUse this check-in\u201d where eligible.",
                    "Keep the waiver path and its audit entry for walk-ins and paper forms.",
                ],
                "accept": [
                    "Student checks in, then books within 7 days: the counselor sees the check-in on file and no "
                    "waiver is requested.",
                    "Student books 10 days ahead: the gate reads \u201cNot yet due\u201d, and a reminder is sent 7 days before.",
                    "A waiver still records its reason and audit row, and the reason is never shown to the student.",
                ],
                "decision": "D2 \u2014 validity window: reuse a check-in taken before booking, or require a fresh one within 7 days of the session.",
            },
            {
                "id": "6.5",
                "title": "Counselor-to-counselor transfer",
                "kind": "decision",
                "priority": "P2",
                "release": "R3",
                "effort": "3\u20134d",
                "reported": "Can we add a transfer counselor option so a counselor can transfer a session when there "
                            "is an urgent meeting?",
                "verified": "Only the head can assign or reassign today. A counselor cannot hand a confirmed session "
                            "to a colleague; reassignment updates the counselor and notifies both sides, but there is "
                            "no request, no availability re-check and no audit entry describing why.",
                "will": [
                    "Option A (recommended): the counselor files a transfer request with a reason; the head approves or "
                    "picks an alternative; availability is re-validated before the swap; both counselors and the "
                    "student are notified; the appointment keeps its id, notes and follow-up links.",
                    "Option B: direct transfer with an audit row and a head notification, faster but with no "
                    "oversight.",
                    "In both cases, block transfer of a session that already has a signed note, and move the chat "
                    "thread with the appointment.",
                ],
                "accept": [
                    "A transfer does not create a duplicate appointment and preserves history and notes.",
                    "The receiving counselor's availability is respected, and the student is notified once.",
                ],
                "decision": "D12 \u2014 request/approve (A) or direct transfer (B).",
            },
            {
                "id": "6.6",
                "title": "Push notifications on the student app",
                "kind": "feature",
                "priority": "P1",
                "release": "R3",
                "effort": "4\u20136d",
                "reported": "Push notifications for students: appointments, chats, bookings and related events.",
                "verified": "The pieces are declared but not connected. The push library is installed and configured, "
                            "and the database already has device tokens and a delivery ledger with a documented "
                            "send-once contract, but no code registers a device token and no sender exists. Students "
                            "therefore only see in-app badges while the app is open.",
                "will": [
                    "Register the device token on login, store it against the user, prune it on logout and revoke it "
                    "when the provider reports it as invalid.",
                    "Add a protected delivery worker that drains pending notifications into the existing ledger, so "
                    "the same notification cannot be sent twice.",
                    "Push copy carries alias and event only \u2014 never concern, chat body, note text or check-in scores \u2014 and "
                    "opens the exact screen on tap.",
                    "Per-type opt-out in the student profile, honouring quiet hours.",
                ],
                "accept": [
                    "A student receives a push for a new booking confirmation and a new chat message with the app "
                    "closed, and tapping it opens the right screen.",
                    "A device that unregisters stops receiving pushes within one delivery cycle.",
                    "No push payload contains clinical content, and the ledger shows one row per device per "
                    "notification.",
                ],
                "decision": "D14 \u2014 push credentials and provider (Expo push service) plus quiet hours policy.",
            },
        ],
    },
]

SUMMARY_ROWS = [
    ("1.1", "Sidebar activity badges", "Enhancement", "P1", "R1"),
    ("1.2", "Detail line that states what happened", "Defect", "P0", "R1"),
    ("1.3", "Icon and colour per type, escalated in red", "Enhancement", "P2", "R1"),
    ("1.4", "Mark all as read in the dropdown", "Enhancement", "P1", "R1"),
    ("1.5", "All / Unread tabs with exact counts", "Enhancement", "P2", "R1"),
    ("1.6", "Group repeated notifications", "Enhancement", "P2", "R2"),
    ("1.7", "Clear the unread dot when opened", "Defect", "P0", "R1"),
    ("1.8", "Notification sound with mute toggle", "Enhancement", "P2", "R2"),
    ("1.9", "Click through to the exact record", "Defect", "P0", "R1"),
    ("2.1", "New, changed and cancelled schedule alerts", "Enhancement", "P1", "R1"),
    ("2.2", "Reminders at 1 day and 30 minutes", "Enhancement", "P2", "R2"),
    ("3.1", "Separate appointment and follow-up counts", "Defect", "P0", "R1"),
    ("3.2", "One active booking per student", "Enhancement", "P1", "R1"),
    ("3.3", "Always-visible action reminders", "Enhancement", "P2", "R2"),
    ("4.1", "Emergency red alert and urgent sound", "Enhancement", "P1", "R1"),
    ("4.2", "Screenshot evidence on emergency access", "New feature", "P1", "R2"),
    ("4.3", "Evidence is audited and immutable", "New feature", "P1", "R2"),
    ("4.4", "Request to block or revoke a student", "Decision", "P1", "R3"),
    ("5.1", "Student chats any counselor without booking", "Decision", "P1", "R2"),
    ("5.2", "Guidance head receives student chats", "Decision", "P1", "R2"),
    ("5.3", "Student is notified of a referral", "Enhancement", "P1", "R1"),
    ("6.1", "Alias rotates after identity reveal", "Decision", "P1", "R3"),
    ("6.2", "Student-controlled identity reveal", "Decision", "P1", "R3"),
    ("6.3", "Require birthday, gender, contact number", "Enhancement", "P2", "R1"),
    ("6.4", "Pre-session check-in confusion", "Defect", "P0", "R1"),
    ("6.5", "Counselor-to-counselor transfer", "Decision", "P2", "R3"),
    ("6.6", "Push notifications for students", "New feature", "P1", "R3"),
]

DECISIONS = [
    ("D1", "What is an \u201cactive\u201d booking?",
     "Does it include a pending request awaiting triage, and are staff-created walk-ins exempt?",
     "Pending + assigned + confirmed; walk-ins exempt."),
    ("D2", "Check-in validity",
     "May a check-in taken before booking satisfy the pre-session gate, and for how long?",
     "Reuse within 7 days of the session; otherwise prompt."),
    ("D3", "Emergency evidence",
     "Is a screenshot optional or required before head review, and how long is it kept?",
     "Optional, strongly encouraged; retain with the case record."),
    ("D4", "Blocking a student",
     "Does a block stop bookings, chat, emergency reveal, or all three? Is the student told?",
     "Not built until answered \u2014 it can remove a student's route to help."),
    ("D5", "Open chat model",
     "Any counselor directly, or a shared intake queue the head triages?",
     "Intake queue, with direct threads after first contact."),
    ("D6", "Head oversight of threads",
     "May the head read a counselor's student thread silently?",
     "No \u2014 audited oversight action only."),
    ("D7", "Referrer identity",
     "May the student learn which faculty member referred them?",
     "No \u2014 \u201ca staff member\u201d only."),
    ("D8", "Alias rotation trigger",
     "Rotate after emergency reveal only, or after any reveal?",
     "Any reveal that exposes identity."),
    ("D9", "Identity sharing default",
     "Anonymous by default? Scope: all staff, one counselor, or per conversation?",
     "Anonymous; per-counselor or per-conversation; revocable."),
    ("D10", "Sound behaviour",
     "Sound on by default, and should it play when the tab is in the background?",
     "On after first interaction; visible tab only, title flash otherwise."),
    ("D11", "Reminder windows",
     "Keep the 10-minute reminder or replace it with 30 minutes?",
     "Replace with 30 minutes; add 24 hours."),
    ("D12", "Transfer model",
     "Counselor requests with head approval, or direct transfer?",
     "Request with head approval."),
    ("D13", "Grouping window",
     "How long should repeated notifications collapse into one row?",
     "24 hours."),
    ("D14", "Push delivery",
     "Approve Expo push credentials, quiet hours, and per-type opt-out.",
     "Approval needed before R3 starts."),
]

RELEASES = [
    ("R1", "Correctness and clarity", "2 working weeks",
     "The numbers match the rows, notifications state what happened and mark themselves read, clicks land on "
     "the record, the pre-session gate is explained and clearable, requests for one booking are enforced, "
     "students are told about referrals, required profile fields.",
     "1.1, 1.2, 1.3, 1.4, 1.7, 1.9, 2.1, 3.1, 3.2, 4.1, 5.3, 6.3, 6.4",
     "14\u201318 developer-days"),
    ("R2", "Notification experience and emergency evidence", "3 working weeks",
     "Grouping, sound, reminder windows, the action strip, evidence attachments with audit and immutability, "
     "and the chat routing change once D5/D6 are answered.",
     "1.5, 1.6, 1.8, 2.2, 3.3, 4.2, 4.3, 5.1, 5.2",
     "18\u201324 developer-days"),
    ("R3", "Identity, transfer and push", "4 working weeks",
     "Alias rotation, student-controlled reveal, counselor transfer, block/revoke (after D4), and push delivery "
     "with the required credentials.",
     "4.4, 6.1, 6.2, 6.5, 6.6",
     "20\u201328 developer-days"),
]

SCHEMA = [
    ("00081", "Notification payload, emergency type and preferences",
     "Adds the <font name='Mono'>emergency</font> type, backfills nothing, adds the payload check constraint, user sound preference, and the pagination index."),
    ("00082", "Exact unread counts and cursor pagination RPC",
     "Replaces row-length counting with head counts plus a cursor page function used by the bell and the page."),
    ("00083", "Active booking guard",
     "Partial unique index on the student for active statuses, with an exemption for staff-created rows."),
    ("00084", "Break-glass evidence",
     "Evidence table, private bucket, uploader/head-only read policy, no update or delete policy."),
    ("00085", "Student access blocks",
     "<font name='Mono'>student_access_blocks</font> with request, approval and expiry fields (after D4)."),
    ("00086", "Alias rotation history",
     "Alias history table plus a rotation function that writes the audit row in the same transaction."),
    ("00087", "Student identity sharing",
     "Sharing grants with scope, revocation timestamp and audit trigger."),
    ("00088", "Required student profile fields",
     "Backfill report view and the constraint change; no destructive update of existing records."),
    ("00089", "Counselor transfer requests",
     "Request and approval table, availability re-check, audit row."),
    ("00090", "Chat directory and intake queue",
     "Relaxes the appointment gate on threads and adds the intake assignment (after D5/D6)."),
    ("00091", "Sidebar counts v2",
     "Adds session and faculty counters, keeps the function SECURITY INVOKER so RLS still applies."),
    ("00092", "Device token hardening",
     "Token uniqueness, revocation timestamp and the delivery worker claim index."),
]

QA_MATRIX = [
    ("QA-01", "Appointments counts", "For each tab and status, card value, row count and footer total are equal; follow-ups never appear in the appointments tab."),
    ("QA-02", "Notification detail", "Reschedule a session; the notification names the alias and both timestamps, and contains no clinical text."),
    ("QA-03", "Read on open", "Open a notification; the bell dot, row highlight and sidebar badge clear within 2 seconds in a second tab."),
    ("QA-04", "Deep link", "Each notification type opens its exact record with a 3-second highlight, and a deleted record shows a neutral fallback."),
    ("QA-05", "Mark all read", "7 informational + 2 booking notices: all clear, bell 0, pending requests stay on the appointments board."),
    ("QA-06", "Unread accuracy", "Seed 350 unread rows; the badge reads 350 and the Unread tab paginates to a matching total."),
    ("QA-07", "Grouping", "Five updates on one referral collapse to (5); two referrals never merge; children keep their own links."),
    ("QA-08", "Calendar alerts", "Student booking, head assignment and referral confirmation each produce exactly one alert; reschedule shows from \u2192 to."),
    ("QA-09", "Reminders", "Session 3 days out produces 2 reminders; cancelled session produces none; a cron restart does not duplicate."),
    ("QA-10", "Emergency alert", "Log break-glass; every head gets the avatar dot, sidebar dot and red notification within 2 seconds; visiting Security does not clear it; review does."),
    ("QA-11", "Evidence upload", ".txt renamed .png rejected; 6 MB rejected; head can open both files; another counselor gets 403; EXIF absent."),
    ("QA-12", "Evidence integrity", "No delete or replace action exists; audit shows add and view entries with hash only."),
    ("QA-13", "One active booking", "Double tap and two devices create exactly one appointment; cancelling frees the slot immediately."),
    ("QA-14", "Student referral notice", "Referral creation yields one student notification with no reason and no referrer identity."),
    ("QA-15", "Pre-session gate", "Check-in then book within 7 days: no waiver. Book 10 days ahead: \u201cNot yet due\u201d plus a 7-day reminder."),
    ("QA-16", "Required fields", "New signup blocked without gender, birthdate, contact number; existing user prompted and blocked only at booking; no stored age."),
    ("QA-17", "Alias rotation", "After reveal, all screens show the new alias, the old one appears nowhere, both map to one student id in audit."),
    ("QA-18", "Identity sharing", "Share with one counselor: only that counselor sees the name; revoke restores the alias in every session."),
    ("QA-19", "Chat eligibility", "Student with no session can message an available counselor; direct service call with an ineligible id is rejected; rate limit is friendly."),
    ("QA-20", "Head chat", "Student opens a thread with the Guidance Office and receives a head reply; no silent access to a counselor thread."),
    ("QA-21", "Transfer", "Approved transfer preserves id, notes and history; receiving counselor availability respected; student notified once."),
    ("QA-22", "Push", "App closed: booking confirmation and chat push arrive, tap opens the right screen, payload has no clinical content, unregistered device stops receiving."),
    ("QA-23", "Privacy sweep", "No notification, push payload or audit row contains a concern, chat body, note text or check-in score."),
    ("QA-24", "Accessibility", "Every new control is keyboard reachable, has an accessible name, and colour is never the only signal."),
    ("QA-25", "Sidebar badges", "Assign a referral; the counselor badge increments within 2s without a refresh, clears only when the queue is empty, and Faculty never sees counselor counts."),
    ("QA-26", "Notification sound", "An escalated referral plays once, not once per tab; muting suppresses all sound immediately and survives reload and re-login."),
    ("QA-27", "Action strip", "Completing a session without an outcome shows one item for that counselor only, clearing within 2s of the outcome being saved."),
    ("QA-28", "Block / revoke", "A request appears in the head's security queue with its evidence, cannot be approved by the requester, and every transition is audited."),
]

TRACE = [
    ("Badge", "1.1"),
    ("Notifications (detail, wording, aliases, icons, mark all, tabs, grouping, dot, sound)", "1.2 \u2013 1.8"),
    ("Notification click behaviour", "1.9"),
    ("Calendar notifications and reminders", "2.1 \u2013 2.2"),
    ("Appointments and follow-up counts", "3.1"),
    ("Emergency access: red alert and sound", "4.1"),
    ("Emergency access: evidence and blocking", "4.2 \u2013 4.4"),
    ("Chat: any counselor, and the guidance head", "5.1 \u2013 5.2"),
    ("Book session: one active booking", "3.2"),
    ("Always-visible reminder", "3.3"),
    ("Refer a student \u2192 notify the student", "5.3"),
    ("Anonymous identity (alias change and student reveal)", "6.1 \u2013 6.2"),
    ("Student information required fields", "6.3"),
    ("Pre-session check-in question", "6.4"),
    ("Transfer counselor", "6.5"),
    ("Push notification", "6.6"),
]

# ---------------------------------------------------------------- tracking map
# Which QA matrix rows prove each work item. Used by tools/qa.py and the PDF.
ITEM_QA = {
    "1.1": ["QA-25"],
    "1.2": ["QA-02", "QA-23"],
    "1.3": ["QA-24"],
    "1.4": ["QA-05"],
    "1.5": ["QA-06"],
    "1.6": ["QA-07"],
    "1.7": ["QA-03"],
    "1.8": ["QA-26"],
    "1.9": ["QA-04"],
    "2.1": ["QA-08"],
    "2.2": ["QA-09"],
    "3.1": ["QA-01"],
    "3.2": ["QA-13"],
    "3.3": ["QA-27"],
    "4.1": ["QA-10"],
    "4.2": ["QA-11"],
    "4.3": ["QA-12"],
    "4.4": ["QA-28"],
    "5.1": ["QA-19"],
    "5.2": ["QA-20"],
    "5.3": ["QA-14"],
    "6.1": ["QA-17"],
    "6.2": ["QA-18"],
    "6.3": ["QA-16"],
    "6.4": ["QA-15"],
    "6.5": ["QA-21"],
    "6.6": ["QA-22"],
}
