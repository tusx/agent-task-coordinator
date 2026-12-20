// ATC device. Its only network peer is the paired coordinator.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const version = "1.2.0"

type Map = map[string]any
type Config struct{ URL, Key, ID string }
type Profile struct {
	Trusted                                           map[string]string `json:"trusted_agents"`
	ID, Version, Name, Executable, Adapter, Interrupt string
	Args, Resume, Env, Models                         []string
	Bridge                                            bool
	Plan                                              string                         `json:"plan_mode"`
	Choices                                           map[string]map[string][]string `json:"option_choices"`
	Patterns                                          []string                       `json:"limit_patterns"`
}

var home, _ = os.UserHomeDir()
var base = filepath.Join(home, ".local", "share", "atc-device")
var reader = bufio.NewReader(os.Stdin)
var safeID = regexp.MustCompile("^[a-z]{1,5}_[a-f0-9]{32}$")
var config Config

func fail(msg string) { fmt.Fprintln(os.Stderr, msg); os.Exit(1) }
func encode(x any) []byte {
	b, e := json.Marshal(x)
	if e != nil {
		fail("encoding failed")
	}
	return b
}
func store(path string, x any) {
	f, e := os.CreateTemp(base, ".save-")
	if e != nil {
		fail("cannot write device state")
	}
	if _, e = f.Write(encode(x)); e != nil || f.Sync() != nil || f.Close() != nil || os.Rename(f.Name(), filepath.Join(base, path)) != nil {
		fail("cannot save device state")
	}
}
func read(path string, v any) bool {
	b, e := os.ReadFile(filepath.Join(base, path))
	if os.IsNotExist(e) {
		return false
	}
	if e != nil || json.Unmarshal(b, v) != nil {
		fail("unreadable device state")
	}
	return true
}
func line(label string, secret bool) string {
	fmt.Fprint(os.Stderr, label)
	var t syscall.Termios
	set := func(n uintptr, v *syscall.Termios) bool {
		_, _, e := syscall.Syscall(syscall.SYS_IOCTL, 0, n, uintptr(unsafe.Pointer(v)))
		return e == 0
	}
	if secret && set(syscall.TCGETS, &t) {
		changed := t
		changed.Lflag &^= syscall.ECHO
		if !set(syscall.TCSETS, &changed) {
			fail("unable to hide input")
		}
		defer func() { set(syscall.TCSETS, &t); fmt.Fprintln(os.Stderr) }()
	}
	v, _ := reader.ReadString('\n')
	return strings.TrimSpace(v)
}
func post(route string, data, result any) error {
	r, e := http.NewRequest("POST", config.URL+"/device/"+route, bytes.NewReader(encode(data)))
	if e != nil {
		return e
	}
	r.Header.Set("Content-Type", "application/json")
	if config.Key != "" {
		r.Header.Set("Authorization", "Bearer "+config.Key)
	}
	timeout := 15 * time.Second
	if route == "tool-request" {
		timeout = 30 * time.Second
	}
	c := http.Client{Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, e := c.Do(r)
	if e != nil {
		return e
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return errors.New("refused")
	}
	return json.NewDecoder(io.LimitReader(res.Body, 4000000)).Decode(result)
}
func mustPost(route string, data, result any) {
	if post(route, data, result) != nil {
		fail("Coordinator refused request or is unavailable. Check connectivity, approval, version and fresh authenticator code.")
	}
}
func available() []string {
	a := []string{}
	for _, n := range []string{"claude", "codex", "agy", "hermes", "opencode", "gemini"} {
		if _, e := exec.LookPath(executableFor(n)); e == nil {
			a = append(a, n)
		}
	}
	return a
}
func pair() {
	if config.Key != "" {
		fail("This device is already paired. Revoke it and archive its local state before pairing again.")
	}
	config.URL = strings.TrimSuffix(line("Coordinator URL including scheme > ", false), "/")
	u, e := url.Parse(config.URL)
	if e != nil || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "http" && u.Scheme != "https") {
		fail("Invalid coordinator URL")
	}
	if u.Scheme == "http" && u.Hostname() != "127.0.0.1" && u.Hostname() != "localhost" && u.Hostname() != "::1" && line("Plain HTTP exposes device credentials. Only on a trusted private network, type TRUST > ", false) != "TRUST" {
		fail("Use trusted HTTPS")
	}
	name := line("Device name > ", false)
	code := line("Single-use pairing code > ", true)
	var ticket struct{ ID, Ticket string }
	mustPost("pair", Map{"code": code, "name": name, "platform": runtime.GOOS + "/" + runtime.GOARCH, "available": available()}, &ticket)
	claim(ticket.ID, ticket.Ticket)
}
func pairWeb() {
	if config.Key != "" || len(os.Args) != 3 || os.Args[2] != "http://127.0.0.1:8787" {
		fail("Web approval setup requires an unpaired same-host device")
	}
	config.URL = os.Args[2]
	var ticket struct{ ID, Ticket string }
	if json.NewDecoder(io.LimitReader(os.Stdin, 4096)).Decode(&ticket) != nil || !safeID.MatchString(ticket.ID) ||
		!regexp.MustCompile("^[A-Za-z0-9_-]{43}$").MatchString(ticket.Ticket) {
		fail("Invalid local worker request")
	}
	claim(ticket.ID, ticket.Ticket)
}
func claim(id, ticket string) {
	fmt.Println("Approve device in ATC", id)
	for i := 0; i < 98; i++ {
		time.Sleep(3 * time.Second)
		var reply struct{ Key string }
		mustPost("claim", Map{"id": id, "ticket": ticket}, &reply)
		if reply.Key != "" {
			config.Key = reply.Key
			config.ID = id
			store("config.json", config)
			fmt.Println("Paired")
			return
		}
	}
	fail("Approval expired")
}
func profileStamp() time.Time {
	f, e := os.Stat(filepath.Join(base, "profiles.json"))
	if e != nil {
		return time.Time{}
	}
	return f.ModTime()
}
func fetch() {
	var list struct{ Profiles []Profile }
	mustPost("profiles/fetch", Map{}, &list)
	active := map[string]Profile{}
	read("profiles.json", &active)
	keep := map[string]bool{}
	for _, p := range list.Profiles {
		if !safeID.MatchString(p.ID) || !safeID.MatchString(p.Version) || !regexp.MustCompile(`^[\pL\pN _.-]{1,80}$`).MatchString(p.Name) {
			fail("Invalid profile metadata")
		}
		keep[p.ID] = true
		fmt.Println(p.Name, p.Version)
		old, exists := active[p.ID]
		if exists && old.Version == p.Version {
			continue
		}
		if line("Fetch and activate? [y/N] ", false) != "y" {
			continue
		}
		q := Map{"id": p.ID, "version": p.Version, "confirm": true}
		if !exists {
			q["otp"] = line("Fresh authenticator code > ", true)
		}
		var v Profile
		mustPost("profiles/activate", q, &v)
		if v.ID != p.ID || v.Version != p.Version || v.Name != p.Name || v.Executable == "" {
			fail("Invalid profile")
		}
		delete(q, "otp")
		mustPost("profiles/confirm", q, &Map{})
		active[p.ID] = v
		store("profiles.json", active)
	}
	for k, p := range active {
		if !keep[k] {
			fmt.Println("Removing", p.Name, p.Version)
			mustPost("profiles/remove", Map{"id": k}, &Map{})
			delete(active, k)
			store("profiles.json", active)
		}
	}
}
func fetchWeb() {
	if len(os.Args) != 3 || (os.Args[2] != "codex" && os.Args[2] != "claude") {
		fail("Choose the locally requested harness")
	}
	var list struct {
		WebApproval *Profile `json:"web_approval"`
	}
	mustPost("profiles/fetch", Map{}, &list)
	p := list.WebApproval
	if p == nil {
		fail("No current web approval for this worker")
	}
	if !safeID.MatchString(p.ID) || !safeID.MatchString(p.Version) {
		fail("Invalid profile identity")
	}
	var active = map[string]Profile{}
	read("profiles.json", &active)
	if _, exists := active[p.ID]; exists {
		fail("Profile is already stored locally")
	}
	q := Map{"id": p.ID, "version": p.Version, "confirm": true, "web": true}
	var v Profile
	mustPost("profiles/activate", q, &v)
	if v.ID != p.ID || v.Version != p.Version || v.Adapter != os.Args[2] || v.Executable == "" {
		fail("Profile does not match approved harness")
	}
	mustPost("profiles/confirm", q, &Map{})
	active[p.ID] = v
	store("profiles.json", active)
	fmt.Println("Activated", v.Name, v.ID, v.Version)
}
func main() {
	if name := os.Getenv("ATC_INSTANCE"); name != "" {
		if !regexp.MustCompile("^atc(-[a-z0-9]{1,24})?$").MatchString(name) {
			fail("Invalid instance")
		}
		base = filepath.Join(home, ".local", "share", name+"-device")
	}
	if os.Geteuid() == 0 {
		fail("Do not run as root")
	}
	if len(os.Args) < 2 {
		fail("Expected pair, pair-web, fetch, fetch-web, serve, bridge or version")
	}
	if os.Args[1] == "bridge" {
		client()
		return
	}
	if os.Args[1] == "version" {
		fmt.Println(version)
		return
	}
	syscall.Umask(0077)
	if os.MkdirAll(base, 0700) != nil {
		fail("cannot create device state")
	}
	st, e := os.Lstat(base)
	if e != nil || !st.IsDir() || st.Mode().Perm()&0077 != 0 {
		fail("device directory must be private")
	}
	if !read("config.json", &config) && os.Args[1] != "pair" && os.Args[1] != "pair-web" {
		fail("Pair the device first")
	}
	switch os.Args[1] {
	case "pair":
		pair()
	case "pair-web":
		pairWeb()
	case "fetch":
		fetch()
	case "fetch-web":
		fetchWeb()
	case "serve":
		serve()
	default:
		fail("unknown operation")
	}
}
