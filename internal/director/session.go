// Package director holds the running sessions in which people watch a recording
// together. In Director mode a host controls everything and the others watch, in
// Watch2Gether mode everyone controls the playback. The server is the only
// authority on a session's playback state.
package director

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

var (
	ErrNotFound = errors.New("session not found")
	ErrFull     = errors.New("session is full")
	ErrTooMany  = errors.New("too many sessions are running")
	// ErrTooManyFromAddr is separate from ErrTooMany because the caller can
	// end one of their own sessions.
	ErrTooManyFromAddr = errors.New("too many sessions are running from this address")
	// ErrTooManyStarts limits how fast one address may start sessions.
	ErrTooManyStarts = errors.New("too many sessions were started from this address")
)

const (
	// MaxViewers limits the viewers of a session. The host does not count, or
	// viewers could lock the host out.
	MaxViewers = 200
	// maxViewersPerAddr limits the viewers of a session behind one address.
	maxViewersPerAddr = 20
	// maxSessionsPerAddr limits the running sessions one address started.
	maxSessionsPerAddr = 5
	// maxStartsPerAddr limits the sessions one address starts in startWindow.
	maxStartsPerAddr = 20
	startWindow      = time.Hour
	// clockToleranceMs is how far a host's timestamp may be from the server
	// clock before the time of arrival counts instead.
	clockToleranceMs = 2000
	maxViewBytes     = 4096
	outBuffer        = 256
	// maxStrokes and maxCoords bound a session's drawing, as every new viewer
	// receives all of it. Counterpart: ui/src/pages/director/drawing.ts.
	maxStrokes = 500
	maxCoords  = 80_000
	// maxFade keeps strokes from becoming invisible.
	maxFade  = 0.8
	minSpeed = 0.1
	maxSpeed = 60

	defaultSpeed = 10
)

// Mode sets who controls a session. It is chosen at the start and never changes.
type Mode string

const (
	// ModeDirector lets the host set playback, map and drawing for everyone.
	ModeDirector Mode = "director"
	// ModeTogether lets everyone control the playback and leaves the map to each
	// of them. The host only removes people and ends the session.
	ModeTogether Mode = "together"
)

// Valid reports whether the mode exists.
func (m Mode) Valid() bool { return m == ModeDirector || m == ModeTogether }

// hostGrace is how long playback continues after a connection drops that leaves
// nobody in control.
var hostGrace = 5 * time.Second

// Recording is the stored recording a session plays.
type Recording struct {
	ID          int64  `json:"id"`
	MissionName string `json:"missionName"`
	WorldName   string `json:"worldName"`
}

// Timeline is what turns elapsed time into frames. The host reports it once
// the recording is loaded: reading it on the server would parse the whole
// recording again.
type Timeline struct {
	EndFrame       float64 `json:"endFrame"`
	CaptureDelayMs float64 `json:"captureDelayMs"`
}

func (t Timeline) valid() bool {
	return t.EndFrame >= 0 && t.EndFrame <= math.MaxUint32 && t.CaptureDelayMs > 0 && t.CaptureDelayMs <= math.MaxUint32
}

// Playback is an anchor: Frame was shown at the server time At (ms). While
// playing, the current frame follows from the time elapsed since.
type Playback struct {
	Playing bool    `json:"playing"`
	Frame   float64 `json:"frame"`
	Speed   float64 `json:"speed"`
	Reverse bool    `json:"reverse,omitempty"`
	At      float64 `json:"at"`
}

// frameAt returns the frame shown at the server time now (ms).
func (p Playback) frameAt(now float64, t *Timeline) float64 {
	if t == nil {
		return p.Frame
	}
	f := p.Frame
	if p.Playing {
		steps := math.Max(0, now-p.At) / t.CaptureDelayMs * p.Speed
		if p.Reverse {
			steps = -steps
		}
		f += steps
	}
	return clamp(f, 0, t.EndFrame)
}

// Camera is the map section the host sees, in Arma metres: center, width and
// height. That way it fits every screen size.
type Camera struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	W float64 `json:"w"`
	H float64 `json:"h"`
}

func (c Camera) valid() bool {
	for _, v := range []float64{c.X, c.Y, c.W, c.H} {
		if math.Abs(v) > 1e7 {
			return false
		}
	}
	return c.W > 0 && c.H > 0
}

// Stroke is a drawn line: x and y alternate, in Arma metres.
type Stroke struct {
	ID     string    `json:"id"`
	Color  string    `json:"color"`
	Points []float64 `json:"points"`
}

var (
	strokeID    = regexp.MustCompile(`^[a-z0-9]{1,16}$`)
	strokeColor = regexp.MustCompile(`^#[0-9a-f]{6}$`)
)

func (k Stroke) valid() bool {
	if !strokeID.MatchString(k.ID) || !strokeColor.MatchString(k.Color) || len(k.Points) == 0 || len(k.Points)%2 != 0 {
		return false
	}
	return !slices.ContainsFunc(k.Points, func(v float64) bool { return math.Abs(v) > 1e7 })
}

// Person is an entry of the participant list.
type Person struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Host bool   `json:"host"`
}

// Message is every WebSocket message, in both directions.
// Counterpart: ui/src/pages/director/protocol.ts.
type Message struct {
	T string `json:"t"`

	// hello: Token is the host token, Auth the login token. Browsers cannot
	// set headers on a WebSocket, and a token in the URL would end up in logs.
	Name  string `json:"name,omitempty"`
	Token string `json:"token,omitempty"`
	Auth  string `json:"auth,omitempty"`
	// kick, undo, welcome; the sender of a playback in Watch2Gether mode
	ID string `json:"id,omitempty"`
	// ping, pong
	C   float64 `json:"c,omitempty"`
	Now float64 `json:"now,omitempty"`

	Host       bool            `json:"host,omitempty"`
	HostOnline *bool           `json:"hostOnline,omitempty"`
	Timeline   *Timeline       `json:"timeline,omitempty"`
	Playback   *Playback       `json:"playback,omitempty"`
	Camera     *Camera         `json:"camera,omitempty"`
	View       json.RawMessage `json:"view,omitempty"`
	People     []Person        `json:"people,omitempty"`
	Stroke     *Stroke         `json:"stroke,omitempty"`
	Strokes    []Stroke        `json:"strokes,omitempty"`
	Fade       float64         `json:"fade,omitempty"`
}

// Client is one connection. The transport reads Out until it is closed.
type Client struct {
	Person
	Out    chan []byte
	addr   string
	joined time.Time
	closed bool
}

// Session is a running session.
type Session struct {
	Code      string
	HostToken string
	Recording Recording
	Mode      Mode
	Created   time.Time
	// owner is the address that started it; empty means unknown.
	owner string

	mu       sync.Mutex
	clients  map[string]*Client
	timeline *Timeline
	playback Playback
	camera   *Camera
	view     json.RawMessage
	strokes  []Stroke
	coords   int // length of all strokes[].Points
	fade     float64
	ended    bool
	// awayTimer runs after the last client able to control playback left.
	awayTimer *time.Timer
	// idleTimer runs while nobody is connected; nil without a timeout.
	idleTimer *time.Timer
	idleAfter time.Duration
	// emptySince is when the last client left, while clients is empty.
	emptySince time.Time
}

// Manager owns all sessions.
type Manager struct {
	idleAfter   time.Duration
	maxSessions int

	mu     sync.Mutex
	all    map[string]*Session
	starts map[string][]time.Time
}

// NewManager returns an empty manager. It ends sessions nobody was connected
// to for idleAfter and runs at most maxSessions at once; 0 turns either off.
func NewManager(idleAfter time.Duration, maxSessions int) *Manager {
	return &Manager{idleAfter: idleAfter, maxSessions: maxSessions, all: map[string]*Session{}, starts: map[string][]time.Time{}}
}

func nowMs() float64 { return float64(time.Now().UnixMicro()) / 1000 }

// Create starts a session at frame. addr is who starts it, for the limits per
// address; empty means unknown and not limited.
func (m *Manager) Create(rec Recording, mode Mode, frame float64, addr string) (*Session, error) {
	now := time.Now()
	s := &Session{
		Code: randomCode(), HostToken: randomHex(16), Recording: rec, Mode: mode, Created: now, owner: addr,
		clients: map[string]*Client{}, idleAfter: m.idleAfter, emptySince: now,
		playback: Playback{Speed: defaultSpeed, Frame: math.Max(0, frame), At: nowMs()},
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.allow(addr, now); err != nil {
		return nil, err
	}
	m.all[s.Code] = s
	if m.idleAfter > 0 {
		s.mu.Lock()
		s.idleTimer = time.AfterFunc(m.idleAfter, func() { m.endIdle(s) })
		s.mu.Unlock()
	}
	return s, nil
}

// allow checks the limits and counts the start. Callers hold m.mu.
func (m *Manager) allow(addr string, now time.Time) error {
	if m.maxSessions > 0 && len(m.all) >= m.maxSessions {
		return ErrTooMany
	}
	if addr == "" {
		return nil
	}
	same := 0
	for _, s := range m.all {
		if s.owner == addr {
			same++
		}
	}
	if same >= maxSessionsPerAddr {
		return ErrTooManyFromAddr
	}
	for a, times := range m.starts {
		times = slices.DeleteFunc(times, func(t time.Time) bool { return now.Sub(t) > startWindow })
		if len(times) == 0 {
			delete(m.starts, a)
		} else {
			m.starts[a] = times
		}
	}
	if len(m.starts[addr]) >= maxStartsPerAddr {
		return ErrTooManyStarts
	}
	m.starts[addr] = append(m.starts[addr], now)
	return nil
}

// Get finds a session by its code, in either case.
func (m *Manager) Get(code string) (*Session, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.all[strings.ToUpper(code)]
	if !ok {
		return nil, ErrNotFound
	}
	return s, nil
}

// List returns all sessions, the newest first.
func (m *Manager) List() []*Session {
	m.mu.Lock()
	defer m.mu.Unlock()
	list := make([]*Session, 0, len(m.all))
	for _, s := range m.all {
		list = append(list, s)
	}
	slices.SortFunc(list, func(a, b *Session) int { return b.Created.Compare(a.Created) })
	return list
}

// End ends a session; its link stops working.
func (m *Manager) End(s *Session) {
	m.remove(s)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.end()
}

// EndRecording ends the sessions that play the recording id.
func (m *Manager) EndRecording(id int64) {
	for _, s := range m.List() {
		if s.Recording.ID == id {
			m.End(s)
		}
	}
}

func (m *Manager) remove(s *Session) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.all, s.Code)
}

// endIdle ends a session unless somebody connected in the meantime.
func (m *Manager) endIdle(s *Session) {
	s.mu.Lock()
	// The timer may fire while somebody joins, or after they left again.
	idle := !s.ended && len(s.clients) == 0 && time.Since(s.emptySince) >= s.idleAfter
	if idle {
		s.end()
	}
	s.mu.Unlock()
	if idle {
		m.remove(s)
		slog.Info("director: closed abandoned session", "code", s.Code)
	}
}

// Viewers counts the clients other than the host. In Watch2Gether mode the host
// is one of the participants and counts too.
func (s *Session) Viewers() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, c := range s.clients {
		if !c.Host || s.Mode == ModeTogether {
			n++
		}
	}
	return n
}

// IsHost checks the host token of this session.
func (s *Session) IsHost(token string) bool {
	return subtle.ConstantTimeCompare([]byte(token), []byte(s.HostToken)) == 1
}

// Join adds a connection. Only the host token makes it a host. addr is the
// client's address for the limits; empty means unknown and not limited.
func (s *Session) Join(name, token, addr string) (*Client, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ended {
		return nil, ErrNotFound
	}
	host := s.IsHost(token)
	if !host && s.full(addr) {
		return nil, ErrFull
	}
	c := &Client{
		Person: Person{ID: randomHex(4), Name: cleanName(name), Host: host},
		Out:    make(chan []byte, outBuffer), addr: addr, joined: time.Now(),
	}
	s.clients[c.ID] = c
	if s.idleTimer != nil {
		s.idleTimer.Stop()
	}
	if s.awayTimer != nil && !s.unattended() {
		s.awayTimer.Stop()
		s.awayTimer = nil
	}
	pb, online := s.playback, s.hostOnline()
	s.send(c, Message{
		T: "welcome", ID: c.ID, Host: host, Now: nowMs(), Playback: &pb, Camera: s.camera, View: s.view,
		HostOnline: &online, Strokes: s.strokes, Fade: s.fade,
	})
	s.broadcastPeople()
	return c, nil
}

// Leave removes a connection. When the last client able to control playback
// leaves, it pauses after a short grace period.
func (s *Session) Leave(c *Client) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.clients[c.ID] != c {
		return
	}
	s.drop(c)
	if len(s.clients) == 0 {
		s.emptySince = time.Now()
		if s.idleTimer != nil {
			s.idleTimer.Reset(s.idleAfter)
		}
	}
	s.broadcastPeople()
	if (c.Host || s.Mode == ModeTogether) && s.unattended() {
		s.awayTimer = time.AfterFunc(hostGrace, s.pauseUnattended)
	}
}

func (s *Session) pauseUnattended() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ended || !s.unattended() || !s.playback.Playing {
		return
	}
	now := nowMs()
	s.playback.Frame = s.playback.frameAt(now, s.timeline)
	s.playback.Playing = false
	s.playback.At = now
	pb := s.playback
	s.broadcast(Message{T: "playback", Playback: &pb}, nil)
}

// Handle processes a message and denies what the client may not do. It returns true
// when the host wants to end the session.
func (s *Session) Handle(c *Client, msg Message) (end bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if c.closed {
		return false
	}
	if msg.T == "ping" {
		s.send(c, Message{T: "pong", C: msg.C, Now: nowMs()})
		return false
	}
	if !s.allowed(c, msg.T) {
		s.send(c, Message{T: "denied"})
		return false
	}
	switch msg.T {
	case "timeline":
		// In Watch2Gether mode the host may never come, so anyone can report it,
		// but only the host can replace it.
		if msg.Timeline != nil && msg.Timeline.valid() && (c.Host || s.timeline == nil) {
			s.timeline = msg.Timeline
		}
	case "playback":
		if msg.Playback == nil {
			return false
		}
		now, pb := nowMs(), *msg.Playback
		if math.Abs(pb.At-now) > clockToleranceMs {
			pb.At = now
		}
		pb.Speed = clamp(pb.Speed, minSpeed, maxSpeed)
		pb.Frame = math.Max(0, pb.Frame)
		if s.timeline != nil {
			pb.Frame = math.Min(pb.Frame, s.timeline.EndFrame)
		}
		s.playback = pb
		if s.Mode == ModeTogether {
			// The sender gets it too: when two press at once, everyone sees the
			// same order and ends up with the same state.
			s.broadcast(Message{T: "playback", ID: c.ID, Playback: &pb}, nil)
		} else {
			s.broadcast(Message{T: "playback", Playback: &pb}, c)
		}
	case "camera":
		if msg.Camera == nil || !msg.Camera.valid() {
			return false
		}
		s.camera = msg.Camera
		s.broadcast(Message{T: "camera", Camera: msg.Camera}, c)
	case "view":
		if len(msg.View) == 0 || len(msg.View) > maxViewBytes || msg.View[0] != '{' {
			return false
		}
		s.view = msg.View
		s.broadcast(Message{T: "view", View: msg.View}, c)
	case "stroke":
		if msg.Stroke != nil && msg.Stroke.valid() && s.addStroke(*msg.Stroke) {
			s.broadcast(Message{T: "stroke", Stroke: msg.Stroke}, c)
		}
	case "undo":
		if i := s.strokeIndex(msg.ID); i >= 0 {
			s.coords -= len(s.strokes[i].Points)
			s.strokes = slices.Delete(s.strokes, i, i+1)
			s.broadcast(Message{T: "undo", ID: msg.ID}, c)
		}
	case "clear":
		s.strokes, s.coords = nil, 0
		s.broadcast(Message{T: "clear"}, c)
	case "fade":
		s.fade = clamp(msg.Fade, 0, maxFade)
		s.broadcast(Message{T: "fade", Fade: s.fade}, c)
	case "kick":
		if target := s.clients[msg.ID]; target != nil && !target.Host {
			s.send(target, Message{T: "kicked"})
			s.drop(target)
			s.broadcastPeople()
		}
	case "end":
		return true
	}
	return false
}

// The methods below are called with s.mu held.

func (s *Session) end() {
	if s.ended {
		return
	}
	s.ended = true
	for _, t := range []*time.Timer{s.awayTimer, s.idleTimer} {
		if t != nil {
			t.Stop()
		}
	}
	for _, c := range s.clients {
		s.send(c, Message{T: "ended"})
		s.drop(c)
	}
}

// allowed reports whether c may give this command.
func (s *Session) allowed(c *Client, command string) bool {
	if s.Mode != ModeTogether {
		return c.Host
	}
	switch command {
	case "playback", "timeline":
		return true
	case "kick", "end":
		return c.Host
	}
	return false
}

// unattended reports whether nobody is there to control the playback.
func (s *Session) unattended() bool {
	if s.Mode == ModeTogether {
		return len(s.clients) == 0
	}
	return !s.hostOnline()
}

func (s *Session) strokeIndex(id string) int {
	return slices.IndexFunc(s.strokes, func(k Stroke) bool { return k.ID == id })
}

// addStroke begins a stroke or extends the one with the same ID.
func (s *Session) addStroke(k Stroke) bool {
	i := s.strokeIndex(k.ID)
	if s.coords+len(k.Points) > maxCoords || i < 0 && len(s.strokes) >= maxStrokes {
		return false
	}
	s.coords += len(k.Points)
	if i < 0 {
		s.strokes = append(s.strokes, k)
	} else {
		s.strokes[i].Points = append(s.strokes[i].Points, k.Points...)
	}
	return true
}

func (s *Session) full(addr string) bool {
	all, same := 0, 0
	for _, c := range s.clients {
		if c.Host {
			continue
		}
		all++
		if addr != "" && c.addr == addr {
			same++
		}
	}
	return all >= MaxViewers || same >= maxViewersPerAddr
}

func (s *Session) hostOnline() bool {
	for _, c := range s.clients {
		if c.Host {
			return true
		}
	}
	return false
}

func (s *Session) drop(c *Client) {
	delete(s.clients, c.ID)
	if !c.closed {
		c.closed = true
		close(c.Out)
	}
}

func (s *Session) broadcastPeople() {
	list := make([]*Client, 0, len(s.clients))
	for _, c := range s.clients {
		list = append(list, c)
	}
	slices.SortFunc(list, func(a, b *Client) int {
		if a.Host != b.Host {
			if a.Host {
				return -1
			}
			return 1
		}
		return a.joined.Compare(b.joined)
	})
	people := make([]Person, len(list))
	for i, c := range list {
		people[i] = c.Person
	}
	online := s.hostOnline()
	s.broadcast(Message{T: "people", People: people, HostOnline: &online}, nil)
}

func (s *Session) broadcast(msg Message, except *Client) {
	data, _ := json.Marshal(msg)
	for _, c := range s.clients {
		if c != except {
			s.push(c, data)
		}
	}
}

func (s *Session) send(c *Client, msg Message) {
	data, _ := json.Marshal(msg)
	s.push(c, data)
}

// push never blocks: a client that cannot keep up is disconnected and
// reconnects, instead of holding up everyone else.
func (s *Session) push(c *Client, data []byte) {
	if c.closed {
		return
	}
	select {
	case c.Out <- data:
	default:
		c.closed = true
		close(c.Out)
	}
}

func clamp(v, low, high float64) float64 { return math.Max(low, math.Min(high, v)) }

func cleanName(name string) string {
	name = strings.Join(strings.Fields(name), " ")
	if r := []rune(name); len(r) > 32 {
		name = string(r[:32])
	}
	return name
}

// randomCode avoids characters that are easily confused (0/O, 1/I/L).
func randomCode() string {
	const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
	b := make([]byte, 0, 8)
	buf := make([]byte, 1)
	for len(b) < cap(b) {
		_, _ = rand.Read(buf)
		if int(buf[0]) < 256-256%len(alphabet) { // keeps every character equally likely
			b = append(b, alphabet[int(buf[0])%len(alphabet)])
		}
	}
	return string(b)
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
