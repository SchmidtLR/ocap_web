package director

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var testRecording = Recording{ID: 7, MissionName: "Synthetic mission", WorldName: "altis"}

const publicAddr = "203.0.113.1"

// drain returns what the client has received so far.
func drain(t *testing.T, c *Client) (msgs []Message) {
	t.Helper()
	for {
		select {
		case data, ok := <-c.Out:
			if !ok {
				return msgs
			}
			var m Message
			require.NoError(t, json.Unmarshal(data, &m))
			msgs = append(msgs, m)
		default:
			return msgs
		}
	}
}

func types(msgs []Message) string {
	names := make([]string, len(msgs))
	for i, m := range msgs {
		names[i] = m.T
	}
	return strings.Join(names, " ")
}

func create(t *testing.T, m *Manager, addr string) *Session {
	t.Helper()
	s, err := m.Create(testRecording, ModeDirector, 0, addr)
	require.NoError(t, err)
	return s
}

func join(t *testing.T, s *Session, name, token string) *Client {
	t.Helper()
	c, err := s.Join(name, token, "")
	require.NoError(t, err)
	return c
}

// setup starts a session with a host, a viewer and a known timeline.
func setup(t *testing.T) (*Manager, *Session, *Client, *Client) {
	t.Helper()
	m := NewManager(0, 0)
	s := create(t, m, "")
	host := join(t, s, "Lead", s.HostToken)
	viewer := join(t, s, "  Anna   B ", "wrong")
	require.True(t, host.Host)
	require.False(t, viewer.Host)
	require.Equal(t, "Anna B", viewer.Name)
	s.Handle(host, Message{T: "timeline", Timeline: &Timeline{EndFrame: 1000, CaptureDelayMs: 1000}})
	drain(t, host)
	drain(t, viewer)
	return m, s, host, viewer
}

func TestOnlyHostControls(t *testing.T) {
	_, s, host, viewer := setup(t)
	before := s.playback
	for _, msg := range []Message{
		{T: "timeline", Timeline: &Timeline{EndFrame: 1, CaptureDelayMs: 1}},
		{T: "playback", Playback: &Playback{Playing: true, Speed: 60}},
		{T: "camera", Camera: &Camera{1, 1, 1, 1}},
		{T: "view", View: json.RawMessage(`{}`)},
		{T: "kick", ID: host.ID},
		{T: "end"},
		{T: "stroke", Stroke: &Stroke{"a", "#ff0000", []float64{1, 2}}},
		{T: "undo", ID: "a"}, {T: "clear"}, {T: "fade", Fade: 0.5},
	} {
		assert.False(t, s.Handle(viewer, msg), msg.T)
		assert.Equal(t, "denied", types(drain(t, viewer)), msg.T)
	}
	assert.Equal(t, before, s.playback)
	assert.Equal(t, 1000.0, s.timeline.EndFrame)
	assert.Nil(t, s.camera)
	assert.Nil(t, s.view)
	assert.Empty(t, s.strokes)
	assert.Zero(t, s.fade)
	assert.Empty(t, drain(t, host))
}

func TestPlaybackReachesViewersAndLateJoiners(t *testing.T) {
	_, s, host, viewer := setup(t)
	s.Handle(host, Message{T: "playback", Playback: &Playback{Playing: true, Frame: 100, Speed: 20, At: nowMs() - 1000}})
	s.Handle(host, Message{T: "camera", Camera: &Camera{10, 20, 300, 200}})
	s.Handle(host, Message{T: "view", View: json.RawMessage(`{"side":"EAST"}`)})
	assert.Equal(t, "playback camera view", types(drain(t, viewer)))
	assert.Empty(t, drain(t, host), "the host gets no echo")

	welcome := drain(t, join(t, s, "", ""))[0]
	assert.InDelta(t, 120, welcome.Playback.frameAt(welcome.Now, s.timeline), 2)
	assert.Equal(t, Camera{10, 20, 300, 200}, *welcome.Camera)
	assert.JSONEq(t, `{"side":"EAST"}`, string(welcome.View))
	assert.True(t, *welcome.HostOnline)
}

func TestInvalidHostMessages(t *testing.T) {
	_, s, host, viewer := setup(t)
	s.Handle(host, Message{T: "playback", Playback: &Playback{Frame: 1e9, Speed: 1e9, At: 5}})
	assert.Equal(t, 1000.0, s.playback.Frame)
	assert.Equal(t, 60.0, s.playback.Speed)
	assert.InDelta(t, nowMs(), s.playback.At, 1000)
	drain(t, viewer)

	for _, msg := range []Message{
		{T: "timeline"}, {T: "timeline", Timeline: &Timeline{EndFrame: 5}},
		{T: "playback"},
		{T: "camera"}, {T: "camera", Camera: &Camera{W: -1, H: 1}}, {T: "camera", Camera: &Camera{X: 1e9, W: 1, H: 1}},
		{T: "view"}, {T: "view", View: json.RawMessage(`[]`)},
		{T: "view", View: json.RawMessage(`{"x":"` + strings.Repeat("x", maxViewBytes) + `"}`)},
		{T: "kick", ID: host.ID}, {T: "kick", ID: "missing"},
		{T: "unknown"},
	} {
		assert.False(t, s.Handle(host, msg), msg.T)
	}
	assert.Equal(t, 1000.0, s.timeline.CaptureDelayMs)
	assert.Empty(t, drain(t, viewer))
}

func TestFrameAt(t *testing.T) {
	line := &Timeline{EndFrame: 1000, CaptureDelayMs: 1000}
	forward := Playback{Playing: true, Frame: 100, Speed: 20, At: 5000}
	assert.Equal(t, 140.0, forward.frameAt(7000, line))
	assert.Equal(t, 100.0, forward.frameAt(4000, line), "a clock behind the anchor")
	assert.Equal(t, 1000.0, forward.frameAt(1e6, line))
	assert.Equal(t, 100.0, forward.frameAt(7000, nil), "timeline still unknown")
	reverse := forward
	reverse.Reverse = true
	assert.Equal(t, 60.0, reverse.frameAt(7000, line))
	assert.Equal(t, 0.0, reverse.frameAt(1e6, line))
}

func TestPing(t *testing.T) {
	_, s, _, viewer := setup(t)
	s.Handle(viewer, Message{T: "ping", C: 42})
	reply := drain(t, viewer)[0]
	assert.Equal(t, "pong", reply.T)
	assert.Equal(t, 42.0, reply.C)
	assert.InDelta(t, nowMs(), reply.Now, 1000)
}

func TestKickAndEnd(t *testing.T) {
	m, s, host, viewer := setup(t)
	s.Handle(host, Message{T: "kick", ID: viewer.ID})
	assert.Equal(t, "kicked", types(drain(t, viewer)))
	assert.False(t, s.Handle(viewer, Message{T: "ping"}), "a removed client is ignored")
	s.Leave(viewer)
	assert.Equal(t, "people", types(drain(t, host)), "leaving after the kick changes nothing")

	require.True(t, s.Handle(host, Message{T: "end"}))
	m.End(s)
	m.End(s)
	assert.Equal(t, "ended", types(drain(t, host)))
	_, err := m.Get(s.Code)
	assert.ErrorIs(t, err, ErrNotFound)
	_, err = s.Join("x", "", "")
	assert.ErrorIs(t, err, ErrNotFound)
}

func TestManagerListAndEndRecording(t *testing.T) {
	m := NewManager(time.Hour, 0)
	first := create(t, m, "")
	other, err := m.Create(Recording{ID: 8}, ModeDirector, 33, "")
	require.NoError(t, err)
	other.Created = first.Created.Add(time.Second)
	assert.Equal(t, 33.0, other.playback.Frame)
	assert.Equal(t, []*Session{other, first}, m.List())
	found, err := m.Get(strings.ToLower(first.Code))
	require.NoError(t, err)
	assert.Same(t, first, found)

	m.EndRecording(testRecording.ID)
	assert.Equal(t, []*Session{other}, m.List())
}

func TestPausesWhenHostStaysAway(t *testing.T) {
	old := hostGrace
	t.Cleanup(func() { hostGrace = old })
	hostGrace = time.Hour
	_, s, host, viewer := setup(t)
	s.Handle(host, Message{T: "playback", Playback: &Playback{Playing: true, Speed: 10, At: nowMs() - 1000}})
	s.Leave(host)
	require.NotNil(t, s.awayTimer)
	host = join(t, s, "Lead", s.HostToken)
	assert.Nil(t, s.awayTimer)
	s.pauseUnattended() // fires while the host returns
	assert.True(t, s.playback.Playing)

	hostGrace = time.Millisecond
	drain(t, viewer)
	s.Leave(host)
	var got []Message
	require.Eventually(t, func() bool {
		got = append(got, drain(t, viewer)...)
		return len(got) == 2
	}, 5*time.Second, time.Millisecond)
	assert.Equal(t, "people playback", types(got))
	assert.False(t, *got[0].HostOnline)
	assert.False(t, got[1].Playback.Playing)
	assert.Greater(t, got[1].Playback.Frame, 9.0)
}

func TestSlowClientDoesNotBlock(t *testing.T) {
	_, s, host, viewer := setup(t)
	for i := range outBuffer + 10 {
		s.Handle(host, Message{T: "camera", Camera: &Camera{1, 1, float64(i + 1), 1}})
	}
	assert.True(t, viewer.closed)
	assert.False(t, host.closed)
	s.Leave(viewer)
	assert.Zero(t, s.Viewers())
}

func TestViewersCannotLockOutHost(t *testing.T) {
	s := create(t, NewManager(0, 0), "")
	for range maxViewersPerAddr {
		_, err := s.Join("", "", publicAddr)
		require.NoError(t, err)
	}
	_, err := s.Join("", "", publicAddr)
	assert.ErrorIs(t, err, ErrFull)
	for i := s.Viewers(); i < MaxViewers; i++ {
		c := join(t, s, "", "")
		drain(t, c)
	}
	_, err = s.Join("", "", "203.0.113.2")
	assert.ErrorIs(t, err, ErrFull)
	host, err := s.Join("Lead", s.HostToken, publicAddr)
	require.NoError(t, err)
	assert.True(t, host.Host)
}

func TestSessionLimits(t *testing.T) {
	t.Run("in total", func(t *testing.T) {
		m := NewManager(0, 1)
		s := create(t, m, "")
		_, err := m.Create(testRecording, ModeDirector, 0, "")
		assert.ErrorIs(t, err, ErrTooMany)
		m.End(s)
		create(t, m, "")
	})
	t.Run("running per address", func(t *testing.T) {
		m := NewManager(0, 0)
		for range maxSessionsPerAddr {
			create(t, m, publicAddr)
		}
		_, err := m.Create(testRecording, ModeDirector, 0, publicAddr)
		assert.ErrorIs(t, err, ErrTooManyFromAddr)
		create(t, m, "203.0.113.2")
		create(t, m, "")
	})
	t.Run("started per address", func(t *testing.T) {
		m := NewManager(0, 0)
		m.starts["203.0.113.9"] = []time.Time{time.Now().Add(-2 * startWindow)}
		for range maxStartsPerAddr {
			m.End(create(t, m, publicAddr))
		}
		_, err := m.Create(testRecording, ModeDirector, 0, publicAddr)
		assert.ErrorIs(t, err, ErrTooManyStarts)
		assert.NotContains(t, m.starts, "203.0.113.9")
		m.starts[publicAddr][0] = time.Now().Add(-2 * startWindow)
		create(t, m, publicAddr)
	})
}

func TestClosesAbandonedSession(t *testing.T) {
	m := NewManager(time.Hour, 0)
	s := create(t, m, "")
	exists := func() bool { _, err := m.Get(s.Code); return err == nil }

	m.endIdle(s)
	assert.True(t, exists(), "not idle for long enough")
	s.emptySince = time.Now().Add(-2 * time.Hour)
	viewer := join(t, s, "Anna", "")
	m.endIdle(s)
	assert.True(t, exists(), "somebody is watching")
	s.Leave(viewer)
	m.endIdle(s)
	assert.True(t, exists(), "the time starts again when the last one leaves")
	s.emptySince = time.Now().Add(-2 * time.Hour)
	m.endIdle(s)
	assert.False(t, exists())

	short := NewManager(time.Millisecond, 0)
	create(t, short, "")
	assert.Eventually(t, func() bool { return len(short.List()) == 0 }, 5*time.Second, time.Millisecond)
}

func TestPeopleListsHostFirst(t *testing.T) {
	s := create(t, NewManager(0, 0), "")
	anna := join(t, s, "Anna", "")
	ben := join(t, s, strings.Repeat("b", 40), "")
	ben.joined = anna.joined.Add(time.Second)
	host := join(t, s, "Lead", s.HostToken)
	msgs := drain(t, host)
	assert.Equal(t, []Person{host.Person, anna.Person, ben.Person}, msgs[len(msgs)-1].People)
	assert.Len(t, ben.Name, 32)
}

func TestDrawingReachesViewersAndLateJoiners(t *testing.T) {
	_, s, host, viewer := setup(t)
	draw := func(id string, points ...float64) {
		s.Handle(host, Message{T: "stroke", Stroke: &Stroke{id, "#ff0000", points}})
	}
	draw("a", 1, 2)
	draw("a", 3, 4, 5, 6)
	draw("b", 7, 8)
	draw("c", 9, 9)
	s.Handle(host, Message{T: "undo", ID: "c"})
	s.Handle(host, Message{T: "undo", ID: "missing"})
	s.Handle(host, Message{T: "fade", Fade: 5})
	assert.Equal(t, "stroke stroke stroke stroke undo fade", types(drain(t, viewer)))

	welcome := drain(t, join(t, s, "", ""))[0]
	assert.Equal(t, []Stroke{{"a", "#ff0000", []float64{1, 2, 3, 4, 5, 6}}, {"b", "#ff0000", []float64{7, 8}}}, welcome.Strokes)
	assert.Equal(t, maxFade, welcome.Fade)
	assert.Equal(t, 8, s.coords)

	s.Handle(host, Message{T: "clear"})
	assert.Empty(t, s.strokes)
	assert.Zero(t, s.coords)
}

func TestDrawingLimits(t *testing.T) {
	_, s, host, viewer := setup(t)
	for _, k := range []*Stroke{
		nil, {"", "#ff0000", []float64{1, 2}}, {"A!", "#ff0000", []float64{1, 2}}, {"a", "red", []float64{1, 2}},
		{"a", "#ff0000", nil}, {"a", "#ff0000", []float64{1}}, {"a", "#ff0000", []float64{1, math.MaxFloat64}},
	} {
		s.Handle(host, Message{T: "stroke", Stroke: k})
	}
	assert.Empty(t, s.strokes)
	assert.Empty(t, drain(t, viewer))
	for i := range maxStrokes + 10 {
		s.Handle(host, Message{T: "stroke", Stroke: &Stroke{strconv.Itoa(i), "#ff0000", make([]float64, 2)}})
	}
	assert.Len(t, s.strokes, maxStrokes)
	s.Handle(host, Message{T: "stroke", Stroke: &Stroke{"0", "#ff0000", make([]float64, maxCoords)}})
	assert.Equal(t, 2*maxStrokes, s.coords)
}

func TestModeValid(t *testing.T) {
	assert.True(t, ModeDirector.Valid())
	assert.True(t, ModeTogether.Valid())
	assert.False(t, Mode("").Valid())
}

func setupTogether(t *testing.T) (*Session, *Client, *Client) {
	t.Helper()
	s, err := NewManager(0, 0).Create(testRecording, ModeTogether, 0, "")
	require.NoError(t, err)
	creator := join(t, s, "Lead", s.HostToken)
	guest := join(t, s, "Anna", "")
	drain(t, creator)
	drain(t, guest)
	return s, creator, guest
}

func TestTogetherEveryoneControlsPlayback(t *testing.T) {
	s, creator, guest := setupTogether(t)
	assert.Equal(t, 2, s.Viewers())
	s.Handle(guest, Message{T: "timeline", Timeline: &Timeline{EndFrame: 1000, CaptureDelayMs: 1000}})
	s.Handle(guest, Message{T: "timeline", Timeline: &Timeline{EndFrame: 1, CaptureDelayMs: 1}})
	assert.Equal(t, 1000.0, s.timeline.EndFrame, "a guest cannot replace the timeline")
	s.Handle(creator, Message{T: "timeline", Timeline: &Timeline{EndFrame: 900, CaptureDelayMs: 1000}})
	assert.Equal(t, 900.0, s.timeline.EndFrame)

	s.Handle(guest, Message{T: "playback", Playback: &Playback{Playing: true, Frame: 100, Speed: 20, Reverse: true, At: nowMs()}})
	s.Handle(creator, Message{T: "playback", Playback: &Playback{Frame: 50, Speed: 5, At: nowMs()}})
	for _, c := range []*Client{creator, guest} {
		got := drain(t, c)
		require.Equal(t, "playback playback", types(got), "senders get their own commands too")
		assert.Equal(t, []string{guest.ID, creator.ID}, []string{got[0].ID, got[1].ID})
		assert.True(t, got[0].Playback.Reverse)
		assert.Equal(t, 50.0, got[1].Playback.Frame)
	}
	assert.False(t, s.playback.Playing)
}

func TestTogetherHasNoSharedMap(t *testing.T) {
	s, creator, guest := setupTogether(t)
	for _, c := range []*Client{creator, guest} {
		for _, msg := range []Message{
			{T: "camera", Camera: &Camera{1, 1, 1, 1}},
			{T: "view", View: json.RawMessage(`{}`)},
			{T: "stroke", Stroke: &Stroke{"a", "#ff0000", []float64{1, 2}}},
			{T: "undo", ID: "a"}, {T: "clear"}, {T: "fade", Fade: 0.5},
		} {
			s.Handle(c, msg)
			assert.Equal(t, "denied", types(drain(t, c)), msg.T)
		}
	}
	assert.Nil(t, s.camera)
	assert.Nil(t, s.view)
	assert.Empty(t, s.strokes)

	assert.False(t, s.Handle(guest, Message{T: "end"}))
	s.Handle(guest, Message{T: "kick", ID: creator.ID})
	assert.Equal(t, "denied denied", types(drain(t, guest)))
	s.Handle(creator, Message{T: "kick", ID: guest.ID})
	assert.True(t, guest.closed)
	assert.True(t, s.Handle(creator, Message{T: "end"}))
}

func TestTogetherPausesOnlyWhenEmpty(t *testing.T) {
	old := hostGrace
	t.Cleanup(func() { hostGrace = old })
	hostGrace = time.Hour
	s, creator, guest := setupTogether(t)
	s.Handle(guest, Message{T: "playback", Playback: &Playback{Playing: true, Speed: 10, At: nowMs()}})
	s.Leave(creator)
	assert.Nil(t, s.awayTimer, "the others go on without the creator")
	s.Leave(guest)
	require.NotNil(t, s.awayTimer)
	guest = join(t, s, "Anna", "")
	assert.Nil(t, s.awayTimer)
	s.pauseUnattended() // fires while somebody returns
	assert.True(t, s.playback.Playing)

	hostGrace = time.Millisecond
	s.Leave(guest)
	assert.Eventually(t, func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		return !s.playback.Playing
	}, 5*time.Second, time.Millisecond)
}
