# Notifications — `src/pagefellow/notifications/` (optional)

Web Push to each device that turns them on. A part a hub can be without: the rest of Pagefellow knows only
`Notifications` (`__init__.py`). The app's half is `web/src/notifications.ts`.

## On the server

| Module | Job |
|---|---|
| `__init__.py` | The seam: `Notifications`, what Pagefellow asks of its notifications. As it is, a hub that sends none. |
| `config.py` | Whether this hub notifies: `PAGEFELLOW_PUSH_KEY`, the file with its key. |
| `push.py` | `WebPush`: the devices (`push_devices`), what's told (an agent's or a guest's comment, an ask that failed), each message encrypted for its device, signed, and posted to its browser's push service. |
| `messages.py` | What a notification says (the page's title; who, and the start of what they wrote), and the thread it opens. |
| `routes.py`, `schemas.py` | `/api/notifications/…`: a device turns them on or off, or asks for a test. The person's only. |

## In the app

| Path | Job |
|---|---|
| `web/src/notifications.ts` | Notifications on this device, where Pagefellow sends them (`Me.notifications`): on, off and a test in Settings; the subscription told again at each start; a tap on one opens its thread, and they go as the app comes on screen. `offline/notifications.js`, in the service worker, shows them while the app isn't on screen. |

## Tests

`tests/test_notifications.py`; in a browser, `web/e2e/notifications.spec.ts`.

## Decisions

Why it's built this way, and what was weighed (the rest are in
[`docs/ARCHITECTURE.md`](../../../docs/ARCHITECTURE.md#decisions)).

### Notifications: Web Push, to each device that turns them on (2026-12-11)

What comes into the inbox while Pagefellow isn't open (an agent's answer, a guest's comment, an ask that failed)
shows on the person's phone or computer, as a chat app's message does; a tap opens the thread.
- **Web Push, the browsers' own way** (RFC 8030; RFC 8291 encrypts, RFC 8292 signs): the installed app, or any tab
  of it, gets them on Android and desktops, and on an iPhone (iOS 16.4 on) once it's on the Home Screen. Each
  browser has its push service (Google's for Chrome, Mozilla's, Apple's): Pagefellow posts there, and the service
  can't read what it carries. A message is the page's title, who wrote and the start of it (240 characters).
- **Optional, and per device.** A hub notifies only with `PAGEFELLOW_PUSH_KEY`, and each device is turned on in
  Settings, where the browser asks the person. Hubs on one state share its devices (`push_devices` in state.sqlite),
  so they share the key's file. A comment is written through one of them, so it's told once.
- **The installed app asks, once per device** (`offerNotifications`): installing doesn't turn them on (a browser
  asks the person only after a tap), and the switch is in Settings, so on 2026-12-12 the person had installed the
  app and got nothing. A few seconds in, with a connection and them off: "Get a notification when an agent
  answers?", Turn on or Not now. Answered either way, it isn't asked again there. Not in a tab: a site that asks
  in every tab is a nuisance.
- **A device its push service calls gone** (404, 410: cleared, or expired) is forgotten, and the log says so with
  the address it was turned on at: until 2026-12-12 they went without a trace.
- **Not while the app is on screen there:** the service worker shows nothing while one of its windows is visible
  (the inbox shows it); browsers let a push go unshown then, and only then. As the app comes on screen, what was
  shown goes. One notification per thread (`tag`); for a device that's away, the push service keeps only a
  thread's latest (`Topic`).
- **With the app's own pictures:** `icon.png` in colour, and `badge.png` for the small one Android shows beside the
  title and in the status bar. Android draws a badge in one colour and uses only its transparency, so it's the
  logo's shape, white on nothing (96 × 96; Pagefellow's is drawn from `docs/badge.svg`). Without one, Chrome shows
  the bell it builds into every installed web app. A fork with a logo of its own needs a `badge.png` of its own.
- **What's told is what puts a thread under "Needs you" by itself:** an agent's or a guest's comment
  (`CommentStore.listeners`) and an ask that failed (what the agents announce, read through `Agents.moved_on`).
  Not what the person does. Not suggestions: an agent says so in a reply.
- **Libraries:** `http_ece` encrypts and `py_vapid` signs (both web-push-libs', needing only `cryptography`);
  Pagefellow's own HTTP client sends. **Alternatives:** pywebpush (the same two, with requests and aiohttp to send);
  ntfy or Gotify (an app of their own on the phone, and a server to keep); email (not when it happens).
- **Tested** with stand-ins for the push service and for browsers, which decrypt with their own keys
  (`tests/test_notifications.py`). The tests' browser can't show notifications (Chromium's headless shell says
  they're blocked), so `e2e/notifications.spec.ts` stands in for those parts of it. A real phone: untried when
  this was written.
