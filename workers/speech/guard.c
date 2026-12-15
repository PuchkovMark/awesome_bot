#define _GNU_SOURCE
#include <fcntl.h>
#include <linux/landlock.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <linux/audit.h>
#include <stddef.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>

// Путь, формат и параметры не принимаются из обращения. Исходник и результат — только каналы.
static void grant(int rules, const char *path, uint64_t access) {
    int fd = open(path, O_PATH | O_CLOEXEC);
    if (fd < 0) _exit(125);
    struct landlock_path_beneath_attr entry = { .allowed_access = access, .parent_fd = fd };
    if (syscall(SYS_landlock_add_rule, rules, LANDLOCK_RULE_PATH_BENEATH, &entry, 0)) _exit(125);
    close(fd);
}

static void isolate_network(void) {
    struct sock_filter code[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
#if defined(__x86_64__)
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0),
#elif defined(__aarch64__)
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_AARCH64, 1, 0),
#endif
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 4, 0),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_socket, 3, 0),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_connect, 2, 0),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_io_uring_setup, 1, 0),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | 1),
    };
    struct sock_fprog filter = {.len=sizeof(code)/sizeof(code[0]),.filter=code};
    if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &filter)) _exit(125);
}

int main(int argc, char **argv) {
    if (argc != 2) return 125;
    int decode = !strcmp(argv[1], "ogg") || !strcmp(argv[1], "mp3");
    if (!decode && strcmp(argv[1], "base") && strcmp(argv[1], "small")) return 125;
    const char *app = decode ? "/usr/bin/ffmpeg" : "/opt/speech/recognize";
    const struct rlimit zero = {0,0};
    const struct rlimit memory = {1900UL << 20,1900UL << 20};
    const pid_t parent = getppid();
    if (parent < 1 || prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent ||
        prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0) || setrlimit(RLIMIT_CORE,&zero) ||
        setrlimit(RLIMIT_FSIZE,&zero) || setrlimit(RLIMIT_AS,&memory)) return 125;
    if (syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION)<4) return 125;
    struct { uint64_t handled_access_fs, handled_access_net; } mask = { (1ULL<<15)-1,3 };
    int rules = syscall(SYS_landlock_create_ruleset, &mask, sizeof(mask), 0);
    if (rules<0) return 125;
    const uint64_t read = LANDLOCK_ACCESS_FS_READ_FILE;
    const uint64_t execute = read | LANDLOCK_ACCESS_FS_EXECUTE;
    grant(rules, app, execute);
    grant(rules, "/usr/lib", read | LANDLOCK_ACCESS_FS_READ_DIR);
    grant(rules, "/etc/ld.so.cache", read);
#if defined(__x86_64__)
    grant(rules, "/lib64/ld-linux-x86-64.so.2", execute);
#elif defined(__aarch64__)
    grant(rules, "/lib/ld-linux-aarch64.so.1", execute);
#else
#error Unsupported speech worker architecture
#endif
    if (!decode) grant(rules, "/opt/speech/lib", read | LANDLOCK_ACCESS_FS_READ_DIR);
    if (!decode) grant(rules, !strcmp(argv[1],"base") ? "/opt/speech/ggml-base.bin" :
                       "/opt/speech/ggml-small.bin",read);
    if (syscall(SYS_landlock_restrict_self, rules, 0)) return 125;
    close(rules);
    isolate_network();
    if (decode) {
        alarm(6);
        execl(app, app, "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "pipe",
              "-f", argv[1], "-threads", "1", "-err_detect", "explode", "-i", "pipe:0",
              "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000",
              "-f", "s16le", "-threads", "1", "pipe:1", (char *)NULL);
    } else {
        if (setenv("LD_LIBRARY_PATH", "/opt/speech/lib", 1)) return 125;
        alarm(135);
        execl(app, app, argv[1], (char *)NULL);
    }
    return 125;
}
