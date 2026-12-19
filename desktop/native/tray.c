// Win32 notification icon. Commands go only to the parent bridge via inherited
// pipes. No socket, project state, service credentials or browser runtime here.
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <wchar.h>

#define TRAY_EVENT (WM_APP + 1)
#define REMINDER (WM_APP + 2)
static NOTIFYICONDATAW icon;
static UINT taskbarCreated;
static DWORD lastOpen;
static int installed;
static WCHAR reminder[256];

static void emit(const char *command) {
    DWORD written;
    if (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), command, (DWORD)lstrlenA(command), &written, NULL))
        PostQuitMessage(0);
}

static BOOL installIcon(void) {
    icon.uFlags = NIF_ICON | NIF_TIP | NIF_MESSAGE;
    installed = Shell_NotifyIconW(NIM_ADD, &icon);
    return installed;
}

static void popup(HWND window) {
    POINT point;
    HMENU menu = CreatePopupMenu();
    if (!menu) return;
    AppendMenuW(menu, MF_STRING, 1, L"打开 LingFlow (&O)");
    AppendMenuW(menu, MF_STRING, 2, L"显示 / 隐藏桌宠 (&P)");
    AppendMenuW(menu, MF_SEPARATOR, 0, NULL);
    AppendMenuW(menu, MF_STRING, 3, L"仅保留后台桥接 (&B)");
    AppendMenuW(menu, MF_STRING, 4, L"退出 LingFlow (&Q)");
    SetMenuDefaultItem(menu, 1, FALSE);
    GetCursorPos(&point);
    SetForegroundWindow(window);
    int id = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
                            point.x, point.y, 0, window, NULL);
    DestroyMenu(menu);
    PostMessageW(window, WM_NULL, 0, 0);
    if (id == 1) emit("open\n");
    if (id == 2) emit("pet\n");
    if (id == 3) emit("background\n");
    if (id == 4) emit("quit\n");
}

// Synchronous handoff to the UI thread. The pipe closes if the bridge exits.
static DWORD WINAPI readBridge(LPVOID data) {
    HWND window = (HWND)data;
    char buffer[512], line[768];
    DWORD read, used = 0;
    while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), buffer, sizeof(buffer), &read, NULL) && read) {
        for (DWORD i = 0; i < read; i++) {
            if (buffer[i] == '\n') {
                line[used] = 0;
                if (!lstrcmpA(line, "close")) goto end;
                if (used > 1) {
                    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line + 1, -1, reminder, 256))
                        SendMessageW(window, REMINDER, line[0] == '1', 0);
                }
                used = 0;
            } else if (used + 1 < sizeof(line)) line[used++] = buffer[i];
        }
    }
end:
    PostMessageW(window, WM_CLOSE, 0, 0);
    return 0;
}

static LRESULT CALLBACK proc(HWND window, UINT message, WPARAM w, LPARAM l) {
    if (message == taskbarCreated && taskbarCreated) {
        if (!installIcon()) SetTimer(window, 1, 2000, NULL);
        return 0;
    }
    switch (message) {
    case WM_TIMER:
        if (installIcon()) KillTimer(window, 1);
        return 0;
    case TRAY_EVENT:
        if (l == WM_LBUTTONUP || l == NIN_SELECT || l == NIN_KEYSELECT) {
            DWORD now = GetTickCount();
            if (!lastOpen || now - lastOpen >= GetDoubleClickTime()) emit("open\n");
            lastOpen = now;
        } else if (l == WM_RBUTTONUP || l == WM_CONTEXTMENU) popup(window);
        return 0;
    case REMINDER:
        icon.uFlags = NIF_INFO;
        icon.dwInfoFlags = NIIF_INFO | (w ? NIIF_NOSOUND : 0);
        lstrcpynW(icon.szInfoTitle, L"LingFlow · 番茄钟", 64);
        lstrcpynW(icon.szInfo, reminder, 256);
        Shell_NotifyIconW(NIM_MODIFY, &icon);
        return 0;
    case WM_CLOSE:
        EndMenu();
        DestroyWindow(window);
        return 0;
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(window, message, w, l);
}

int WINAPI WinMain(HINSTANCE instance, HINSTANCE previous, LPSTR command, int show) {
    (void)previous; (void)command; (void)show;
    int argc;
    LPWSTR *args = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!args || argc != 2) return 1;
    HICON image = (HICON)LoadImageW(NULL, args[1], IMAGE_ICON, 0, 0, LR_LOADFROMFILE | LR_DEFAULTSIZE);
    LocalFree(args);
    if (!image) return 2;
    WNDCLASSW wc = {0};
    wc.hInstance = instance;
    wc.lpfnWndProc = proc;
    wc.lpszClassName = L"LingFlowTrayWindow";
    if (!RegisterClassW(&wc)) return 3;
    HWND window = CreateWindowW(wc.lpszClassName, L"LingFlow", WS_POPUP, 0,0,0,0, NULL,NULL,instance,NULL);
    if (!window) return 4;
    taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
    icon.cbSize = sizeof(icon);
    icon.hWnd = window;
    icon.uID = 1;
    icon.uCallbackMessage = TRAY_EVENT;
    icon.hIcon = image;
    lstrcpynW(icon.szTip, L"LingFlow", 128);
    if (!installIcon()) return 5;
    HANDLE reader = CreateThread(NULL, 0, readBridge, window, 0, NULL);
    if (reader) {
        CloseHandle(reader);
        emit("ready\n");
        MSG msg;
        while (GetMessageW(&msg, NULL, 0, 0) > 0) {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    if (installed) Shell_NotifyIconW(NIM_DELETE, &icon);
    DestroyIcon(image);
    return reader ? 0 : 6;
}
