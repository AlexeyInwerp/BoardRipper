package mcpserver

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"boardripper/pdfindex"

	"github.com/coder/websocket"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// --- secret ---

func TestEnsureSecret_GeneratesPersistsRotates(t *testing.T) {
	dir := t.TempDir()
	s1, err := EnsureSecret(dir)
	if err != nil || len(s1) < 32 {
		t.Fatalf("EnsureSecret: %v len=%d", err, len(s1))
	}
	s2, _ := EnsureSecret(dir)
	if s1 != s2 {
		t.Fatalf("non-idempotent: %q != %q", s1, s2)
	}
	s3, _ := RotateSecret(dir)
	if s3 == s1 {
		t.Fatalf("rotate did not change secret")
	}
}

// --- state ---

type fakeConfig struct{ m map[string]string }

func (f *fakeConfig) GetConfig(k string) (string, error) { return f.m[k], nil }

func TestState_Flags(t *testing.T) {
	if NewState(&fakeConfig{m: map[string]string{}}).Enabled() {
		t.Fatal("should default off")
	}
	st := NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1", "mcp_drive_ui": "true"}})
	if !st.Enabled() || !st.DriveUI() {
		t.Fatal("flags not read")
	}
}

// --- gate ---

func okHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) })
}

func TestGate(t *testing.T) {
	const sec = "secret123secret123secret123secret1"
	cases := []struct {
		name    string
		enabled bool
		token   string
		want    int
	}{
		{"disabled-404", false, sec, 404},
		{"bad-token-401", true, "wrong", 401},
		{"good-token-200", true, sec, 200},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			m := map[string]string{}
			if c.enabled {
				m["mcp_enabled"] = "1"
			}
			h := Gate(NewState(&fakeConfig{m: m}), sec, okHandler())
			rec := httptest.NewRecorder()
			req := httptest.NewRequest("POST", "/api/mcp", nil)
			req.Header.Set("Authorization", "Bearer "+c.token)
			h.ServeHTTP(rec, req)
			if rec.Code != c.want {
				t.Fatalf("code=%d want=%d", rec.Code, c.want)
			}
		})
	}
}

// --- bridge correlation ---

func TestBridge_RequestResponseCorrelation(t *testing.T) {
	b := NewBridge()
	sess := b.register("s1", json.RawMessage(`{"name":"DemoBoard"}`), "", "")
	defer b.unregister("s1")

	go func() {
		f := <-sess.outbound
		_ = b.deliver(bridgeReply{ID: f.ID, OK: true, Result: json.RawMessage(`{"nets":3}`)})
	}()

	res, err := b.Request(context.Background(), "", Scope{}, "list_nets", map[string]any{}, 2*time.Second)
	if err != nil {
		t.Fatalf("Request: %v", err)
	}
	if string(res) != `{"nets":3}` {
		t.Fatalf("result=%s", res)
	}
}

func TestBridge_Timeout(t *testing.T) {
	b := NewBridge()
	b.register("s1", json.RawMessage(`{}`), "", "")
	defer b.unregister("s1")
	if _, err := b.Request(context.Background(), "", Scope{}, "list_nets", nil, 80*time.Millisecond); err == nil {
		t.Fatal("expected timeout")
	}
}

func TestBridge_NoSession(t *testing.T) {
	b := NewBridge()
	if _, err := b.Request(context.Background(), "", Scope{}, "list_nets", nil, time.Second); err == nil {
		t.Fatal("expected no-session error")
	}
}

func TestBridge_PicksMostRecentlyFocused(t *testing.T) {
	b := NewBridge()
	b.register("a", json.RawMessage(`{"name":"A"}`), "", "")
	time.Sleep(2 * time.Millisecond)
	b.register("b", json.RawMessage(`{"name":"B"}`), "", "")
	// Use an explicit future focus timestamp: Windows clock granularity can
	// make rapid register/touchFocus calls compare equal.
	b.mu.Lock()
	b.sessions["a"].focusedAt = time.Now().Add(time.Second)
	b.mu.Unlock()
	if got, err := b.pick("", Scope{}); err != nil || got.id != "a" {
		t.Fatalf("pick = %v, want a", got)
	}
	if got, err := b.pick("b", Scope{}); err != nil || got.id != "b" {
		t.Fatalf("explicit pick failed")
	}
}

// --- in-memory MCP client smoke test (ping + pdf_search + drive gate) ---

type fakePDF struct{ hits []pdfindex.SearchHit }

func (f *fakePDF) SearchPages(_ context.Context, q string, r []int64, l int) ([]pdfindex.SearchHit, error) {
	return f.hits, nil
}

func connectClient(t *testing.T, deps *Deps) *mcp.ClientSession {
	t.Helper()
	srv := New(deps)
	ct, st := mcp.NewInMemoryTransports()
	if _, err := srv.mcp.Connect(context.Background(), st, nil); err != nil {
		t.Fatalf("server connect: %v", err)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	sess, err := client.Connect(context.Background(), ct, nil)
	if err != nil {
		t.Fatalf("client connect: %v", err)
	}
	return sess
}

func TestServer_PingAndPdfSearch(t *testing.T) {
	deps := &Deps{
		State:  NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}),
		Bridge: NewBridge(),
		PDF:    &fakePDF{hits: []pdfindex.SearchHit{{FileID: 7, PageNum: 3, Snippet: "AOZ5332"}}},
	}
	sess := connectClient(t, deps)
	defer sess.Close()

	ping, err := sess.CallTool(context.Background(), &mcp.CallToolParams{Name: "ping"})
	if err != nil || ping.IsError {
		t.Fatalf("ping: err=%v isErr=%v", err, ping.IsError)
	}

	res, err := sess.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "pdf_search",
		Arguments: map[string]any{"query": "AOZ5332"},
	})
	if err != nil || res.IsError {
		t.Fatalf("pdf_search: err=%v isErr=%v", err, res.IsError)
	}
	js, _ := json.Marshal(res.StructuredContent)
	if !contains(string(js), "AOZ5332") {
		t.Fatalf("pdf_search result missing snippet: %s", js)
	}
}

func TestServer_DriveGateBlocksWhenOff(t *testing.T) {
	deps := &Deps{
		State:  NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}), // drive off
		Bridge: NewBridge(),
	}
	sess := connectClient(t, deps)
	defer sess.Close()

	res, err := sess.CallTool(context.Background(), &mcp.CallToolParams{
		Name:      "highlight_net",
		Arguments: map[string]any{"net": "GND"},
	})
	if err != nil {
		t.Fatalf("call err: %v", err)
	}
	if !res.IsError {
		t.Fatal("expected drive-UI to be refused when toggle off")
	}
}

func TestServer_ListToolsIncludesLive(t *testing.T) {
	deps := &Deps{State: NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}), Bridge: NewBridge()}
	sess := connectClient(t, deps)
	defer sess.Close()
	lt, err := sess.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatalf("ListTools: %v", err)
	}
	want := map[string]bool{"ping": false, "board_active": false, "net_neighbors": false, "highlight_net": false, "selected_part": false, "board_tabs": false, "switch_tab": false, "open_file": false}
	for _, tool := range lt.Tools {
		if _, ok := want[tool.Name]; ok {
			want[tool.Name] = true
		}
	}
	for name, found := range want {
		if !found {
			t.Fatalf("tool %q not advertised", name)
		}
	}
}

func TestServer_SelfTestAndActivity(t *testing.T) {
	deps := &Deps{State: NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}), Bridge: NewBridge()}
	srv := New(deps)
	tools, err := srv.SelfTest(context.Background())
	if err != nil {
		t.Fatalf("SelfTest: %v", err)
	}
	if len(tools) < 10 {
		t.Fatalf("expected many tools, got %d", len(tools))
	}

	// Activity starts empty, records after a call.
	if srv.Activity().TotalCalls != 0 {
		t.Fatalf("expected 0 calls initially")
	}
	sess := connectClient(t, deps) // separate server instance
	defer sess.Close()
	// Drive activity on THIS srv via its own in-memory client.
	ct, st := mcp.NewInMemoryTransports()
	srv.mcp.Connect(context.Background(), st, nil)
	c := mcp.NewClient(&mcp.Implementation{Name: "a", Version: "1"}, nil)
	cs, _ := c.Connect(context.Background(), ct, nil)
	defer cs.Close()
	if _, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "ping"}); err != nil {
		t.Fatalf("ping: %v", err)
	}
	snap := srv.Activity()
	if snap.TotalCalls < 1 || snap.LastTool != "ping" {
		t.Fatalf("activity not recorded: %+v", snap)
	}
}

// --- measurement tool schema assertions ---

func TestRequestMeasurementDescription(t *testing.T) {
	deps := &Deps{State: NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}), Bridge: NewBridge()}
	sess := connectClient(t, deps)
	defer sess.Close()

	lt, err := sess.ListTools(context.Background(), nil)
	if err != nil {
		t.Fatalf("ListTools: %v", err)
	}

	var rmDesc string
	var gmSchema any
	for _, tool := range lt.Tools {
		switch tool.Name {
		case "request_measurement":
			rmDesc = tool.Description
		case "get_measurements":
			gmSchema = tool.InputSchema
		}
	}

	if rmDesc == "" {
		t.Fatal("request_measurement tool not found")
	}
	if !contains(rmDesc, "relay") {
		t.Errorf("request_measurement description should mention 'relay', got: %s", rmDesc)
	}

	if gmSchema == nil {
		t.Fatal("get_measurements tool not found")
	}
	// InputSchema comes back as map[string]any from the client.
	schemaBytes, err := json.Marshal(gmSchema)
	if err != nil {
		t.Fatalf("marshal schema: %v", err)
	}
	if !contains(string(schemaBytes), `"source"`) {
		t.Errorf("get_measurements schema should have a 'source' arg, got: %s", schemaBytes)
	}
}

// TestServerInstructions verifies that the package const is non-trivial and
// that it is wired into the MCP server so the initialize response carries it.
func TestServerInstructions(t *testing.T) {
	// Assert the const itself covers the worklist workflow.
	if boardripperInstructions == "" {
		t.Fatal("boardripperInstructions is empty")
	}
	if !contains(boardripperInstructions, "worklist") {
		t.Error("boardripperInstructions should mention 'worklist'")
	}
	if !contains(boardripperInstructions, "request_measurement") {
		t.Error("boardripperInstructions should mention 'request_measurement'")
	}

	// Assert the instructions are wired into the server via a real in-memory
	// connection: the initialize response carries ServerInfo.Instructions.
	deps := &Deps{
		State:  NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}),
		Bridge: NewBridge(),
	}
	srv := New(deps)
	ct, st := mcp.NewInMemoryTransports()
	if _, err := srv.mcp.Connect(context.Background(), st, nil); err != nil {
		t.Fatalf("server connect: %v", err)
	}
	clientImpl := &mcp.Implementation{Name: "instructions-test", Version: "1"}
	client := mcp.NewClient(clientImpl, nil)
	cs, err := client.Connect(context.Background(), ct, nil)
	if err != nil {
		t.Fatalf("client connect: %v", err)
	}
	defer cs.Close()

	// InitializeResult() carries the instructions the server advertised during
	// the MCP initialize handshake.
	initResult := cs.InitializeResult()
	if initResult == nil || initResult.Instructions == "" {
		t.Fatalf("InitializeResult().Instructions is empty — instructions not wired; result=%v", initResult)
	}
	if !contains(initResult.Instructions, "worklist") {
		t.Errorf("server instructions missing 'worklist': %s", initResult.Instructions)
	}
	if !contains(initResult.Instructions, "request_measurement") {
		t.Errorf("server instructions missing 'request_measurement': %s", initResult.Instructions)
	}
}

// --- binaryResult ---

func TestBinaryResult_ImageRoundTrips(t *testing.T) {
	res := binaryResult("image/png", []byte{0x89, 'P', 'N', 'G'}, map[string]any{"w": 4, "h": 2})
	if res.IsError || len(res.Content) != 2 {
		t.Fatalf("want image + metadata text, got err=%v n=%d", res.IsError, len(res.Content))
	}
	if txt, ok := res.Content[1].(*mcp.TextContent); !ok || !contains(txt.Text, `"w":4`) {
		t.Fatalf("content[1] should carry the metadata as text, got %T", res.Content[1])
	}
	img, ok := res.Content[0].(*mcp.ImageContent)
	if !ok {
		t.Fatalf("content[0] is %T, want *mcp.ImageContent", res.Content[0])
	}
	if img.MIMEType != "image/png" || len(img.Data) != 4 {
		t.Fatalf("bad image content: mime=%q len=%d", img.MIMEType, len(img.Data))
	}
	if res.StructuredContent == nil {
		t.Fatal("StructuredContent must carry the metadata map")
	}
}

func TestBinaryResult_BlobForNonImage(t *testing.T) {
	res := binaryResult("application/pdf", []byte("%PDF-1.7"), map[string]any{"size": 8})
	er, ok := res.Content[0].(*mcp.EmbeddedResource)
	if !ok || er.Resource == nil || er.Resource.MIMEType != "application/pdf" {
		t.Fatalf("want application/pdf EmbeddedResource, got %T", res.Content[0])
	}
	if len(er.Resource.Blob) != 8 {
		t.Fatalf("blob len=%d want 8", len(er.Resource.Blob))
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

// --- file_download ---

func callToolRaw(t *testing.T, srv *Server, name string, args map[string]any) *mcp.CallToolResult {
	t.Helper()
	ctx := context.Background()
	ct, st := mcp.NewInMemoryTransports()
	ss, err := srv.mcp.Connect(ctx, st, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ss.Close()
	cl := mcp.NewClient(&mcp.Implementation{Name: "t", Version: "1"}, nil)
	cs, err := cl.Connect(ctx, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()
	res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func callToolStructured(t *testing.T, srv *Server, name string, args map[string]any) map[string]any {
	t.Helper()
	res := callToolRaw(t, srv, name, args)
	if res.IsError {
		t.Fatalf("tool %s errored: %v", name, res.Content)
	}
	b, _ := json.Marshal(res.StructuredContent)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	return m
}

func TestFileDownload(t *testing.T) {
	deps := &Deps{
		State: NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}),
		FileBytes: func(_ context.Context, id int64) ([]byte, string, string, error) {
			if id == 7 {
				return []byte("%PDF-1.7 body"), "sch.pdf", "application/pdf", nil
			}
			return nil, "", "", fmt.Errorf("not found: %d", id)
		},
	}
	srv := New(deps)
	out := callToolStructured(t, srv, "file_download", map[string]any{"id": 7})
	if out["filename"] != "sch.pdf" || out["mime"] != "application/pdf" {
		t.Fatalf("bad meta: %v", out)
	}
	// missing id -> tool error
	res := callToolRaw(t, srv, "file_download", map[string]any{"id": 999})
	if !res.IsError {
		t.Fatal("missing file should be a tool error")
	}
}

func TestFileDownload_CapExceeded(t *testing.T) {
	deps := &Deps{
		State: NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}),
		FileBytes: func(_ context.Context, id int64) ([]byte, string, string, error) {
			return make([]byte, MaxDownloadBytes+1), "big.pdf", "application/pdf", nil
		},
	}
	srv := New(deps)
	res := callToolRaw(t, srv, "file_download", map[string]any{"id": 1})
	if !res.IsError {
		t.Fatal("oversized file must be a tool error, not a payload")
	}
}

// --- pdf_search file scoping ---

func TestPdfSearch_FileScope(t *testing.T) {
	var gotRestrict []int64
	deps := &Deps{
		State: NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}),
		PDF: &fakePDFRec{fn: func(q string, r []int64, l int) ([]pdfindex.SearchHit, error) {
			gotRestrict = r
			return []pdfindex.SearchHit{{FileID: 5, PageNum: 1, Snippet: "hit"}}, nil
		}},
	}
	srv := New(deps)
	_ = callToolStructured(t, srv, "pdf_search", map[string]any{"query": "x", "file_id": 5})
	if len(gotRestrict) != 1 || gotRestrict[0] != 5 {
		t.Fatalf("file_id not forwarded as restrictTo: %v", gotRestrict)
	}
}

type fakePDFRec struct {
	fn func(string, []int64, int) ([]pdfindex.SearchHit, error)
}

func (f *fakePDFRec) SearchPages(_ context.Context, q string, r []int64, l int) ([]pdfindex.SearchHit, error) {
	return f.fn(q, r, l)
}

// --- decodeBinaryReply (pdf_download / liveBinaryTool) ---

func TestDecodeBinaryReply(t *testing.T) {
	raw := json.RawMessage(`{"base64":"JVBERg==","mime":"application/pdf","name":"a.pdf","size":4}`)
	mime, data, meta, err := decodeBinaryReply(raw)
	if err != nil {
		t.Fatalf("decodeBinaryReply: %v", err)
	}
	if mime != "application/pdf" {
		t.Fatalf("mime=%q want application/pdf", mime)
	}
	if string(data) != "%PDF" {
		t.Fatalf("data=%q want %%PDF", data)
	}
	if meta["name"] != "a.pdf" {
		t.Fatalf("meta[name]=%v want a.pdf", meta["name"])
	}
	if _, ok := meta["base64"]; ok {
		t.Fatalf("meta must not carry the base64 payload: %v", meta)
	}
}

func TestDecodeBinaryReply_BadBase64(t *testing.T) {
	raw := json.RawMessage(`{"base64":"not-valid-base64!!","mime":"application/pdf"}`)
	if _, _, _, err := decodeBinaryReply(raw); err == nil {
		t.Fatal("expected error for invalid base64")
	}
}

func TestDecodeBinaryReply_DefaultMime(t *testing.T) {
	raw := json.RawMessage(`{"base64":"` + base64.StdEncoding.EncodeToString([]byte("x")) + `"}`)
	mime, _, _, err := decodeBinaryReply(raw)
	if err != nil {
		t.Fatalf("decodeBinaryReply: %v", err)
	}
	if mime != "application/octet-stream" {
		t.Fatalf("mime=%q want application/octet-stream default", mime)
	}
}

// --- bridge WS read limit (binary tool replies) ---

// TestBridge_LargeMessageRoundTrips proves a >32 KiB browser->backend frame
// survives ServeWS. Binary tool replies (pdf_download's base64 body,
// pdf_page_image / board_snapshot PNGs) are routed to the backend as a single
// board_changed-shaped WS text frame far larger than coder/websocket's 32 KiB
// default per-message read limit. Without bridge_ws.go's SetReadLimit call,
// c.Read() errors on the oversized frame, the reader loop returns, and the
// session tears down before the large board payload is ever stored — this
// test fails (RED) if that SetReadLimit(...) line is removed, and passes
// (GREEN) with it in place.
func TestBridge_LargeMessageRoundTrips(t *testing.T) {
	bridge := NewBridge()
	st := NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}})
	const secret = "secret123secret123secret123secret1" // 35 chars, matches TestGate's convention

	srv := httptest.NewServer(bridge.ServeWS(st, secret))
	defer srv.Close()

	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	c, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.CloseNow()

	// hello: small, authenticates + registers the session.
	hello := map[string]any{"type": "hello", "session": "s1", "secret": secret, "board": map[string]any{}}
	helloBytes, _ := json.Marshal(hello)
	if err := c.Write(ctx, websocket.MessageText, helloBytes); err != nil {
		t.Fatalf("write hello: %v", err)
	}

	// board_changed: LARGE (~1 MiB) board payload, well over the 32 KiB
	// default read limit that would otherwise close the connection.
	const bigLen = 1_000_000
	big := strings.Repeat("x", bigLen)
	boardChanged := map[string]any{
		"type":    "board_changed",
		"session": "s1",
		"board":   map[string]any{"name": "BigBoard", "blob": big},
	}
	bcBytes, err := json.Marshal(boardChanged)
	if err != nil {
		t.Fatalf("marshal board_changed: %v", err)
	}
	if len(bcBytes) <= 32768 {
		t.Fatalf("test payload not actually oversized: %d bytes", len(bcBytes))
	}
	if err := c.Write(ctx, websocket.MessageText, bcBytes); err != nil {
		t.Fatalf("write board_changed: %v", err)
	}

	// Poll bridge.Sessions() until the registered session reflects the large
	// board payload, or time out.
	deadline := time.Now().Add(2 * time.Second)
	var lastLen int
	for time.Now().Before(deadline) {
		for _, raw := range bridge.Sessions(Scope{}) {
			lastLen = len(raw.Board)
			if lastLen >= bigLen {
				return // GREEN: large message round-tripped.
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("board_changed large payload never observed in bridge.Sessions() (last seen len=%d, want >= %d) — "+
		"the oversized frame likely tore down the reader loop before SetReadLimit was applied", lastLen, bigLen)
}

// --- persona ---

// TestServerInstructions_Persona verifies the technician+educator persona is
// wired into the real MCP initialize response (prepended, not replacing the
// existing boardripperInstructions), via a real in-memory client connection —
// mcp.Server has no Instructions() getter (unexported field set via
// ServerOptions), so this mirrors the connection pattern TestServerInstructions
// above uses to read the wired value back out.
func TestServerInstructions_Persona(t *testing.T) {
	deps := &Deps{
		State:  NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}}),
		Bridge: NewBridge(),
	}
	srv := New(deps)
	ct, st := mcp.NewInMemoryTransports()
	if _, err := srv.mcp.Connect(context.Background(), st, nil); err != nil {
		t.Fatalf("server connect: %v", err)
	}
	client := mcp.NewClient(&mcp.Implementation{Name: "persona-test", Version: "1"}, nil)
	cs, err := client.Connect(context.Background(), ct, nil)
	if err != nil {
		t.Fatalf("client connect: %v", err)
	}
	defer cs.Close()

	got := cs.InitializeResult().Instructions
	for _, want := range []string{
		"electronics repair technician",
		"Never guess",
		"unlabeled",
		"Teach as you fix",
		"continuity mode for continuity only",
	} {
		if !strings.Contains(got, want) {
			t.Fatalf("Instructions missing %q", want)
		}
	}
	// The existing worklist orientation must still be present (prepend, not replace).
	if !strings.Contains(got, "worklist") {
		t.Fatal("existing boardripperInstructions was dropped")
	}
}

// --- prompts ---

func TestPrompts_ListAndGet(t *testing.T) {
	deps := &Deps{State: NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}})}
	srv := New(deps)
	ctx := context.Background()
	ct, st := mcp.NewInMemoryTransports()
	ss, err := srv.mcp.Connect(ctx, st, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ss.Close()
	cl := mcp.NewClient(&mcp.Implementation{Name: "t", Version: "1"}, nil)
	cs, err := cl.Connect(ctx, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()

	lp, err := cs.ListPrompts(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, p := range lp.Prompts {
		names[p.Name] = true
	}
	for _, want := range []string{"understand_circuit", "diagnose", "explain"} {
		if !names[want] {
			t.Fatalf("prompts/list missing %q", want)
		}
	}

	// get with an argument -> the arg is interpolated into the message text.
	gp, err := cs.GetPrompt(ctx, &mcp.GetPromptParams{Name: "understand_circuit", Arguments: map[string]string{"focus": "PP3V3_G3H"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(gp.Messages) == 0 {
		t.Fatal("no messages")
	}
	txt, ok := gp.Messages[0].Content.(*mcp.TextContent)
	if !ok {
		t.Fatalf("message content is %T, want *TextContent", gp.Messages[0].Content)
	}
	if !strings.Contains(txt.Text, "PP3V3_G3H") {
		t.Fatalf("focus arg not interpolated: %s", txt.Text)
	}
	if gp.Messages[0].Role != "user" {
		t.Fatalf("role = %q, want user", gp.Messages[0].Role)
	}
	// get with NO argument still returns a valid message (optional arg).
	gp2, err := cs.GetPrompt(ctx, &mcp.GetPromptParams{Name: "diagnose"})
	if err != nil {
		t.Fatal(err)
	}
	if len(gp2.Messages) == 0 {
		t.Fatal("diagnose returned no messages without arg")
	}
}

// TestKBReferencedInPersonaAndPrompts verifies Phase 3 wired kb_search back
// into the persona and prompt bodies (Phase 2 intentionally omitted it).
func TestKBReferencedInPersonaAndPrompts(t *testing.T) {
	if !strings.Contains(technicianPersona, "kb_search") {
		t.Fatal("persona should reference kb_search now that Phase 3 landed")
	}
	if !strings.Contains(understandCircuitBody(""), "kb_search") {
		t.Fatal("understand_circuit should reference kb_search")
	}
}

func TestKBResources(t *testing.T) {
	deps := &Deps{State: NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}})}
	srv := New(deps)
	ctx := context.Background()
	ct, st := mcp.NewInMemoryTransports()
	ss, err := srv.mcp.Connect(ctx, st, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ss.Close()
	cl := mcp.NewClient(&mcp.Implementation{Name: "t", Version: "1"}, nil)
	cs, err := cl.Connect(ctx, ct, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()

	lr, err := cs.ListResources(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	var uri string
	for _, r := range lr.Resources {
		if r.URI == "boardripper://kb/diode-mode-usage" {
			uri = r.URI
		}
	}
	if uri == "" {
		t.Fatal("kb resource diode-mode-usage not listed")
	}

	rr, err := cs.ReadResource(ctx, &mcp.ReadResourceParams{URI: uri})
	if err != nil {
		t.Fatal(err)
	}
	if len(rr.Contents) == 0 || rr.Contents[0].MIMEType != "text/markdown" {
		t.Fatalf("bad resource contents: %+v", rr.Contents)
	}
	// Case-insensitive: the committed diode-mode-usage.md chunk (Task 1) reads
	// "DATA lines" (capitalized), not lowercase "data line" as in the brief's
	// literal test text — match case-insensitively rather than edit shipped KB
	// prose. Still discriminates the loop-capture bug: the alphabetically-last
	// chunk (short-to-ground-localize) contains neither "data line" nor "DATA
	// lines", so returning the wrong (last) chunk's body would still fail this.
	if !strings.Contains(strings.ToLower(rr.Contents[0].Text), "data line") {
		t.Fatalf("resource body not returned: %s", rr.Contents[0].Text)
	}
}

func TestKBSearchTool(t *testing.T) {
	deps := &Deps{State: NewState(&fakeConfig{m: map[string]string{"mcp_enabled": "1"}})}
	srv := New(deps)
	out := callToolStructured(t, srv, "kb_search", map[string]any{"query": "continuity mode beep", "k": 3})
	hits, ok := out["hits"].([]any)
	if !ok || len(hits) == 0 {
		t.Fatalf("no hits: %v", out)
	}
	first := hits[0].(map[string]any)
	if first["id"] != "measurement-safety" {
		t.Fatalf("top hit = %v, want measurement-safety", first["id"])
	}
	if _, ok := first["snippet"].(string); !ok {
		t.Fatalf("hit missing snippet: %v", first)
	}
}
