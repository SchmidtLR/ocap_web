package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/OCAP2/web/internal/director"
	"github.com/go-fuego/fuego"
	"github.com/gorilla/websocket"
	"github.com/spf13/viper"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const directorPath = "/ocap/api/v1/director/sessions"

type directorFixture struct {
	h             *Handler
	server        *fuego.Server
	op            *Operation
	viewer, admin string
}

func newDirectorFixture(t *testing.T, authMode string, maxSessions int) *directorFixture {
	t.Helper()
	dir := t.TempDir()
	repo, err := NewRepoOperation(filepath.Join(dir, "operations.db"))
	require.NoError(t, err)
	t.Cleanup(func() { assert.NoError(t, repo.db.Close()) })
	op := &Operation{WorldName: "altis", MissionName: "Synthetic mission", Filename: "synthetic", Date: "2026-01-01", ConversionStatus: ConversionStatusCompleted}
	require.NoError(t, repo.Store(t.Context(), op))

	setting := Setting{
		PrefixURL: "/ocap", Secret: "synthetic-test-secret", Data: dir,
		Auth:     Auth{Mode: authMode, SessionTTL: time.Hour, SessionSecret: testSessionSecret},
		Director: Director{Enabled: true, MaxSessions: maxSessions, SessionTimeout: time.Hour},
	}
	f := &directorFixture{op: op}
	f.server = fuego.NewServer(fuego.WithoutStartupMessages(), fuego.WithoutAutoGroupTags(), fuego.WithSecurity(OpenAPISecuritySchemes))
	f.h = NewHandler(f.server, repo, nil, nil, setting)
	jwt := NewJWTManager(testSessionSecret, time.Hour)
	f.viewer, err = jwt.Create("synthetic-viewer", WithRole("viewer"))
	require.NoError(t, err)
	f.admin, err = jwt.Create("synthetic-admin", WithRole("admin"))
	require.NoError(t, err)
	return f
}

func (f *directorFixture) call(method, path, body, login string, header ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	if login != "" {
		r.Header.Set("Authorization", "Bearer "+login)
	}
	for i := 0; i+1 < len(header); i += 2 {
		r.Header.Set(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	f.server.Mux.ServeHTTP(w, r)
	return w
}

func (f *directorFixture) body() string {
	return `{"recordingId":"` + strconv.FormatInt(f.op.ID, 10) + `"}`
}

func (f *directorFixture) start(t *testing.T, login string) directorHostSession {
	t.Helper()
	w := f.call(http.MethodPost, directorPath, f.body(), login)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	var s directorHostSession
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &s))
	return s
}

func assertDirectorError(t *testing.T, w *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	assert.Equal(t, status, w.Code)
	assert.JSONEq(t, `{"error":"`+code+`"}`, w.Body.String())
}

func TestDirectorSessionLifecycle(t *testing.T) {
	f := newDirectorFixture(t, "public", 0)
	s := f.start(t, "")
	assert.Equal(t, director.Recording{ID: f.op.ID, MissionName: "Synthetic mission", WorldName: "altis"}, s.Recording)
	assert.NotEmpty(t, s.HostToken)

	w := f.call(http.MethodGet, directorPath+"/"+strings.ToLower(s.Code), "", "")
	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "private, no-store", w.Header().Get("Cache-Control"))
	assert.NotContains(t, w.Body.String(), s.HostToken)

	assertDirectorError(t, f.call(http.MethodDelete, directorPath+"/"+s.Code, "", ""), http.StatusForbidden, "not_host")
	assertDirectorError(t, f.call(http.MethodDelete, directorPath+"/"+s.Code, "", "", directorTokenHeader, "wrong"), http.StatusForbidden, "not_host")
	assert.Equal(t, http.StatusNoContent, f.call(http.MethodDelete, directorPath+"/"+s.Code, "", "", directorTokenHeader, s.HostToken).Code)
	assertDirectorError(t, f.call(http.MethodGet, directorPath+"/"+s.Code, "", ""), http.StatusNotFound, "session_not_found")
	assertDirectorError(t, f.call(http.MethodDelete, directorPath+"/"+s.Code, "", ""), http.StatusNotFound, "session_not_found")
	assertDirectorError(t, f.call(http.MethodGet, directorPath+"/"+s.Code+"/ws", "", ""), http.StatusNotFound, "session_not_found")
}

func TestDirectorMode(t *testing.T) {
	f := newDirectorFixture(t, "public", 0)
	assert.Equal(t, director.ModeDirector, f.start(t, "").Mode)
	w := f.call(http.MethodPost, directorPath, strings.Replace(f.body(), "}", `,"mode":"together"}`, 1), "")
	require.Equal(t, http.StatusCreated, w.Code)
	var s directorHostSession
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &s))
	assert.Equal(t, director.ModeTogether, s.Mode)
	assert.Contains(t, f.call(http.MethodGet, directorPath+"/"+s.Code, "", "").Body.String(), `"mode":"together"`, "invited people see the mode before they join")
}

func TestDirectorAccess(t *testing.T) {
	f := newDirectorFixture(t, "password", 0)
	assert.Equal(t, http.StatusUnauthorized, f.call(http.MethodPost, directorPath, f.body(), "").Code)
	s := f.start(t, f.viewer)
	assert.Equal(t, http.StatusUnauthorized, f.call(http.MethodGet, directorPath+"/"+s.Code, "", "").Code)
	assert.Equal(t, http.StatusUnauthorized, f.call(http.MethodDelete, directorPath+"/"+s.Code, "", "", directorTokenHeader, s.HostToken).Code)
	assert.Equal(t, http.StatusOK, f.call(http.MethodGet, directorPath+"/"+s.Code, "", f.viewer).Code)

	assert.Equal(t, http.StatusUnauthorized, f.call(http.MethodGet, directorPath, "", "").Code)
	assert.NotEqual(t, http.StatusOK, f.call(http.MethodGet, directorPath, "", f.viewer).Code)
	w := f.call(http.MethodGet, directorPath, "", f.admin)
	assert.Equal(t, http.StatusOK, w.Code)
	assert.Contains(t, w.Body.String(), s.HostToken)
	assert.Equal(t, http.StatusNoContent, f.call(http.MethodDelete, directorPath+"/"+s.Code, "", f.admin).Code)
	assert.JSONEq(t, "[]", f.call(http.MethodGet, directorPath, "", f.admin).Body.String())
}

func TestDirectorCreateErrors(t *testing.T) {
	f := newDirectorFixture(t, "public", 0)
	assertDirectorError(t, f.call(http.MethodPost, directorPath, f.body(), "", "Content-Type", "text/plain"), http.StatusUnsupportedMediaType, "bad_request")
	assertDirectorError(t, f.call(http.MethodPost, directorPath, `{`, ""), http.StatusBadRequest, "bad_request")
	assertDirectorError(t, f.call(http.MethodPost, directorPath, `{"recordingId":"x"}`, ""), http.StatusBadRequest, "bad_request")
	assertDirectorError(t, f.call(http.MethodPost, directorPath, `{"recordingId":"1","mode":"unknown"}`, ""), http.StatusBadRequest, "bad_request")
	assertDirectorError(t, f.call(http.MethodPost, directorPath, `{"recordingId":"9999"}`, ""), http.StatusNotFound, "recording_not_found")
	_, err := f.h.repoOperation.db.Exec("UPDATE operations SET conversion_status = ? WHERE id = ?", ConversionStatusPending, f.op.ID)
	require.NoError(t, err)
	assertDirectorError(t, f.call(http.MethodPost, directorPath, f.body(), ""), http.StatusConflict, "recording_not_ready")
}

func TestDirectorLimits(t *testing.T) {
	t.Run("in total", func(t *testing.T) {
		f := newDirectorFixture(t, "public", 1)
		f.start(t, "")
		assertDirectorError(t, f.call(http.MethodPost, directorPath, f.body(), ""), http.StatusTooManyRequests, "too_many_sessions")
	})
	t.Run("per address", func(t *testing.T) {
		f := newDirectorFixture(t, "public", 0)
		for range 5 {
			f.start(t, "")
		}
		assertDirectorError(t, f.call(http.MethodPost, directorPath, f.body(), ""), http.StatusTooManyRequests, "too_many_own_sessions")
		f.start(t, f.admin)
	})
	t.Run("starts", func(t *testing.T) {
		f := newDirectorFixture(t, "public", 0)
		for range 20 {
			s := f.start(t, "")
			f.call(http.MethodDelete, directorPath+"/"+s.Code, "", "", directorTokenHeader, s.HostToken)
		}
		assertDirectorError(t, f.call(http.MethodPost, directorPath, f.body(), ""), http.StatusTooManyRequests, "too_many_starts")
	})
}

func TestDirectorAddr(t *testing.T) {
	for remote, want := range map[string]string{
		"203.0.113.5":           "203.0.113.5",
		"203.0.113.5:4711":      "203.0.113.5",
		"::ffff:203.0.113.5":    "203.0.113.5",
		"[2001:db8:1:2::9]:443": "2001:db8:1:2::/64",
		"127.0.0.1:80":          "",
		"192.168.1.4":           "",
		"fe80::1%eth0":          "",
		"unknown":               "",
	} {
		assert.Equal(t, want, directorAddr(&http.Request{RemoteAddr: remote}), remote)
	}
}

func (f *directorFixture) dial(t *testing.T, url, code string, hello *director.Message) *websocket.Conn {
	t.Helper()
	conn, response, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(url, "http")+directorPath+"/"+code+"/ws", nil)
	require.NoError(t, err)
	_ = response.Body.Close()
	t.Cleanup(func() { _ = conn.Close() })
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	if hello != nil {
		require.NoError(t, conn.WriteJSON(hello))
	}
	return conn
}

// await reads until a message of this type arrives.
func await(t *testing.T, conn *websocket.Conn, kind string) director.Message {
	t.Helper()
	for {
		var m director.Message
		require.NoError(t, conn.ReadJSON(&m), "waiting for %s", kind)
		if m.T == kind {
			return m
		}
	}
}

func assertClosed(t *testing.T, conn *websocket.Conn) {
	t.Helper()
	for {
		_, _, err := conn.ReadMessage()
		if err != nil {
			assert.NotContains(t, err.Error(), "timeout")
			return
		}
	}
}

func TestDirectorSocket(t *testing.T) {
	f := newDirectorFixture(t, "password", 0)
	srv := httptest.NewServer(f.server.Mux)
	defer srv.Close()
	_, err := f.h.repoOperation.db.Exec("UPDATE operations SET focus_start = 12, focus_end = 20 WHERE id = ?", f.op.ID)
	require.NoError(t, err)
	s := f.start(t, f.viewer)

	assertClosed(t, f.dial(t, srv.URL, s.Code, &director.Message{T: "ping"}))
	await(t, f.dial(t, srv.URL, s.Code, &director.Message{T: "hello", Token: s.HostToken}), "unauthorized")
	await(t, f.dial(t, srv.URL, s.Code, &director.Message{T: "hello", Auth: "forged"}), "unauthorized")

	host := f.dial(t, srv.URL, s.Code, &director.Message{T: "hello", Token: s.HostToken, Auth: f.viewer})
	welcome := await(t, host, "welcome")
	assert.True(t, welcome.Host)
	assert.Equal(t, 12.0, welcome.Playback.Frame, "starts at the focus range")
	viewer := f.dial(t, srv.URL, s.Code, &director.Message{T: "hello", Name: "Anna", Auth: f.viewer})
	assert.False(t, await(t, viewer, "welcome").Host)

	require.NoError(t, viewer.WriteJSON(director.Message{T: "end"}))
	await(t, viewer, "denied")
	require.NoError(t, host.WriteJSON(director.Message{T: "playback", Playback: &director.Playback{Playing: true, Frame: 3, Speed: 2}}))
	assert.Equal(t, 3.0, await(t, viewer, "playback").Playback.Frame)

	require.NoError(t, host.WriteJSON(director.Message{T: "end"}))
	await(t, viewer, "ended")
	assertClosed(t, viewer)
	assert.Empty(t, f.h.director.List())
}

func TestDirectorSocketStartFrameAndRefusals(t *testing.T) {
	f := newDirectorFixture(t, "public", 0)
	srv := httptest.NewServer(f.server.Mux)
	defer srv.Close()
	hello := &director.Message{T: "hello"}

	w := f.call(http.MethodPost, directorPath, strings.Replace(f.body(), "}", `,"frame":42}`, 1), "")
	var chosen directorHostSession
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &chosen))
	assert.Equal(t, 42.0, await(t, f.dial(t, srv.URL, chosen.Code, hello), "welcome").Playback.Frame)

	s := f.start(t, "")
	assert.Equal(t, http.StatusBadRequest, f.call(http.MethodGet, directorPath+"/"+s.Code+"/ws", "", "").Code, "no upgrade")
	running, err := f.h.director.Get(s.Code)
	require.NoError(t, err)

	late := f.dial(t, srv.URL, s.Code, nil) // connected before the end, introduces itself after it
	for range director.MaxViewers {
		_, err := running.Join("", "", "")
		require.NoError(t, err)
	}
	await(t, f.dial(t, srv.URL, s.Code, hello), "full")
	f.h.director.EndRecording(f.op.ID)
	require.NoError(t, late.WriteJSON(hello))
	await(t, late, "ended")
}

func TestDirectorSocketTimeouts(t *testing.T) {
	t.Run("no introduction", func(t *testing.T) {
		f := newDirectorFixture(t, "public", 0)
		f.h.directorTimes.hello = 20 * time.Millisecond
		srv := httptest.NewServer(f.server.Mux)
		defer srv.Close()
		assertClosed(t, f.dial(t, srv.URL, f.start(t, "").Code, nil))
	})
	t.Run("no answer to pings", func(t *testing.T) {
		f := newDirectorFixture(t, "public", 0)
		f.h.directorTimes.ping = 5 * time.Millisecond
		f.h.directorTimes.read = 300 * time.Millisecond
		srv := httptest.NewServer(f.server.Mux)
		defer srv.Close()
		s := f.start(t, "")
		conn := f.dial(t, srv.URL, s.Code, &director.Message{T: "hello"})
		pings := 0
		conn.SetPingHandler(func(string) error { pings++; return nil })
		assertClosed(t, conn)
		assert.Positive(t, pings)
		running, err := f.h.director.Get(s.Code)
		require.NoError(t, err)
		assert.Eventually(t, func() bool { return running.Viewers() == 0 }, 5*time.Second, time.Millisecond)
	})
}

func TestDirectorDeletedRecordingEndsSession(t *testing.T) {
	f := newDirectorFixture(t, "public", 0)
	f.start(t, "")
	w := f.call(http.MethodDelete, "/ocap/api/v1/operations/"+strconv.FormatInt(f.op.ID, 10), "", f.admin)
	require.Less(t, w.Code, 300, w.Body.String())
	assert.Empty(t, f.h.director.List())
}

func TestDirectorDisabled(t *testing.T) {
	f := newDirectorFixture(t, "public", 0)
	assert.Contains(t, f.call(http.MethodGet, "/ocap/api/v1/customize", "", "").Body.String(), `"directorEnabled":true`)

	server := fuego.NewServer(fuego.WithoutStartupMessages(), fuego.WithoutAutoGroupTags(), fuego.WithSecurity(OpenAPISecuritySchemes))
	NewHandler(server, f.h.repoOperation, nil, nil, Setting{PrefixURL: "/ocap", Data: t.TempDir(), Auth: Auth{Mode: "public"}})
	off := &directorFixture{server: server}
	assert.NotContains(t, off.call(http.MethodGet, "/ocap/api/v1/customize", "", "").Body.String(), "directorEnabled")
	assert.GreaterOrEqual(t, off.call(http.MethodPost, directorPath, f.body(), "").Code, 400)
}

func TestDirectorSettings(t *testing.T) {
	t.Setenv("OCAP_SECRET", "synthetic-producer")
	load := func(t *testing.T) (Setting, error) {
		viper.Reset()
		t.Cleanup(viper.Reset)
		return NewSetting()
	}
	t.Run("defaults", func(t *testing.T) {
		setting, err := load(t)
		require.NoError(t, err)
		assert.Equal(t, Director{Enabled: true, MaxSessions: 50, SessionTimeout: 30 * time.Minute}, setting.Director)
	})
	t.Run("environment", func(t *testing.T) {
		t.Setenv("OCAP_DIRECTOR_ENABLED", "false")
		t.Setenv("OCAP_DIRECTOR_MAXSESSIONS", "0")
		t.Setenv("OCAP_DIRECTOR_SESSIONTIMEOUT", "5m")
		setting, err := load(t)
		require.NoError(t, err)
		assert.Equal(t, Director{SessionTimeout: 5 * time.Minute}, setting.Director)
	})
	for name, value := range map[string]string{"OCAP_DIRECTOR_MAXSESSIONS": "-1", "OCAP_DIRECTOR_SESSIONTIMEOUT": "-1s"} {
		t.Run("negative "+name, func(t *testing.T) {
			t.Setenv(name, value)
			_, err := load(t)
			assert.ErrorContains(t, err, "director")
		})
	}
}
