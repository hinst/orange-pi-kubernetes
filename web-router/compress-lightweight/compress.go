package compress_lightweight

import (
	"compress/gzip"
	"context"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

type Config struct {
	Level                int      `json:"level"`
	MinResponseBodyBytes int      `json:"minResponseBodyBytes"`
	ExcludedContentTypes []string `json:"excludedContentTypes"`
}

func CreateConfig() *Config {
	return &Config{Level: gzip.BestSpeed, MinResponseBodyBytes: 1024}
}

type middleware struct {
	next    http.Handler
	config  *Config
	writers sync.Pool
}

func New(_ context.Context, next http.Handler, config *Config, name string) (http.Handler, error) {
	if config.Level < gzip.HuffmanOnly || config.Level > gzip.BestCompression {
		return nil, fmt.Errorf("%s: gzip level must be between -2 and 9", name)
	}
	if config.MinResponseBodyBytes < 0 {
		return nil, fmt.Errorf("%s: negative minimum response size", name)
	}
	return &middleware{next: next, config: config}, nil
}

func acceptsGzip(values []string) bool {
	wildcard := false
	for _, value := range values {
		for _, entry := range strings.Split(value, ",") {
			token, param, hasParam := strings.Cut(strings.ToLower(entry), ";")
			allowed := true
			if hasParam {
				key, raw, _ := strings.Cut(param, "=")
				q, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
				allowed = strings.TrimSpace(key) == "q" && err == nil && q > 0 && q <= 1
			}
			switch strings.TrimSpace(token) {
			case "gzip":
				return allowed
			case "*":
				wildcard = allowed
			}
		}
	}
	return wildcard
}

func (m *middleware) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == "CONNECT" || r.Header.Get("Upgrade") != "" || r.Header.Get("Range") != "" {
		m.next.ServeHTTP(w, r)
		return
	}
	w.Header().Add("Vary", "Accept-Encoding")
	if r.Method == "HEAD" || !acceptsGzip(r.Header.Values("Accept-Encoding")) ||
		strings.Contains(strings.ToLower(r.Header.Get("Cache-Control")), "no-transform") {
		m.next.ServeHTTP(w, r)
		return
	}
	out := &response{dst: w, owner: m}
	m.next.ServeHTTP(out, r)
	if !out.started && out.status != 0 {
		out.start(false)
	}
	if out.gz != nil {
		if out.gz.Close() == nil {
			out.gz.Reset(io.Discard)
			m.writers.Put(out.gz)
		}
	}
}

type response struct {
	dst     http.ResponseWriter
	owner   *middleware
	status  int
	started bool
	pending []byte
	gz      *gzip.Writer
}

func (s *response) Header() http.Header         { return s.dst.Header() }
func (s *response) Unwrap() http.ResponseWriter { return s.dst }

func (s *response) WriteHeader(code int) {
	if s.status != 0 {
		return
	}
	if code < 200 {
		s.dst.WriteHeader(code)
		return
	}
	s.status = code
	h := s.Header()
	length, err := strconv.ParseInt(h.Get("Content-Length"), 10, 64)
	if code == 204 || code == 205 || code == 206 || code == 304 ||
		h.Get("Content-Encoding") != "" || h.Get("Content-Range") != "" ||
		strings.Contains(strings.ToLower(h.Get("Cache-Control")), "no-transform") ||
		(err == nil && length < int64(s.owner.config.MinResponseBodyBytes)) || s.excluded() {
		s.start(false)
	}
}

func (s *response) excluded() bool {
	media, _, _ := strings.Cut(s.Header().Get("Content-Type"), ";")
	media = strings.ToLower(strings.TrimSpace(media))
	if media == "text/event-stream" || strings.HasPrefix(media, "application/grpc") {
		return true
	}
	for _, pattern := range s.owner.config.ExcludedContentTypes {
		pattern = strings.ToLower(strings.TrimSpace(pattern))
		if media == pattern || (strings.HasSuffix(pattern, "/*") && strings.HasPrefix(media, strings.TrimSuffix(pattern, "*"))) {
			return true
		}
	}
	return false
}

func (s *response) start(compress bool) error {
	s.started = true
	var target io.Writer = s.dst
	if compress {
		h := s.Header()
		h.Del("Content-Length")
		h.Del("Accept-Ranges")
		if tag := h.Get("ETag"); strings.HasPrefix(tag, "\"") {
			h.Set("ETag", "W/"+tag)
		}
		h.Set("Content-Encoding", "gzip")
		if cached := s.owner.writers.Get(); cached != nil {
			s.gz = cached.(*gzip.Writer)
			s.gz.Reset(s.dst)
		} else {
			s.gz, _ = gzip.NewWriterLevel(s.dst, s.owner.config.Level)
		}
		target = s.gz
	}
	s.dst.WriteHeader(s.status)
	if len(s.pending) == 0 {
		return nil
	}
	_, err := target.Write(s.pending)
	s.pending = nil
	return err
}

func (s *response) Write(p []byte) (int, error) {
	if s.status == 0 {
		s.WriteHeader(http.StatusOK)
	}
	if !s.started {
		if len(p) == 0 {
			return 0, nil
		}
		if s.Header().Get("Content-Type") == "" {
			s.Header().Set("Content-Type", http.DetectContentType(p))
		}
		// Keep only the prefix needed to decide whether compression is worthwhile.
		if len(s.pending)+len(p) < s.owner.config.MinResponseBodyBytes {
			s.pending = append(s.pending, p...)
			return len(p), nil
		}
		if err := s.start(!s.excluded()); err != nil {
			return 0, err
		}
	}
	if s.gz != nil {
		return s.gz.Write(p)
	}
	return s.dst.Write(p)
}

func (s *response) Flush() {
	if s.status == 0 {
		s.WriteHeader(http.StatusOK)
	}
	if !s.started {
		s.start(false)
	}
	if s.gz != nil {
		s.gz.Flush()
	}
	http.NewResponseController(s.dst).Flush()
}
