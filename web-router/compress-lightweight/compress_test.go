package compress_lightweight

import (
	"compress/gzip"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

func TestConfig(t *testing.T) {
	for _, level := range []int{-3, -2, -1, 0, 1, 9, 10} {
		_, err := New(context.Background(), nil, &Config{Level: level}, "test")
		if (err != nil) != (level < -2 || level > 9) {
			t.Errorf("level %d: %v", level, err)
		}
	}
	if _, err := New(context.Background(), nil, &Config{MinResponseBodyBytes: -1}, "test"); err == nil {
		t.Error("accepted negative size")
	}
}

func TestResponses(t *testing.T) {
	cfg := CreateConfig()
	cfg.ExcludedContentTypes = []string{"video/*", "image/png"}
	for _, tc := range []struct {
		name, accept string
		size         int
		compress     bool
	}{
		{"threshold", "gzip", 1024, true},
		{"small", "gzip", 1023, false},
		{"wildcard", "br, *;q=0.5", 5000, true},
		{"refused", "*, gzip;q=0", 5000, false},
		{"unsupported", "br, zstd", 5000, false},
		{"absent", "", 5000, false},
		{"known", "br, GZip", 5000, true},
		{"video", "gzip", 5000, false},
		{"png", "gzip", 5000, false},
		{"preencoded", "gzip", 5000, false},
		{"no-transform", "gzip", 5000, false},
		{"stream", "gzip", 5000, false},
		{"early-flush", "gzip", 5000, false},
		{"range", "gzip", 5000, false},
		{"partial", "gzip", 5000, false},
		{"empty", "gzip", 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := strings.Repeat("x", tc.size)
			backend := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				h := w.Header()
				h.Set("ETag", `"original"`)
				switch tc.name {
				case "known":
					h.Set("Content-Length", strconv.Itoa(len(body)))
				case "video":
					h.Set("Content-Type", "Video/mp4; charset=binary")
				case "png":
					h.Set("Content-Type", "image/png")
				case "preencoded":
					h.Set("Content-Encoding", "br")
				case "no-transform":
					h.Set("Cache-Control", "private, no-transform")
				case "stream":
					h.Set("Content-Type", "text/event-stream")
				case "partial":
					w.WriteHeader(206)
				case "empty":
					w.WriteHeader(204)
					return
				}
				io.WriteString(w, body[:100])
				if tc.name == "early-flush" {
					w.(http.Flusher).Flush()
				}
				io.WriteString(w, body[100:])
			})
			handler, err := New(context.Background(), backend, cfg, "test")
			if err != nil {
				t.Fatal(err)
			}
			for i := 0; i < 2; i++ {
				req := httptest.NewRequest("GET", "/", nil)
				req.Header.Set("Accept-Encoding", tc.accept)
				if tc.name == "range" {
					req.Header.Set("Range", "bytes=0-4999")
				}
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, req)
				res := rec.Result()
				h := res.Header
				if tc.name != "range" && h.Get("Vary") != "Accept-Encoding" {
					t.Fatal(h)
				}
				if (h.Get("Content-Encoding") == "gzip") != tc.compress {
					t.Fatal(h)
				}
				if tc.name == "preencoded" && h.Get("Content-Encoding") != "br" {
					t.Fatal(h)
				}
				if tc.name == "empty" && res.StatusCode != 204 {
					t.Fatal(res.StatusCode)
				}
				var reader io.Reader = res.Body
				if tc.compress {
					if h.Get("Content-Length") != "" || h.Get("ETag") != `W/"original"` {
						t.Fatal(h)
					}
					gz, err := gzip.NewReader(reader)
					if err != nil {
						t.Fatal(err)
					}
					reader = gz
				}
				data, err := io.ReadAll(reader)
				res.Body.Close()
				if err != nil || string(data) != body {
					t.Fatalf("got %d bytes: %v", len(data), err)
				}
			}
		})
	}
}
