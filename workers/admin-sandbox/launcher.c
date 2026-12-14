// Консоль одного владельца. Вход только через переданные супервизором потоки.
// Для команд доступны программы образа, документы и чтение SQLite. У супервизора,
// приёмника и оболочки один UID, поэтому одних прав файловой системы недостаточно.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/sched.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <pty.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

#define DOCS "/var/lib/penek/documents"
#define DATA "/var/lib/penek/data"
#ifndef LANDLOCK_ACCESS_FS_TRUNCATE
#define LANDLOCK_ACCESS_FS_TRUNCATE (1ULL << 14)
#endif
#if defined(__x86_64__)
#define ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define ARCH AUDIT_ARCH_AARCH64
#else
#error Unsupported architecture
#endif

static void unavailable(void) {
    fputs("Защищённый терминал недоступен.\n", stderr);
    _exit(125);
}

static void grant(int ruleset, const char *path, unsigned long long access) {
    int fd = open(path, O_PATH | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) unavailable();
    struct landlock_path_beneath_attr rule = {.allowed_access = access, .parent_fd = fd};
    if (syscall(SYS_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &rule, 0) < 0)
        unavailable();
    close(fd);
}

static void files(void) {
    if (syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION) < 4)
        unavailable();
    // Охватывает все права файловой системы до TRUNCATE включительно (ABI 3).
    struct landlock_ruleset_attr attr = {.handled_access_fs = (LANDLOCK_ACCESS_FS_TRUNCATE << 1) - 1};
    int ruleset = syscall(SYS_landlock_create_ruleset, &attr, sizeof(attr), 0);
    if (ruleset < 0) unavailable();
    const unsigned long long read = LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR;
    grant(ruleset, "/usr", read | LANDLOCK_ACCESS_FS_EXECUTE);
    grant(ruleset, "/etc/ld.so.cache", LANDLOCK_ACCESS_FS_READ_FILE);
    grant(ruleset, "/dev/null", LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_WRITE_FILE);
    grant(ruleset, "/dev/urandom", LANDLOCK_ACCESS_FS_READ_FILE);
    grant(ruleset, DATA, read);
    grant(ruleset, DOCS, read | LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_TRUNCATE |
          LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_REMOVE_FILE |
          LANDLOCK_ACCESS_FS_MAKE_DIR | LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_REFER);
    if (syscall(SYS_landlock_restrict_self, ruleset, 0) < 0) unavailable();
    close(ruleset);
}

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define RET(value) BPF_STMT(BPF_RET | BPF_K, (value))
#define MATCH(value) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (value), 0, 1)
#define ALLOW(name) MATCH(SYS_##name), RET(SECCOMP_RET_ALLOW)
#define DENY RET(SECCOMP_RET_ERRNO | EPERM)

static void syscalls(void) {
    // Нет сети (включая Unix-сокеты), сигналов другим процессам, ptrace, смены
    // группы процессов, новых пространств имён или изменения прав по имени файла.
    struct sock_filter filter[] = {
        LOAD(arch), BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, ARCH, 1, 0), RET(SECCOMP_RET_KILL_PROCESS),
        LOAD(nr),
        ALLOW(read), ALLOW(write), ALLOW(readv), ALLOW(writev), ALLOW(pread64), ALLOW(pwrite64),
        ALLOW(lseek), ALLOW(close), ALLOW(close_range), ALLOW(openat), ALLOW(fstat),
        ALLOW(newfstatat), ALLOW(statx), ALLOW(getdents64), ALLOW(faccessat), ALLOW(faccessat2),
        ALLOW(getcwd), ALLOW(chdir), ALLOW(fchdir), ALLOW(flock),
        ALLOW(ftruncate), ALLOW(mkdirat), ALLOW(unlinkat), ALLOW(renameat2),
        ALLOW(fsync), ALLOW(fdatasync), ALLOW(umask), ALLOW(dup), ALLOW(dup3), ALLOW(pipe2),
        ALLOW(mmap), ALLOW(mprotect), ALLOW(munmap), ALLOW(brk), ALLOW(madvise), ALLOW(mremap),
        ALLOW(rt_sigaction), ALLOW(rt_sigprocmask), ALLOW(rt_sigreturn), ALLOW(sigaltstack),
        ALLOW(rt_sigsuspend), ALLOW(getpid), ALLOW(gettid), ALLOW(getppid), ALLOW(getpgid),
        ALLOW(getuid), ALLOW(geteuid), ALLOW(getgid), ALLOW(getegid), ALLOW(getgroups),
        ALLOW(getrandom), ALLOW(set_tid_address), ALLOW(set_robust_list), ALLOW(rseq),
        ALLOW(futex), ALLOW(sched_yield), ALLOW(gettimeofday), ALLOW(clock_gettime),
        ALLOW(clock_nanosleep), ALLOW(nanosleep), ALLOW(times), ALLOW(pselect6), ALLOW(ppoll),
        ALLOW(wait4), ALLOW(execve), ALLOW(exit), ALLOW(exit_group),
#ifdef __x86_64__
        ALLOW(arch_prctl), ALLOW(fork), ALLOW(vfork), ALLOW(open), ALLOW(access), ALLOW(stat),
        ALLOW(lstat), ALLOW(getpgrp), ALLOW(dup2), ALLOW(pipe), ALLOW(mkdir), ALLOW(rename),
        ALLOW(unlink), ALLOW(rmdir), ALLOW(poll), ALLOW(select),
#endif
        MATCH(SYS_getxattr), RET(SECCOMP_RET_ERRNO | ENOTSUP),
        MATCH(SYS_listxattr), RET(SECCOMP_RET_ERRNO | ENOTSUP),
        MATCH(SYS_llistxattr), RET(SECCOMP_RET_ERRNO | ENOTSUP),
        MATCH(SYS_fgetxattr), RET(SECCOMP_RET_ERRNO | ENOTSUP),
        MATCH(SYS_lgetxattr), RET(SECCOMP_RET_ERRNO | ENOTSUP),
        MATCH(SYS_clone3), RET(SECCOMP_RET_ERRNO | ENOSYS),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_clone, 0, 4),
        LOAD(args[0]),
        BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K,
            ~(unsigned)(CSIGNAL | CLONE_VM | CLONE_VFORK | CLONE_CHILD_SETTID | CLONE_CHILD_CLEARTID), 0, 1),
        DENY, RET(SECCOMP_RET_ALLOW),
        // Не разрешать F_SETOWN/F_SETSIG для доступа к процессам приложения.
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_fcntl, 0, 5),
        LOAD(args[1]),
        BPF_JUMP(BPF_JMP | BPF_JGT | BPF_K, F_SETLKW, 0, 1),
        MATCH(F_DUPFD_CLOEXEC), RET(SECCOMP_RET_ALLOW), DENY,
        MATCH(SYS_ioctl), BPF_STMT(BPF_JMP | BPF_JA, 1), DENY,
        LOAD(args[1]),
        MATCH(TCGETS), RET(SECCOMP_RET_ALLOW), MATCH(TCSETS), RET(SECCOMP_RET_ALLOW),
        MATCH(TCSETSW), RET(SECCOMP_RET_ALLOW), MATCH(TCSETSF), RET(SECCOMP_RET_ALLOW),
        MATCH(TIOCGWINSZ), RET(SECCOMP_RET_ALLOW), MATCH(TIOCGPGRP), RET(SECCOMP_RET_ALLOW),
        MATCH(FIONREAD), RET(SECCOMP_RET_ALLOW), DENY,
    };
    struct sock_fprog program = {.len = sizeof(filter) / sizeof(filter[0]), .filter = filter};
    if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program) < 0) unavailable();
}

static void limit(int key, rlim_t value) {
    struct rlimit r = {value, value};
    if (setrlimit(key, &r) < 0) unavailable();
}

static void shell(int slave) {
    for (int fd = 0; fd <= 2; fd++)
        if (dup2(slave, fd) < 0) unavailable();
    if (close_range(3, ~0U, 0) < 0 || chdir(DOCS) < 0 ||
        prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0) unavailable();
    umask(0077);
    limit(RLIMIT_NOFILE, 128);
    limit(RLIMIT_CORE, 0);
    limit(RLIMIT_AS, 512UL << 20);
    limit(RLIMIT_CPU, 120);
    files();
    syscalls();
    execl("/bin/dash", "sh", "+m", "-i", NULL);
    unavailable();
}

static int relay(int from, int to) {
    char buf[4096];
    ssize_t n = read(from, buf, sizeof(buf));
    if (n <= 0) return -1;
    for (ssize_t offset = 0; offset < n;) {
        ssize_t sent = write(to, buf + offset, n - offset);
        if (sent <= 0) return -1;
        offset += sent;
    }
    return 0;
}

int main(int argc, char **argv) {
    if (argc == 2 && !strcmp(argv[1], "--peer")) {
        // Проверяем данные ядра на уже принятом сокете. PID другой области имён не нужен.
        struct ucred peer;
        socklen_t size = sizeof(peer);
        return !(getsockopt(3, SOL_SOCKET, SO_PEERCRED, &peer, &size) == 0 &&
                 size == sizeof(peer) && peer.uid == 20178 && peer.gid == 20178);
    }
    if (argc != 1) unavailable();
    // Супервизор создал отдельную группу, она же единственная группа этого PTY.
    int master, slave;
    if (getuid() == 0 || getsid(0) != getpid() || getpgrp() != getpid() ||
        openpty(&master, &slave, NULL, NULL, NULL) < 0 || ioctl(slave, TIOCSCTTY, 0) < 0)
        unavailable();
    pid_t child = fork();
    if (child < 0) unavailable();
    if (!child) shell(slave);
    close(slave);
    signal(SIGINT, SIG_IGN);
    signal(SIGQUIT, SIG_IGN);
    signal(SIGTSTP, SIG_IGN);
    signal(SIGHUP, SIG_IGN);
    struct pollfd fds[] = {{master, POLLIN, 0}, {0, POLLIN, 0}};
    int status = 0;
    for (;;) {
        if (poll(fds, 2, 200) < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (fds[0].revents && relay(master, 1) < 0)
            return waitpid(child, &status, 0) == child && WIFEXITED(status) ? WEXITSTATUS(status) : 1;
        if (fds[1].revents && relay(0, master) < 0) break;
        if (waitpid(child, &status, WNOHANG) == child)
            return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
    }
    return waitpid(child, &status, WNOHANG) == child && WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
