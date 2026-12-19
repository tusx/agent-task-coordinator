package main

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"
	"unsafe"
)

// Linux /dev/ptmx, no cgo. Setsid makes the child the process-group leader
// for the existing group interrupt path. Ctty is a child descriptor.
func startPTY(cmd *exec.Cmd) (*os.File, error) {
	fd, err := syscall.Open("/dev/ptmx", syscall.O_RDWR|syscall.O_CLOEXEC|syscall.O_NOCTTY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	master := os.NewFile(uintptr(fd), "ptmx")
	started := false
	defer func() {
		if !started {
			master.Close()
		}
	}()
	ioctl := func(op uintptr, ptr unsafe.Pointer) error {
		_, _, e := syscall.Syscall(syscall.SYS_IOCTL, uintptr(fd), op, uintptr(ptr))
		if e != 0 {
			return e
		}
		return nil
	}
	var index uint32
	if err = ioctl(syscall.TIOCSPTLCK, unsafe.Pointer(&index)); err != nil {
		return nil, err
	}
	if err = ioctl(syscall.TIOCGPTN, unsafe.Pointer(&index)); err != nil {
		return nil, err
	}
	size := [4]uint16{rows, cols}
	if err = ioctl(syscall.TIOCSWINSZ, unsafe.Pointer(&size)); err != nil {
		return nil, err
	}
	var term syscall.Termios
	if err = ioctl(syscall.TCGETS, unsafe.Pointer(&term)); err != nil {
		return nil, err
	}
	term.Lflag &^= syscall.ECHO | syscall.ECHONL
	if err = ioctl(syscall.TCSETS, unsafe.Pointer(&term)); err != nil {
		return nil, err
	}
	slave, err := os.OpenFile(fmt.Sprintf("/dev/pts/%d", index), os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		return nil, err
	}
	defer slave.Close()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	started = true
	return master, nil
}
