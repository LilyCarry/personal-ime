/*
 * 零黑框、亚毫秒级 Windows Rime Lua <-> 本地 AI 推理服务 TCP 桥接库（持久长连接复用版）
 * 编译: gcc -shared -O2 rime/bridge/ime_bridge.c "C:\Program Files\Rime\weasel-0.17.4\rime.dll" -lws2_32 -o ime_bridge.dll
 */

#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef struct lua_State lua_State;
typedef int (*lua_CFunction)(lua_State *L);

extern void lua_createtable(lua_State *L, int narr, int nrec);
extern void lua_setfield(lua_State *L, int idx, const char *k);
extern void lua_pushcclosure(lua_State *L, lua_CFunction fn, int n);
extern const char *lua_tolstring(lua_State *L, int idx, size_t *len);
extern const char *lua_pushlstring(lua_State *L, const char *s, size_t len);
extern void lua_pushnil(lua_State *L);
extern long long lua_tointegerx(lua_State *L, int idx, int *isnum);

static CRITICAL_SECTION g_lock;
static LONG g_lock_state = 0; /* 0=uninit, 1=initing, 2=ready */

static SOCKET g_sock = INVALID_SOCKET;
static char g_host[64] = {0};
static int g_port = 0;

static void ensure_init(void) {
    if (InterlockedCompareExchange(&g_lock_state, 1, 0) == 0) {
        InitializeCriticalSection(&g_lock);
        WSADATA wsa;
        WSAStartup(MAKEWORD(2, 2), &wsa);
        InterlockedExchange(&g_lock_state, 2);
    } else {
        while (InterlockedCompareExchange(&g_lock_state, 2, 2) != 2) {
            Sleep(0);
        }
    }
}

static void close_cached_socket(void) {
    if (g_sock != INVALID_SOCKET) {
        closesocket(g_sock);
        g_sock = INVALID_SOCKET;
    }
}

static SOCKET connect_with_timeout(const char *host, int port, int connect_ms) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (s == INVALID_SOCKET) return INVALID_SOCKET;

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((u_short)port);
    if (inet_pton(AF_INET, host, &addr.sin_addr) != 1) {
        closesocket(s);
        return INVALID_SOCKET;
    }

    u_long nonblock = 1;
    ioctlsocket(s, FIONBIO, &nonblock);

    int rc = connect(s, (struct sockaddr *)&addr, sizeof(addr));
    if (rc == SOCKET_ERROR) {
        int err = WSAGetLastError();
        if (err != WSAEWOULDBLOCK) {
            closesocket(s);
            return INVALID_SOCKET;
        }
        fd_set wfds, efds;
        FD_ZERO(&wfds);
        FD_ZERO(&efds);
        FD_SET(s, &wfds);
        FD_SET(s, &efds);
        struct timeval tv;
        tv.tv_sec = connect_ms / 1000;
        tv.tv_usec = (connect_ms % 1000) * 1000;
        int sel = select(0, NULL, &wfds, &efds, &tv);
        if (sel <= 0 || FD_ISSET(s, &efds) || !FD_ISSET(s, &wfds)) {
            closesocket(s);
            return INVALID_SOCKET;
        }
        int so_err = 0;
        int so_len = sizeof(so_err);
        getsockopt(s, SOL_SOCKET, SO_ERROR, (char *)&so_err, &so_len);
        if (so_err != 0) {
            closesocket(s);
            return INVALID_SOCKET;
        }
    }

    u_long blocking = 0;
    ioctlsocket(s, FIONBIO, &blocking);
    int nodelay = 1;
    setsockopt(s, IPPROTO_TCP, TCP_NODELAY, (const char *)&nodelay, sizeof(nodelay));
    int keepalive = 1;
    setsockopt(s, SOL_SOCKET, SO_KEEPALIVE, (const char *)&keepalive, sizeof(keepalive));
    return s;
}

static size_t roundtrip_line(
    SOCKET s,
    const char *payload,
    size_t payload_len,
    int timeout_ms,
    char *buf,
    size_t buf_cap,
    int *out_timed_out
) {
    *out_timed_out = 0;
    DWORD rcv_to = (DWORD)timeout_ms;
    setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, (const char *)&rcv_to, sizeof(rcv_to));
    setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, (const char *)&rcv_to, sizeof(rcv_to));

    size_t sent = 0;
    while (sent < payload_len) {
        int n = send(s, payload + sent, (int)(payload_len - sent), 0);
        if (n <= 0) {
            if (n < 0 && WSAGetLastError() == WSAETIMEDOUT) {
                *out_timed_out = 1;
            }
            return 0;
        }
        sent += (size_t)n;
    }
    if (send(s, "\n", 1, 0) != 1) {
        if (WSAGetLastError() == WSAETIMEDOUT) {
            *out_timed_out = 1;
        }
        return 0;
    }

    size_t total = 0;
    char *nl = NULL;
    while (total < buf_cap - 1) {
        int n = recv(s, buf + total, (int)(buf_cap - 1 - total), 0);
        if (n <= 0) {
            if (n < 0 && WSAGetLastError() == WSAETIMEDOUT) {
                *out_timed_out = 1;
            }
            return 0;
        }
        nl = (char *)memchr(buf + total, '\n', (size_t)n);
        total += (size_t)n;
        if (nl != NULL) break;
    }
    if (nl == NULL) {
        /* Line exceeded buffer without newline; caller must close socket to prevent desync */
        return 0;
    }
    total = (size_t)(nl - buf);
    while (total > 0 && buf[total - 1] == '\r') {
        total--;
    }
    return total;
}

/* Lua: ime_bridge.query(host, port, json_line, timeout_ms) -> response_line or nil */
static int l_query(lua_State *L) {
    ensure_init();
    size_t host_len = 0, payload_len = 0;
    const char *host = lua_tolstring(L, 1, &host_len);
    int port = (int)lua_tointegerx(L, 2, NULL);
    const char *payload = lua_tolstring(L, 3, &payload_len);
    int timeout_ms = (int)lua_tointegerx(L, 4, NULL);
    if (!host || !payload || port <= 0 || host_len >= sizeof(g_host)) {
        lua_pushnil(L);
        return 1;
    }
    if (timeout_ms <= 0) timeout_ms = 300;

    char buf[16384];
    size_t total = 0;

    EnterCriticalSection(&g_lock);
    if (g_sock != INVALID_SOCKET && (g_port != port || strcmp(g_host, host) != 0)) {
        close_cached_socket();
    }

    for (int attempt = 0; attempt < 2; attempt++) {
        int was_cached = (g_sock != INVALID_SOCKET);
        if (g_sock == INVALID_SOCKET) {
            g_sock = connect_with_timeout(host, port, 15);
            if (g_sock == INVALID_SOCKET) {
                break;
            }
            memcpy(g_host, host, host_len + 1);
            g_port = port;
        }
        int timed_out = 0;
        total = roundtrip_line(g_sock, payload, payload_len, timeout_ms, buf, sizeof(buf), &timed_out);
        if (total > 0) {
            break;
        }
        close_cached_socket();
        /* Only retry once if a stale cached socket disconnected cleanly (not on timeout or fresh connect) */
        if (!(attempt == 0 && was_cached && !timed_out)) {
            break;
        }
    }
    LeaveCriticalSection(&g_lock);

    if (total == 0) {
        lua_pushnil(L);
        return 1;
    }
    lua_pushlstring(L, buf, total);
    return 1;
}

__declspec(dllexport) int luaopen_ime_bridge(lua_State *L) {
    ensure_init();
    lua_createtable(L, 0, 1);
    lua_pushcclosure(L, l_query, 0);
    lua_setfield(L, -2, "query");
    return 1;
}
