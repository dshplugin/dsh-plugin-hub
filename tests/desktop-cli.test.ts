/**
 * DSH Plugin Hub — the community plugin marketplace for DeepSeek Harness.
 * Website: https://dsh-plugin.org
 * GitHub: https://github.com/dshplugin/dsh-plugin-hub
 *
 * 打包桌面端（Electron）CLI 引导脚本的路径推导测试：
 * 宿主入口落在 app.asar 内时，必须找到官方引导脚本 desktop-cli.js，
 * 才能按内置终端/官方插件页同一条路径调起打包 CLI，而不是回退 PATH 上的 dsh。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  asciiDesktopInvocation,
  desktopCliBootstrap,
  hasNonAsciiPath,
  hostSpawnMarker,
  rebaseUnderJunction,
} from '../src/server/services/install/task-queue.ts'

/** 造一个临时 asar 目录树，返回其 app.asar 根路径；调用方负责清理。 */
function makeAsar(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-asar-'))
  const asar = join(root, 'app.asar')
  for (const rel of files) {
    const full = join(asar, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, '')
  }
  return asar
}

test('desktopCliBootstrap: 从宿主入口反推同级引导脚本（resources/app.asar/lib/desktop-cli.js）', () => {
  const asar = makeAsar(['lib/desktop-cli.js', 'node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'])
  try {
    const entry = join(asar, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')
    assert.equal(desktopCliBootstrap(entry), join(asar, 'lib', 'desktop-cli.js'))
  } finally {
    rmSync(join(asar, '..'), { recursive: true, force: true })
  }
})

test('desktopCliBootstrap: 认 dsh/ 子目录布局（app.asar/dsh/lib/desktop-cli.js）', () => {
  const asar = makeAsar(['dsh/lib/desktop-cli.js', 'dsh/node_modules/@deepseek-ai/dsh/lib/bin.js'])
  try {
    const entry = join(asar, 'dsh', 'lib', 'index.js')
    assert.equal(desktopCliBootstrap(entry), join(asar, 'dsh', 'lib', 'desktop-cli.js'))
  } finally {
    rmSync(join(asar, '..'), { recursive: true, force: true })
  }
})

test('desktopCliBootstrap: 认 DeepSeek Harness 0.2.x 布局（宿主包同目录的 cli.js）', () => {
  // 宿主入口 = @deepseek-ai/dsh-desktop-host/lib/index.js，保留档 CLI 就是它同目录的 cli.js
  const asar = makeAsar([
    'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js',
    'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js',
  ])
  try {
    const entry = join(asar, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')
    assert.equal(
      desktopCliBootstrap(entry),
      join(asar, 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'),
    )
  } finally {
    rmSync(join(asar, '..'), { recursive: true, force: true })
  }
})

test('desktopCliBootstrap: 布局不认识时返回 null，调用方回退原逻辑', () => {
  // asar 内没有引导脚本（官方改版）：不猜路径，交给 PATH 上的 dsh
  const asar = makeAsar(['node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js'])
  try {
    assert.equal(desktopCliBootstrap(join(asar, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'index.js')), null)
  } finally {
    rmSync(join(asar, '..'), { recursive: true, force: true })
  }
  // 非打包场景（源码/dev 运行）：干脆不进入桌面分支
  assert.equal(desktopCliBootstrap('/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js'), null)
  assert.equal(desktopCliBootstrap(join(tmpdir(), 'app.asar.bak', 'lib', 'index.js')), null)
})

test('hasNonAsciiPath: 识别中文/日文等非 ASCII 安装目录', () => {
  assert.equal(hasNonAsciiPath('D:\\新建文件夹\\DeepSeek Harness.exe'), true)
  assert.equal(hasNonAsciiPath('C:\\Users\\张三\\AppData\\Local\\Temp'), true)
  assert.equal(hasNonAsciiPath('D:\\DSH\\DeepSeek Harness.exe'), false)
  assert.equal(hasNonAsciiPath('/opt/homebrew/bin/dsh'), false)
})

test('rebaseUnderJunction: 把应用目录下的 exe 与引导脚本映射到 ASCII 联接路径', () => {
  const appDir = '/Users/test/新建文件夹'
  const junction = '/tmp/dsh-plugin-hub-ascii/abc123'
  const file = join(appDir, 'DeepSeek Harness.exe')
  const bootstrap = join(appDir, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
  assert.equal(rebaseUnderJunction(appDir, junction, file), join(junction, 'DeepSeek Harness.exe'))
  assert.equal(
    rebaseUnderJunction(appDir, junction, bootstrap),
    join(junction, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js'),
  )
  // 不在应用目录下的路径不映射
  assert.equal(rebaseUnderJunction(appDir, junction, appDir), null)
  assert.equal(rebaseUnderJunction(appDir, junction, '/other/app/file.js'), null)
})

test('asciiDesktopInvocation: 非 Windows 环境不做联接映射', () => {
  if (process.platform !== 'win32') {
    assert.equal(asciiDesktopInvocation('/中文/DeepSeek Harness.exe', '/中文/resources/app.asar/lib/cli.js'), null)
  }
})

test('hostSpawnMarker: 仅「宿主自身入口起不来」打标', () => {
  const hostExe = { file: 'D:\\DSH\\DSH Desktop\\DSH Desktop.exe', prefixArgs: [], cwd: '.', useShell: false }
  assert.equal(
    hostSpawnMarker(hostExe, Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' })),
    '[host-spawn] the DSH host could not be launched (D:\\DSH\\DSH Desktop\\DSH Desktop.exe: ENOENT)')
  // PATH 上的 dsh / 全局 npm 各有自己的标记，不重复打
  assert.equal(hostSpawnMarker({ file: 'dsh', prefixArgs: [], cwd: '.', useShell: true }, Object.assign(new Error('x'), { code: 'ENOENT' })), null)
  assert.equal(hostSpawnMarker({ file: 'npm', prefixArgs: [], cwd: '.', useShell: true }, Object.assign(new Error('x'), { code: 'ENOENT' })), null)
  // 其他错误码不算「起不来」
  assert.equal(hostSpawnMarker(hostExe, Object.assign(new Error('x'), { code: 'EACCES' })), null)
  assert.equal(hostSpawnMarker(hostExe, new Error('boom')), null)
  assert.equal(hostSpawnMarker(hostExe, null), null)
})
