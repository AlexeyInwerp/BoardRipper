package databank

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"boardripper/boarddb"
)

// TestResolveMeasure runs the scanner's metadata resolver over a list of real
// library paths and writes what it decided for each, so two resolver or
// database states can be compared file by file. It reads nothing but the
// paths. Opt-in:
//
//	BR_RESOLVE_MEASURE=<paths>  one path per line, or the JSON lines of
//	                            GET /api/databank/files/stream
//	BR_RESOLVE_DB=<boards.db>   the reference database to resolve against
//	BR_RESOLVE_OUT=<out.tsv>    path, manufacturer, model, board number, status
func TestResolveMeasure(t *testing.T) {
	in := os.Getenv("BR_RESOLVE_MEASURE")
	if in == "" {
		t.Skip("set BR_RESOLVE_MEASURE to a list of library paths")
	}
	bdb := boarddb.Open(os.Getenv("BR_RESOLVE_DB"))
	if bdb == nil {
		t.Fatalf("BR_RESOLVE_DB does not open: %q", os.Getenv("BR_RESOLVE_DB"))
	}
	defer bdb.Close()

	f, err := os.Open(in)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	out := os.Stdout
	if p := os.Getenv("BR_RESOLVE_OUT"); p != "" {
		if out, err = os.Create(p); err != nil {
			t.Fatal(err)
		}
		defer out.Close()
	}
	w := bufio.NewWriter(out)
	defer w.Flush()

	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	n := 0
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		path := line
		if strings.HasPrefix(line, "{") {
			var row struct {
				Type string `json:"type"`
				Path string `json:"path"`
			}
			if json.Unmarshal([]byte(line), &row) != nil || row.Path == "" {
				continue
			}
			path = row.Path
		}
		m := ExtractMetadataWithBoardDB(path, bdb)
		fmt.Fprintf(w, "%s\t%s\t%s\t%s\t%s\n", path, m.Manufacturer, m.Model, m.BoardNumber, m.ResolutionStatus)
		n++
	}
	t.Logf("resolved %d paths", n)
}
