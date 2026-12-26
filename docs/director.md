# Director: watching recordings together

A host starts a session with a recording and shares its link. Everyone who opens the link sees what the host sees: playback position, speed and direction, map section, zoom and style, layers, view settings, the followed unit and the host's drawings. Viewers cannot control anything, but they can browse the side panel for themselves.

## Using it

1. Select a mission and choose **Watch together**, or use the people button in the player to start at the current moment.
2. Send the link from **Invite**, or its last part, the code. Viewers can enter the code on the **Director** page.
3. End the session under **Invite**. The Director page lists the sessions this browser started, and for admins all running ones.

The host can close or reload the page and return from the Director page. After five seconds without a host, playback pauses. **Director tools** turns on drawing: Ctrl + left mouse button draws, a right click removes the last stroke. Drawings last as long as the session.

Sessions exist only in memory. A restart of the server ends them, and so does deleting the recording. The [settings](../README.md#director) turn the feature off and limit it.

## Access

Starting and watching need the same access as playing a recording. In every `auth.mode` other than `public`, viewers sign in before they see the session; the link does not replace the sign-in. Control belongs to whoever holds the session's host token, which the server returns to the browser that starts it and lists for admins.

Besides `director.maxSessions`, one public address may run 5 sessions, start 20 an hour and send 20 viewers to a session; admins are exempt from the first two. A session takes 200 viewers. Private and loopback addresses are not limited. Behind a reverse proxy, set the trusted proxies so that clients do not all share the proxy's address, and let WebSocket upgrades through on `/api/v1/director/sessions/`.

## How it works

| Part | Source |
| --- | --- |
| Sessions, limits, messages | [internal/director](../internal/director/session.go) |
| HTTP and WebSocket routes | [handler_director.go](../internal/server/handler_director.go) |
| Pages, synchronization, drawing | [ui/src/pages/director](../ui/src/pages/director) |

The server stores an anchor: this frame was shown at this server time, at this speed and in this direction. Browsers estimate the server clock from ping replies and derive the current frame from the anchor, so nobody drifts and late viewers land on the right frame. The host's browser uses the same anchor and keeps the session running while its tab is in the background.

Every browser loads the recording itself through the normal routes, in any supported format. The server never parses it for a session; the host reports its length and capture delay. The login token travels in the first WebSocket message because browsers cannot set headers there and a token in the URL would end up in logs.

`Message` in `session.go` and `ui/src/pages/director/protocol.ts` describe the same protocol. Change them together.
