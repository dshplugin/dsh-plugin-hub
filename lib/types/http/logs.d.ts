import { type WebRoute, type WebServerService } from './shared.ts';
/**
 * AppleScript 字符串字面量里的转义：反斜杠先转，再转双引号。
 *
 * 起始目录来自设置里的 `logPath`（用户可填任意字符串），不转义时一个 `"`
 * 就会让 `POSIX file "…"` 提前闭合，osascript 直接语法报错。
 */
export declare function appleScriptLiteral(value: string): string;
/**
 * PowerShell 单引号字符串字面量：内部的 `'` 写两遍（PS 唯一的转义规则）。
 * 不这么做时 `C:\Users\O'Brien\logs` 会在 `O` 处闭合，整段脚本解析失败。
 */
export declare function powerShellLiteral(value: string): string;
/**
 * 目录选择器的启动命令。
 *
 * Windows 走 `-EncodedCommand`（UTF-16LE + base64）：脚本不再经过命令行引用，
 * 只剩 PowerShell 自己的单引号规则要处理，路径里的 `"`、空格、`&`、`^` 都不再危险。
 * 另外两个平台本来就是 argv 传递，`zenity` 连引号都不需要。
 */
export declare function logDirPickerInvocation(platform: NodeJS.Platform, startDir: string, title: string): {
    bin: string;
    args: string[];
};
export declare function registerLogsRoutes(webServer: WebServerService, profile: string): WebRoute[];
