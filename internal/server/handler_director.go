package server

import (
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"mime"
	"net/http"
	"net/netip"
	"strconv"
	"time"

	"github.com/OCAP2/web/internal/director"
	"github.com/getkin/kin-openapi/openapi3"
	"github.com/go-fuego/fuego"
	"github.com/gorilla/websocket"
)

// directorTokenHeader carries a session's host token. Authorization is taken
// by the login token, which non-public auth modes need as well.
const directorTokenHeader = "X-Director-Token"

const maxDirectorMessage = 16 << 10

const directorWriteTimeout = 10 * time.Second

// directorTimes are when a socket pings and gives up. Tests shorten them.
type directorTimes struct{ hello, ping, read time.Duration }

// directorUpgrader accepts every origin: there are no cookies, so a page on
// another origin has nothing to act with unless it knows the tokens itself.
var directorUpgrader = websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

// registerDirector adds the Director routes. The socket is on the prefix
// group: a browser cannot send its login token as a header there, so
// directorSocket checks the one in the first message instead.
func (h *Handler) registerDirector(g, viewer, admin *fuego.Server) {
	h.director = director.NewManager(h.setting.Director.SessionTimeout, h.setting.Director.MaxSessions)
	h.directorTimes = directorTimes{hello: 10 * time.Second, ping: 20 * time.Second, read: 50 * time.Second}
	tag := fuego.OptionTags("Director")
	bearerAuth := openapi3.SecurityRequirement{"bearerAuth": {}}
	fuego.PostStd(viewer, "/api/v1/director/sessions", h.createDirectorSession, tag)
	fuego.GetStd(viewer, "/api/v1/director/sessions/{code}", h.getDirectorSession, tag)
	fuego.DeleteStd(viewer, "/api/v1/director/sessions/{code}", h.endDirectorSession, tag)
	fuego.GetStd(g, "/api/v1/director/sessions/{code}/ws", h.directorSocket, tag)
	fuego.GetStd(admin, "/api/v1/director/sessions", h.listDirectorSessions, tag, fuego.OptionSecurity(bearerAuth))
}

// directorSession is a session as anyone with its code sees it.
type directorSession struct {
	Code      string             `json:"code"`
	Mode      director.Mode      `json:"mode"`
	Recording director.Recording `json:"recording"`
}

// directorHostSession adds what only its host and admins may know.
type directorHostSession struct {
	directorSession
	HostToken string    `json:"hostToken"`
	Viewers   int       `json:"viewers"`
	Created   time.Time `json:"created"`
}

func forDirectorHost(s *director.Session) directorHostSession {
	return directorHostSession{directorSession{s.Code, s.Mode, s.Recording}, s.HostToken, s.Viewers(), s.Created}
}

func directorReply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// directorFail names the error by a code the UI translates.
func directorFail(w http.ResponseWriter, status int, code string) {
	directorReply(w, status, map[string]string{"error": code})
}

// directorAddr is the client address the limits per address count by. The
// server's own and private networks are not limited: a whole LAN party or
// everyone behind a proxy missing from trustedProxies would share one address.
func directorAddr(r *http.Request) string {
	ip, err := netip.ParseAddr(r.RemoteAddr) // RealIPMiddleware leaves no port
	if err != nil {
		ap, err := netip.ParseAddrPort(r.RemoteAddr)
		if err != nil {
			return ""
		}
		ip = ap.Addr()
	}
	ip = ip.Unmap().WithZone("")
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() {
		return ""
	}
	if ip.Is6() { // one connection owns the whole /64
		network, _ := ip.Prefix(64)
		return network.String()
	}
	return ip.String()
}

func (h *Handler) createDirectorSession(w http.ResponseWriter, r *http.Request) {
	// Other websites cannot send this type without a preflight, which keeps
	// them from starting sessions through their visitors.
	if t, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); t != "application/json" {
		directorFail(w, http.StatusUnsupportedMediaType, "bad_request")
		return
	}
	var body struct {
		RecordingID string        `json:"recordingId"`
		Frame       *float64      `json:"frame"`
		Mode        director.Mode `json:"mode"`
	}
	body.Mode = director.ModeDirector // unless the request names one
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxDirectorMessage)).Decode(&body) != nil || !body.Mode.Valid() {
		directorFail(w, http.StatusBadRequest, "bad_request")
		return
	}
	if _, err := strconv.ParseInt(body.RecordingID, 10, 64); err != nil {
		directorFail(w, http.StatusBadRequest, "bad_request")
		return
	}
	op, err := h.repoOperation.GetByID(r.Context(), body.RecordingID)
	if err != nil {
		directorFail(w, http.StatusNotFound, "recording_not_found")
		return
	}
	if op.ConversionStatus != "" && op.ConversionStatus != ConversionStatusCompleted {
		directorFail(w, http.StatusConflict, "recording_not_ready")
		return
	}
	frame := 0.0
	if body.Frame != nil {
		frame = math.Min(*body.Frame, math.MaxUint32)
	} else if op.FocusStart != nil {
		frame = float64(*op.FocusStart)
	}
	addr := directorAddr(r)
	if h.authorizedPrincipal(r).role == roleAdmin {
		addr = ""
	}
	s, err := h.director.Create(director.Recording{ID: op.ID, MissionName: op.MissionName, WorldName: op.WorldName}, body.Mode, frame, addr)
	if err != nil {
		code := "too_many_sessions"
		switch {
		case errors.Is(err, director.ErrTooManyFromAddr):
			code = "too_many_own_sessions"
		case errors.Is(err, director.ErrTooManyStarts):
			code = "too_many_starts"
		}
		directorFail(w, http.StatusTooManyRequests, code)
		return
	}
	slog.Info("director: session started", "code", s.Code, "mode", s.Mode, "operation_id", op.ID)
	directorReply(w, http.StatusCreated, forDirectorHost(s))
}

func (h *Handler) listDirectorSessions(w http.ResponseWriter, _ *http.Request) {
	list := []directorHostSession{}
	for _, s := range h.director.List() {
		list = append(list, forDirectorHost(s))
	}
	directorReply(w, http.StatusOK, list)
}

func (h *Handler) getDirectorSession(w http.ResponseWriter, r *http.Request) {
	s, err := h.director.Get(r.PathValue("code"))
	if err != nil {
		directorFail(w, http.StatusNotFound, "session_not_found")
		return
	}
	directorReply(w, http.StatusOK, directorSession{s.Code, s.Mode, s.Recording})
}

// endDirectorSession is for the session's host and for admins.
func (h *Handler) endDirectorSession(w http.ResponseWriter, r *http.Request) {
	s, err := h.director.Get(r.PathValue("code"))
	if err != nil {
		directorFail(w, http.StatusNotFound, "session_not_found")
		return
	}
	if !s.IsHost(r.Header.Get(directorTokenHeader)) && h.authorizedPrincipal(r).role != roleAdmin {
		directorFail(w, http.StatusForbidden, "not_host")
		return
	}
	h.director.End(s)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) directorSocket(w http.ResponseWriter, r *http.Request) {
	s, err := h.director.Get(r.PathValue("code"))
	if err != nil {
		directorFail(w, http.StatusNotFound, "session_not_found")
		return
	}
	conn, err := directorUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(maxDirectorMessage)

	var hello director.Message
	_ = conn.SetReadDeadline(time.Now().Add(h.directorTimes.hello))
	if conn.ReadJSON(&hello) != nil || hello.T != "hello" {
		return
	}
	refuse := func(kind string) {
		_ = conn.SetWriteDeadline(time.Now().Add(directorWriteTimeout))
		_ = conn.WriteJSON(director.Message{T: kind})
	}
	if hello.Auth != "" {
		r.Header.Set("Authorization", "Bearer "+hello.Auth)
	}
	if h.requestRole(r) == roleNone {
		refuse("unauthorized")
		return
	}
	c, err := s.Join(hello.Name, hello.Token, directorAddr(r))
	if err != nil {
		if errors.Is(err, director.ErrFull) {
			refuse("full")
		} else {
			refuse("ended")
		}
		return
	}
	defer s.Leave(c)
	go writeDirectorMessages(conn, c, h.directorTimes.ping)

	alive := func(string) error { return conn.SetReadDeadline(time.Now().Add(h.directorTimes.read)) }
	_ = alive("")
	conn.SetPongHandler(alive)
	for {
		var msg director.Message
		if conn.ReadJSON(&msg) != nil {
			return
		}
		_ = alive("")
		if s.Handle(c, msg) {
			h.director.End(s)
			return
		}
	}
}

// writeDirectorMessages writes until the session closes the client's channel,
// then disconnects, which also ends the read loop.
func writeDirectorMessages(conn *websocket.Conn, c *director.Client, pingInterval time.Duration) {
	defer conn.Close()
	ping := time.NewTicker(pingInterval)
	defer ping.Stop()
	for {
		kind, data := websocket.PingMessage, []byte(nil)
		select {
		case out, ok := <-c.Out:
			kind, data = websocket.TextMessage, out
			if !ok {
				kind, data = websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "")
			}
		case <-ping.C:
		}
		_ = conn.SetWriteDeadline(time.Now().Add(directorWriteTimeout))
		if conn.WriteMessage(kind, data) != nil || kind == websocket.CloseMessage {
			return
		}
	}
}
