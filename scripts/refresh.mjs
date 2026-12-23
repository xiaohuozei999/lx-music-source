#!/usr/bin/env node
/**
 * 拉取上游最新子源；有变化则替换 vendor/ 并重新 build。
 * 供 GitHub Actions 每日运行。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCES = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'sources.json'), 'utf8'))

let changed = 0
for (const s of SOURCES) {
  if (!s.upstream) continue
  try {
    const res = await fetch(s.upstream, { headers: { 'User-Agent': 'lx-merged-refresh' } })
    if (!res.ok) { console.log(`[refresh] ${s.key}: HTTP ${res.status}，跳过`); continue }
    const text = await res.text()
    if (text.length < 1000 || !/EVENT_NAMES/.test(text)) { console.log(`[refresh] ${s.key}: 返回内容不像音源脚本，跳过`); continue }
    const file = path.join(ROOT, s.file)
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    if (old === text) { console.log(`[refresh] ${s.key}: 无变化`); continue }
    fs.writeFileSync(file, text)
    changed++
    console.log(`[refresh] ${s.key}: 已更新 (${old.length} → ${text.length} 字节)`)
  } catch (e) {
    console.log(`[refresh] ${s.key}: 拉取失败 ${e.message}`)
  }
}

console.log(`[refresh] 共更新 ${changed} 个子源，重新构建...`)
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { stdio: 'inherit' })
console.log('[refresh] 完成')