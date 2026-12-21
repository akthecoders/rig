#define _GNU_SOURCE
#include <node_api.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#if defined(__APPLE__)
#include <sys/mount.h>
#elif defined(__linux__)
#include <linux/magic.h>
#include <linux/openat2.h>
#include <sys/syscall.h>
#include <sys/vfs.h>
#endif

static int confined_open(int root, const char *path, int flags) {
#if defined(__APPLE__) && defined(O_RESOLVE_BENEATH) && defined(O_NOFOLLOW_ANY)
    return openat(root, path, flags | O_CLOEXEC | O_NOFOLLOW_ANY | O_RESOLVE_BENEATH);
#elif defined(__linux__) && defined(SYS_openat2)
    struct open_how how = {
        .flags = flags | O_CLOEXEC,
        .resolve = RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS | RESOLVE_NO_XDEV,
    };
    return (int)syscall(SYS_openat2, root, path, &how, sizeof(how));
#else
    errno = ENOTSUP;
    return -1;
#endif
}

static bool same_local_mount(int root, int entry) {
#if defined(__APPLE__)
    struct statfs a, b;
    return fstatfs(root, &a) == 0 && fstatfs(entry, &b) == 0 &&
        (a.f_flags & MNT_LOCAL) && (b.f_flags & MNT_LOCAL) &&
        memcmp(&a.f_fsid, &b.f_fsid, sizeof(a.f_fsid)) == 0 &&
        strcmp(a.f_mntonname, b.f_mntonname) == 0;
#elif defined(__linux__)
    struct statfs fs;
    if (fstatfs(entry, &fs) != 0) return false;
    switch ((unsigned long)fs.f_type) {
        case EXT4_SUPER_MAGIC:
        case XFS_SUPER_MAGIC:
        case BTRFS_SUPER_MAGIC:
        case TMPFS_MAGIC:
        case OVERLAYFS_SUPER_MAGIC:
            return true; /* openat2 enforces the same mount, including bind mounts. */
        default:
            return false;
    }
#else
    return false;
#endif
}

static bool supported(int root) {
    if (!same_local_mount(root, root)) return false;
    int fd = confined_open(root, ".", O_RDONLY | O_DIRECTORY);
    if (fd < 0) return false;
    close(fd);
    /* Older Darwin kernels may silently ignore unfamiliar open flags. */
    fd = confined_open(root, "..", O_RDONLY | O_DIRECTORY);
    if (fd >= 0) {
        close(fd);
        return false;
    }
#if defined(__APPLE__) && defined(ENOTCAPABLE)
    if (errno == ENOTCAPABLE) return true;
#endif
#if defined(__APPLE__)
    return errno == EACCES;
#else
    return errno == EXDEV;
#endif
}

static bool regular_file(const struct stat *st) {
    if (!S_ISREG(st->st_mode) || st->st_nlink != 1) return false;
#if defined(__APPLE__) && defined(SF_DATALESS)
    if (st->st_flags & SF_DATALESS) return false;
#endif
    return true;
}

static int open_entry(int root, const char *path, bool directory, bool read_contents) {
    struct stat opened;
#if defined(__APPLE__) && defined(AT_RESOLVE_BENEATH) && defined(AT_SYMLINK_NOFOLLOW_ANY)
    /* Gate the open on ordinary entries. Its result is verified independently. */
    if (fstatat(root, path, &opened, AT_RESOLVE_BENEATH | AT_SYMLINK_NOFOLLOW_ANY | AT_SYMLINK_NOFOLLOW) != 0 ||
        !(directory ? S_ISDIR(opened.st_mode) : regular_file(&opened))) return -1;
#if defined(SF_DATALESS)
    if (opened.st_flags & SF_DATALESS) return -1;
#endif
#endif
    int flags = O_RDONLY | O_DIRECTORY;
    if (!directory) {
#if defined(__APPLE__)
        flags = O_EVTONLY | O_NONBLOCK | O_NOCTTY;
#elif defined(__linux__)
        flags = O_PATH;
#else
        return -1;
#endif
    }
    int fd = confined_open(root, path, flags);
    if (fd < 0) return -1;
    if (fstat(fd, &opened) != 0 ||
        !(directory ? S_ISDIR(opened.st_mode) : regular_file(&opened)) ||
        !same_local_mount(root, fd)) {
        close(fd);
        return -1;
    }
    if (directory || !read_contents) return fd;

    int read_flags = O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOCTTY;
#if defined(__linux__)
    /* Reopen the verified O_PATH regular file, never an unverified path. */
    char descriptor[64];
    snprintf(descriptor, sizeof(descriptor), "/proc/self/fd/%d", fd);
    int reader = open(descriptor, read_flags);
#else
    /* Darwin cannot reopen an O_EVTONLY descriptor with different access. */
#if defined(__APPLE__) && defined(O_UNIQUE)
    read_flags |= O_UNIQUE;
#endif
    int reader = confined_open(root, path, read_flags);
#endif
    close(fd);
    if (reader < 0) return -1;
    struct stat current;
    if (fstat(reader, &current) != 0 || !regular_file(&current) ||
        current.st_dev != opened.st_dev || current.st_ino != opened.st_ino ||
        !same_local_mount(root, reader)) {
        close(reader);
        return -1;
    }
    return reader;
}

static napi_value unavailable(napi_env env) {
    napi_throw_error(env, NULL, "Folder entry unavailable.");
    return NULL;
}

static napi_value ready(napi_env env, napi_callback_info info) {
    napi_value arg, result;
    size_t count = 1;
    int32_t root;
    if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok ||
        count != 1 || napi_get_value_int32(env, arg, &root) != napi_ok || root < 0 ||
        napi_get_boolean(env, supported(root), &result) != napi_ok) return unavailable(env);
    return result;
}

static bool safe_relative_path(const char *name) {
    if (!strcmp(name, ".")) return true;
    const char *part = name;
    for (const char *p = name; ; ++p) {
        if (*p != '/' && *p != '\0') continue;
        if (p == part || *part == '.') return false;
        if (*p == '\0') return true;
        part = p + 1;
    }
}

static napi_value entry(napi_env env, napi_callback_info info) {
    napi_value args[4], result;
    size_t count = 4, length;
    char path[768];
    int32_t root;
    bool directory, read_contents;
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 4 ||
        napi_get_value_int32(env, args[0], &root) != napi_ok || root < 0 ||
        napi_get_value_string_utf8(env, args[1], NULL, 0, &length) != napi_ok ||
        length >= sizeof(path) ||
        napi_get_value_string_utf8(env, args[1], path, sizeof(path), &length) != napi_ok ||
        strlen(path) != length || !safe_relative_path(path) ||
        napi_get_value_bool(env, args[2], &directory) != napi_ok ||
        napi_get_value_bool(env, args[3], &read_contents) != napi_ok) return unavailable(env);
    int fd = open_entry(root, path, directory, read_contents);
    if (fd < 0) return unavailable(env);
    if (napi_create_int32(env, fd, &result) != napi_ok) {
        close(fd);
        return unavailable(env);
    }
    return result;
}

/* Check spelling on the already confined descriptors. A successful open
 * alone cannot distinguish case or normalization aliases on every volume.
 * No sibling enumeration or absolute pathname crosses the JS boundary. */
static bool exact_relative_path(int root, int child, const char *relative) {
#if (defined(__APPLE__) && defined(F_GETPATH)) || defined(__linux__)
    char parent[PATH_MAX] = {0}, opened[PATH_MAX] = {0};
#if defined(__APPLE__)
    if (fcntl(root, F_GETPATH, parent) < 0 || fcntl(child, F_GETPATH, opened) < 0) return false;
#else
    int descriptors[] = {root, child};
    char *paths[] = {parent, opened};
    for (int i = 0; i < 2; ++i) {
        char link[64];
        snprintf(link, sizeof(link), "/proc/self/fd/%d", descriptors[i]);
        ssize_t count = readlink(link, paths[i], PATH_MAX);
        if (count <= 0 || count >= PATH_MAX) return false;
        paths[i][count] = '\0';
    }
#endif
    if (!memchr(parent, '\0', sizeof(parent)) || !memchr(opened, '\0', sizeof(opened))) return false;
    size_t prefix = strlen(parent);
    return parent[0] == '/' && !strncmp(parent, opened, prefix) && opened[prefix] == '/' &&
        !strcmp(opened + prefix + 1, relative);
#else
    return false;
#endif
}

static napi_value exact_path(napi_env env, napi_callback_info info) {
    napi_value args[3], result;
    size_t count = 3, length;
    int32_t root, child;
    char path[768];
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || count != 3 ||
        napi_get_value_int32(env, args[0], &root) != napi_ok || root < 0 ||
        napi_get_value_int32(env, args[1], &child) != napi_ok || child < 0 ||
        napi_get_value_string_utf8(env, args[2], NULL, 0, &length) != napi_ok || length >= sizeof(path) ||
        napi_get_value_string_utf8(env, args[2], path, sizeof(path), &length) != napi_ok ||
        strlen(path) != length || !safe_relative_path(path)) return unavailable(env);
    bool exact = exact_relative_path(root, child, path);
    if (napi_get_boolean(env, exact, &result) != napi_ok) return unavailable(env);
    return result;
}

static napi_value names(napi_env env, napi_callback_info info) {
    enum { SCAN_LIMIT = 512 };
    napi_value arg, result, values, value;
    size_t count = 1;
    int32_t fd;
    if (napi_get_cb_info(env, info, &count, &arg, NULL, NULL) != napi_ok ||
        count != 1 || napi_get_value_int32(env, arg, &fd) != napi_ok || fd < 0 ||
        napi_create_object(env, &result) != napi_ok ||
        napi_create_array(env, &values) != napi_ok) return unavailable(env);
    int listing = openat(fd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (listing < 0) return unavailable(env);
    DIR *dir = fdopendir(listing);
    if (dir == NULL) {
        close(listing);
        return unavailable(env);
    }
    bool truncated = false;
    int scanned = 0;
    uint32_t visible = 0;
    for (;;) {
        errno = 0;
        struct dirent *item = readdir(dir);
        if (item == NULL) {
            if (errno != 0) goto fail;
            break;
        }
        if (++scanned > SCAN_LIMIT) {
            truncated = true;
            break;
        }
        if (item->d_name[0] == '.' ||
            (item->d_type != DT_REG && item->d_type != DT_DIR && item->d_type != DT_UNKNOWN)) continue;
        /* Return raw names to distinguish invalid UTF-8 from literal replacement characters. */
        if (napi_create_buffer_copy(env, strlen(item->d_name), item->d_name, NULL, &value) != napi_ok ||
            napi_set_element(env, values, visible++, value) != napi_ok) goto fail;
    }
    closedir(dir);
    if (napi_set_named_property(env, result, "names", values) != napi_ok ||
        napi_get_boolean(env, truncated, &value) != napi_ok ||
        napi_set_named_property(env, result, "truncated", value) != napi_ok) return unavailable(env);
    return result;

fail:
    closedir(dir);
    return unavailable(env);
}

NAPI_MODULE_INIT() {
    napi_property_descriptor methods[] = {
        { .utf8name = "ready", .method = ready },
        { .utf8name = "openEntry", .method = entry },
        { .utf8name = "exactPath", .method = exact_path },
        { .utf8name = "names", .method = names },
    };
    if (napi_define_properties(env, exports, sizeof(methods) / sizeof(*methods), methods) != napi_ok) {
        return unavailable(env);
    }
    return exports;
}
