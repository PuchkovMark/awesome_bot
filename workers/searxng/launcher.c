// Локальный сокет создаём до ограничения прав. SearXNG получает только его,
// собственные файлы и каталог в tmpfs. Если фильтры недоступны, запуск запрещён.
#define _GNU_SOURCE
#include <errno.h>
#include <netinet/in.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__x86_64__)
#define ARCH AUDIT_ARCH_X86_64
#define LOADER "/lib64/ld-linux-x86-64.so.2"
#elif defined(__aarch64__)
#define ARCH AUDIT_ARCH_AARCH64
#define LOADER "/lib/ld-linux-aarch64.so.1"
#else
#error Unsupported search sandbox architecture
#endif
#define PYTHON "/usr/bin/python3"

static void unavailable(void) { _exit(125); }

static void grant(int rules, const char *path, uint64_t rights) {
    int fd = open(path, O_PATH | O_CLOEXEC);
    if (fd < 0) unavailable();
    struct landlock_path_beneath_attr entry = {.allowed_access = rights, .parent_fd = fd};
    if (syscall(SYS_landlock_add_rule, rules, LANDLOCK_RULE_PATH_BENEATH, &entry, 0))
        unavailable();
    close(fd);
}

static void filesystem(void) {
    // Структура ABI 4 нужна также при сборке со старыми заголовками bookworm.
    struct { uint64_t handled_access_fs, handled_access_net; } mask = {
        .handled_access_fs = (1ULL << 15) - 1, // EXECUTE ... TRUNCATE
        .handled_access_net = 3,               // BIND_TCP, CONNECT_TCP
    };
    if (syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION) < 4)
        unavailable();
    int rules = syscall(SYS_landlock_create_ruleset, &mask, sizeof(mask), 0);
    if (rules < 0) unavailable();
    const uint64_t file = LANDLOCK_ACCESS_FS_READ_FILE;
    const uint64_t dir = file | LANDLOCK_ACCESS_FS_READ_DIR;
    const uint64_t execute = file | LANDLOCK_ACCESS_FS_EXECUTE;
    grant(rules, ".", dir | LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_REMOVE_DIR |
          LANDLOCK_ACCESS_FS_REMOVE_FILE | LANDLOCK_ACCESS_FS_MAKE_DIR |
          LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_REFER | (1ULL << 14));
    grant(rules, "/dev/null", file | LANDLOCK_ACCESS_FS_WRITE_FILE);
    grant(rules, "/dev/urandom", file);
    grant(rules, "/etc/ld.so.cache", file);
    grant(rules, "/usr/lib", dir);
    grant(rules, "/usr/share/zoneinfo", dir);
    grant(rules, "/etc/resolv.conf", file);
    grant(rules, "/etc/hosts", file);
    grant(rules, "/etc/nsswitch.conf", file);
    grant(rules, "/opt/searxng", dir);
    grant(rules, LOADER, execute);
    grant(rules, PYTHON, execute);
    // LANDLOCK_RULE_NET_PORT = 2, LANDLOCK_ACCESS_NET_CONNECT_TCP = 2 (ABI 4).
    struct { uint64_t allowed_access, port; } net = {2, 443};
    if (syscall(SYS_landlock_add_rule, rules, 2, &net, 0) ||
        syscall(SYS_landlock_restrict_self, rules, 0)) unavailable();
    close(rules);
}

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define IS(n, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), (yes), (no))
#define RETURN(value) BPF_STMT(BPF_RET | BPF_K, (value))
#define ALLOW(name) IS(SYS_##name, 0, 1), RETURN(SECCOMP_RET_ALLOW)
#define DENY RETURN(SECCOMP_RET_ERRNO | EPERM)
static void syscalls(void) {
    const uint32_t self = getpid();
    struct sock_filter policy[] = {
        LOAD(arch), IS(ARCH, 1, 0), RETURN(SECCOMP_RET_KILL_PROCESS),
        LOAD(nr),
        IS(SYS_clone3, 0, 1), RETURN(SECCOMP_RET_ERRNO | ENOSYS),
        IS(SYS_clone, 0, 4), LOAD(args[0]),
        BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, CLONE_THREAD, 0, 1),
        RETURN(SECCOMP_RET_ALLOW), DENY,
        IS(SYS_kill, 1, 0), IS(SYS_tgkill, 0, 4), LOAD(args[0]),
        IS(self, 0, 1), RETURN(SECCOMP_RET_ALLOW), DENY,
        IS(SYS_prlimit64, 0, 4), LOAD(args[0]),
        IS(0, 0, 1), RETURN(SECCOMP_RET_ALLOW), DENY,
        // Изолируем владельцев уведомлений: процесс не может назначить
        // получателем сигнала другой PID или группу от имени родителя.
        IS(SYS_fcntl, 0, 8), LOAD(args[1]),
        IS(F_SETOWN, 5, 0), IS(F_SETOWN_EX, 4, 0), IS(F_SETSIG, 3, 0),
        IS(F_SETLEASE, 2, 0), IS(F_NOTIFY, 1, 0),
        RETURN(SECCOMP_RET_ALLOW), DENY,
        IS(SYS_ioctl, 0, 7), LOAD(args[1]),
        IS(TCGETS, 3, 0), IS(FIONREAD, 2, 0), IS(FIONBIO, 1, 0), IS(FIOCLEX, 0, 1),
        RETURN(SECCOMP_RET_ALLOW), DENY,
        // socketpair используется циклом asyncio. Подключиться к именованному
        // сокету, создать новый слушатель или открыть AF_PACKET нельзя.
        IS(SYS_socketpair, 0, 4), LOAD(args[0]), IS(AF_UNIX, 0, 1),
        RETURN(SECCOMP_RET_ALLOW), DENY,
        IS(SYS_socket, 0, 5), LOAD(args[0]), IS(AF_INET, 1, 0), IS(AF_INET6, 0, 1),
        RETURN(SECCOMP_RET_ALLOW), DENY,
        ALLOW(accept), ALLOW(accept4), ALLOW(getsockname), ALLOW(getpeername),
        ALLOW(connect), ALLOW(sendto), ALLOW(recvfrom), ALLOW(sendmsg), ALLOW(recvmsg),
        ALLOW(sendmmsg), ALLOW(recvmmsg), ALLOW(getsockopt), ALLOW(setsockopt),
        ALLOW(shutdown), ALLOW(timerfd_create), ALLOW(timerfd_settime), ALLOW(timerfd_gettime),
        ALLOW(execve), ALLOW(exit), ALLOW(exit_group),
        ALLOW(read), ALLOW(readv), ALLOW(write), ALLOW(writev),
        ALLOW(pread64), ALLOW(pwrite64), ALLOW(lseek), ALLOW(ftruncate),
        ALLOW(close), ALLOW(close_range), ALLOW(dup), ALLOW(dup3),
        ALLOW(openat), ALLOW(fstat), ALLOW(newfstatat), ALLOW(statx),
        ALLOW(faccessat), ALLOW(faccessat2), ALLOW(getcwd), ALLOW(readlinkat),
        ALLOW(renameat), ALLOW(renameat2), ALLOW(unlinkat), ALLOW(mkdirat),
        ALLOW(getdents64), ALLOW(fsync), ALLOW(fdatasync), ALLOW(flock),
        ALLOW(fstatfs), ALLOW(statfs), ALLOW(fadvise64), ALLOW(umask),
        ALLOW(mmap), ALLOW(mprotect), ALLOW(mremap), ALLOW(munmap),
        ALLOW(brk), ALLOW(madvise), ALLOW(msync),
        ALLOW(sched_getaffinity), ALLOW(sched_yield), ALLOW(getcpu),
        ALLOW(set_tid_address), ALLOW(set_robust_list), ALLOW(rseq),
        ALLOW(rt_sigaction), ALLOW(rt_sigprocmask), ALLOW(rt_sigreturn),
        ALLOW(rt_sigtimedwait), ALLOW(sigaltstack), ALLOW(futex),
        ALLOW(clock_gettime), ALLOW(clock_getres), ALLOW(clock_nanosleep),
        ALLOW(nanosleep), ALLOW(gettimeofday), ALLOW(getrusage), ALLOW(times),
        ALLOW(getuid), ALLOW(getgid), ALLOW(geteuid), ALLOW(getegid),
        ALLOW(getpid), ALLOW(getppid), ALLOW(gettid), ALLOW(getrandom),
        ALLOW(uname), ALLOW(sysinfo), ALLOW(getgroups),
        ALLOW(pipe2), ALLOW(ppoll), ALLOW(pselect6), ALLOW(eventfd2),
        ALLOW(epoll_create1), ALLOW(epoll_ctl), ALLOW(epoll_pwait),
#ifdef __x86_64__
        ALLOW(arch_prctl), ALLOW(stat), ALLOW(lstat), ALLOW(access), ALLOW(open),
        ALLOW(readlink), ALLOW(mkdir), ALLOW(rmdir), ALLOW(rename), ALLOW(unlink),
        ALLOW(getrlimit), ALLOW(pipe), ALLOW(dup2), ALLOW(time), ALLOW(poll),
        ALLOW(select), ALLOW(epoll_wait),
#endif
        DENY,
    };
    struct sock_fprog program = { .len = sizeof(policy) / sizeof(policy[0]), .filter = policy };
    if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program)) unavailable();
}

static void limit(int resource, rlim_t value) {
    struct rlimit bound = { value, value };
    if (setrlimit(resource, &bound)) unavailable();
}

int main(void) {
    char path[PATH_MAX];
    struct stat dir;
    const char prefix[] = "/tmp/penek-search-";
    if (getuid() == 0 || !getcwd(path, sizeof(path)) || strncmp(path, prefix, sizeof(prefix) - 1) ||
        strlen(path) != sizeof(prefix) - 1 + 6 || stat(".", &dir) ||
        dir.st_uid != getuid() || (dir.st_mode & 0777) != 0700) unavailable();
    umask(077);
    if (prctl(PR_SET_PDEATHSIG, SIGKILL) || prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) ||
        syscall(SYS_close_range, 3, ~0U, 0)) unavailable();
    limit(RLIMIT_CORE, 0);
    limit(RLIMIT_NOFILE, 128);
    limit(RLIMIT_AS, 768UL*1024*1024);
    limit(RLIMIT_DATA, 512UL*1024*1024);
    limit(RLIMIT_FSIZE, 16UL*1024*1024);
    cpu_set_t cpus;
    if (sched_getaffinity(0, sizeof(cpus), &cpus)) unavailable();
    int cpu = 0;
    while (cpu < CPU_SETSIZE && !CPU_ISSET(cpu, &cpus)) ++cpu;
    if (cpu == CPU_SETSIZE) unavailable();
    CPU_ZERO(&cpus);
    CPU_SET(cpu, &cpus);
    if (sched_setaffinity(0, sizeof(cpus), &cpus)) unavailable();
    if (clearenv() || setenv("HOME", path, 1) || setenv("TMPDIR", path, 1) ||
        setenv("PATH", "/usr/bin", 1) || setenv("LANG", "C.UTF-8", 1) ||
        setenv("TZ", "UTC", 1) || setenv("MALLOC_ARENA_MAX", "1", 1) ||
        setenv("SEARXNG_SETTINGS_PATH", "/opt/searxng/settings.yml", 1)) unavailable();

    const struct sockaddr_in addr = { .sin_family = AF_INET, .sin_port = htons(8888),
                                      .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
    const int yes = 1;
    if (socket(AF_INET, SOCK_STREAM, 0) != 3 ||
        setsockopt(3, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes)) ||
        bind(3, (const struct sockaddr *)&addr, sizeof(addr)) || listen(3, 16)) unavailable();
    filesystem();
    syscalls();
    execl(PYTHON, PYTHON, "-I", "-B", "/opt/searxng/server.py", (char *)NULL);
    unavailable();
}
