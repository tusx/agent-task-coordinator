package main

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const rows, cols, tailLimit = 36, 120, 32768

type grid struct {
	cells        [rows][cols]rune
	x, y, sx, sy int
}
type screen struct {
	grid
	normal         *grid
	state          byte
	param, partial string
	tail           []byte
}

func rowText(line *[cols]rune) string {
	return strings.TrimRight(strings.ReplaceAll(string(line[:]), "\x00", " "), " ")
}
func (s *screen) text() string {
	lines := make([]string, rows)
	for i := range lines {
		lines[i] = rowText(&s.cells[i])
	}
	return strings.TrimRight(strings.Join(lines, "\n"), "\n")
}
func bounded(v string) string {
	if len(v) > tailLimit {
		v = v[len(v)-tailLimit:]
		for len(v) > 0 && !utf8.RuneStart(v[0]) {
			v = v[1:]
		}
	}
	return v
}
func (s *screen) newline() {
	// Save committed rows, never every frame of a carriage-return spinner.
	s.tail = append(s.tail, rowText(&s.cells[s.y])...)
	s.tail = append(s.tail, '\n')
	if len(s.tail) > 2*tailLimit {
		s.tail = append(s.tail[:0], s.tail[len(s.tail)-tailLimit:]...)
	}
	if s.y == rows-1 {
		copy(s.cells[:], s.cells[1:])
		clear(s.cells[rows-1][:])
	} else {
		s.y++
	}
	s.x = 0
}
func (s *screen) control(c rune) {
	p := strings.Split(s.param, ";")
	n, _ := strconv.Atoi(p[0])
	count := min(cols, max(1, n))
	switch c {
	case 'A':
		s.y -= count
	case 'B':
		s.y += count
	case 'C':
		s.x += count
	case 'D':
		s.x -= count
	case 'G', '`':
		s.x = count - 1
	case 'd':
		s.y = count - 1
	case 'H', 'f':
		s.y = count - 1
		s.x = 0
		if len(p) > 1 {
			v, _ := strconv.Atoi(p[1])
			s.x = v - 1
		}
	case 'J':
		switch n {
		case 0:
			clear(s.cells[s.y][s.x:])
			clear(s.cells[s.y+1:])
		case 1:
			clear(s.cells[:s.y])
			clear(s.cells[s.y][:min(cols, s.x+1)])
		case 2, 3:
			clear(s.cells[:])
		}
	case 'K':
		switch n {
		case 0:
			clear(s.cells[s.y][s.x:])
		case 1:
			clear(s.cells[s.y][:min(cols, s.x+1)])
		case 2:
			clear(s.cells[s.y][:])
		}
	case 'X':
		clear(s.cells[s.y][s.x:min(cols, s.x+count)])
	case 's':
		s.sx, s.sy = s.x, s.y
	case 'u':
		s.x, s.y = s.sx, s.sy
	case 'h', 'l':
		if s.param == "?1049" || s.param == "?47" || s.param == "?1047" {
			if c == 'h' && s.normal == nil {
				old := s.grid
				s.normal = &old
				s.grid = grid{}
			}
			if c == 'l' && s.normal != nil {
				s.grid = *s.normal
				s.normal = nil
			}
		}
	}
	s.x = min(cols-1, max(0, s.x))
	s.y = min(rows-1, max(0, s.y))
}

// Keep decoder state across arbitrary PTY read boundaries. Never interpret OSC
// hyperlinks, titles, clipboard writes, DCS or terminal queries.
func (s *screen) feed(v string) {
	v = s.partial + v
	s.partial = ""
	for len(v) > 0 {
		if !utf8.FullRuneInString(v) {
			s.partial = v
			break
		}
		r, l := utf8.DecodeRuneInString(v)
		v = v[l:]
		switch s.state {
		case ']':
			if r == 7 || r == 0x9c {
				s.state = 0
			} else if r == 27 {
				s.state = '\\'
			}
			continue
		case '\\':
			s.state = ']'
			if r == '\\' {
				s.state = 0
			}
			continue
		case 27:
			s.state = 0
			switch r {
			case '[':
				s.state = '['
				s.param = ""
			case ']', 'P', 'X', '^', '_':
				s.state = ']'
			case '7':
				s.control('s')
			case '8':
				s.control('u')
			case 'c':
				s.grid = grid{}
			case '(', ')':
				s.state = '('
			}
			continue
		case '(':
			s.state = 0
			continue
		case '[':
			if r >= 0x40 && r <= 0x7e {
				s.control(r)
				s.state = 0
			} else if len(s.param) < 48 {
				s.param += string(r)
			}
			continue
		}
		switch r {
		case 27:
			s.state = 27
		case 0x9b:
			s.state = '['
			s.param = ""
		case 0x9d, 0x90:
			s.state = ']'
		case '\r':
			s.x = 0
		case '\n':
			s.newline()
		case '\b':
			s.x = max(0, s.x-1)
		case '\t':
			s.x = min(cols-1, (s.x/8+1)*8)
		default:
			if r < 32 || r >= 127 && r <= 159 || r >= 0x202a && r <= 0x202e || r >= 0x2066 && r <= 0x2069 {
				continue
			}
			if s.x == cols {
				s.newline()
			}
			s.cells[s.y][s.x] = r
			s.x++
		}
	}
}

var promptCue = regexp.MustCompile("(?i)(\\[y/n\\]|\\(y/n\\)|\\[yes/no\\]|press (enter|return|any key)|enter to (confirm|select)|esc to (cancel|exit)|allow (once|this|command)|do you (want to )?(approve|allow)|would you like to (run|proceed))")

func (s *screen) evidence() string {
	for i := s.y; i >= max(0, s.y-2); i-- {
		line := rowText(&s.cells[i])
		if strings.TrimSpace(line) == "" {
			continue
		}
		if cue := promptCue.FindString(line); cue != "" {
			lower := strings.ToLower(cue)
			if strings.HasPrefix(lower, "esc to ") || strings.HasPrefix(lower, "enter to ") {
				return "menu"
			}
			return "prompt"
		}
		return ""
	}
	return ""
}
