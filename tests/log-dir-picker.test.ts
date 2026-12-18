/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * 日志目录选择器的启动命令拼装（src/server/http/logs.ts）。
 *
 * 起始目录取自设置里的 `logPath`，用户可以填任意字符串，所以「路径里带引号」
 * 是合法输入而不是理论情形：`C:\Users\O'Brien\logs`、`/Users/x/my "work" dir`。
 * 未转义时 PowerShell / AppleScript 都会在引号处提前闭合、整段脚本解析失败，
 * 对话框不出现，接口静默回 cancelled —— 表现为「点了没反应」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appleScriptLiteral, logDirPickerInvocation, powerShellLiteral } from '../src/server/http/logs.ts'

test('powerShellLiteral: 单引号写成两个，其余原样', () => {
  assert.equal(powerShellLiteral("C:\\Users\\O'Brien\\logs"), "C:\\Users\\O''Brien\\logs")
  assert.equal(powerShellLiteral('C:\\Users\\plain\\logs'), 'C:\\Users\\plain\\logs')
  // 反斜杠在单引号字符串里不转义
  assert.equal(powerShellLiteral('C:\\a\\b\\'), 'C:\\a\\b\\')
})

test('appleScriptLiteral: 反斜杠先转义，双引号随后', () => {
  assert.equal(appleScriptLiteral('/Users/x/plain'), '/Users/x/plain')
  assert.equal(appleScriptLiteral('/Users/x/my "work" dir'), '/Users/x/my \\"work\\" dir')
  // 反斜杠必须转成两个，否则会把后面的引号转义掉
  assert.equal(appleScriptLiteral('a\\b'), 'a\\\\b')
})

test('win32: 走 -EncodedCommand，脚本不再经过命令行引用', () => {
  const { bin, args } = logDirPickerInvocation('win32', "C:\\Users\\O'Brien\\logs", 'pick')
  assert.equal(bin, 'powershell.exe')
  assert.ok(!args.includes('-Command'))
  const at = args.indexOf('-EncodedCommand')
  assert.notEqual(at, -1)
  const script = Buffer.from(args[at + 1]!, 'base64').toString('utf16le')
  // 路径原样进入脚本，单引号已双写 —— 这才是修复前会截断的位置
  assert.ok(script.includes("$f.SelectedPath = 'C:\\Users\\O''Brien\\logs'"), script)
  assert.ok(script.includes('System.Windows.Forms.FolderBrowserDialog'))
  // 编码后的参数不出现裸单引号，命令行的引用问题从根上消失
  assert.ok(!args[at + 1]!.includes("'"))
})

test('win32: 路径里的双引号与空格不再破坏脚本', () => {
  const dir = 'C:\\Users\\O\'Brien\\my "work" dir'
  const { args } = logDirPickerInvocation('win32', dir, 'pick')
  const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1]!, 'base64').toString('utf16le')
  assert.ok(script.includes("O''Brien"))
  assert.ok(script.includes('my "work" dir'))
})

test('darwin: 起始目录里的引号被转义，AppleScript 不会提前闭合', () => {
  const { bin, args } = logDirPickerInvocation('darwin', '/Users/x/my "work" dir', 'pick')
  assert.equal(bin, 'osascript')
  const line = args[1]!
  assert.ok(line.includes('POSIX file "/Users/x/my \\"work\\" dir"'), line)
})

test('linux: 路径按 argv 原样传递，zenity 不需要引号', () => {
  const dir = '/home/x/my "work" dir'
  const { bin, args } = logDirPickerInvocation('linux', dir, 'pick')
  assert.equal(bin, 'zenity')
  assert.ok(args.includes(`--filename=${dir}`))
  assert.ok(args.includes('--directory'))
})
