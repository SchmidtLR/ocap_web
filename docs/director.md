# Director: watching recordings together

A host starts a session with a recording and shares its link. Everyone who opens the link sees what the host sees: playback position, speed and direction, map section, zoom and style, layers, view settings, the followed unit and the host's drawings. Viewers cannot control anything, but they can browse the side panel for themselves.

![Playback as the host sees it, with map, units and timeline](images/director/host.webp)

## Using it

### Start a session

Select a mission and choose **Watch together in Director Mode**. The people button in the player does the same and starts at the current moment.

![Mission list with the Watch together in Director Mode button under the selected mission](images/director/missions.webp)

### Invite others

**Invite** in the top right corner shows the link. Everyone who opens it can watch. The same menu ends the session for everyone.

![Open Invite menu with the link and the End session button](images/director/invite.webp)

Viewers enter a name and choose **Watch**.

![The page an invitation link opens, asking for a name](images/director/join.webp)

The last part of the link is the session's code. Viewers can also enter it on the **Director** page. That page lists the sessions this browser started, and for admins all running ones, to open or end them.

![Director page with the code field and one running session](images/director/director-page.webp)

### Control playback together

The host sets play, pause, speed, position, map section, zoom, map style, layers and the followed unit. Viewers see the same without playback controls. Anyone who joins later or briefly loses the connection ends up at the current position.

![The same scene as a viewer sees it, with the drawing but without playback controls](images/director/viewer.webp)

A second button next to play runs the recording backwards at the same speeds. Units, kills and chat always show the state at that moment. Playback stops at the beginning. The space bar resumes in the direction it last ran.

The people button in the top bar lists who is watching. The host can remove viewers there.

The host can close or reload the page and return from the Director page. After five seconds without a host, playback pauses.

### Draw on the map

Open **Director tools** and switch on **Enable drawing**. All viewers see the strokes at once, including those who join later.

![Open Director tools menu, with a red arrow and a yellow circle on the map](images/director/director-tools.webp)

| Control | Effect |
| --- | --- |
| Ctrl + left mouse button | Draw |
| Right click | Remove the last stroke |
| Left mouse button without Ctrl | Move the map, as usual |

The menu also has the colours, a slider that fades all strokes by up to 80% for everyone, and a button that deletes all strokes. While the switch is off, the strokes stay visible but cannot be changed.

Strokes stick to their place on the map and get thicker while zooming in, up to a limit. A drawing holds 500 strokes with 40,000 points in total. It lasts as long as the session and is not saved.

### Browse the side panel

Units, events, chat, order of battle, radio and statistics are in the side panel. Viewers can open it too, and what they look at there does not affect anyone else.

![Side panel with the list of kills](images/director/side-panel.webp)

The mission and the names in the screenshots are made up. The map tiles come from [jetelain/Arma3Map](https://github.com/jetelain/Arma3Map), © Bohemia Interactive.

### Limits

Sessions exist only in memory. A restart of the server ends them, and so does deleting the recording. A session nobody is connected to ends after 30 minutes by default. The [settings](../README.md#director) change that, limit the number of sessions or turn the feature off. Control cannot be handed over to someone else.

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
