#!/usr/bin/env node
/**
 * 每日线路实测：
 *  1) 逐个加载 vendor 里的子源，在模拟洛雪环境里真实取链 → 得到「子源 × 平台」矩阵
 *  2) 加载合并后的 source/lx-music-merged-v1.js，端到端取链 → 得到「合并源 × 平台」结果
 *  3) 结果写入 status.json，并用 --write 时更新 README 的检测区块
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

process.on('uncaughtException', (e) => { console.log('[check][uncaught]', (e && e.message) || e) })
process.on('unhandledRejection', (e) => { console.log('[check][unhandled]', (e && e.message) || e) })

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WRITE = process.argv.includes('--write')
const SOURCES = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'sources.json'), 'utf8'))
const MERGED_FILE = path.join(ROOT, 'source', 'lx-music-merged-v1.js')
const STATUS_FILE = path.join(ROOT, 'status.json')
const README_FILE = path.join(ROOT, 'README.md')

const PLATFORMS = ['wy', 'tx', 'kw', 'kg', 'mg', 'qs']
const TEST_QUALITY = '320k'

// 固定检测曲目：周杰伦《晴天》（各平台 ID 取公开可查值；找不到也会走同名匹配兜底）
const SAMPLES = {
  wy: { songmid: '186016', id: '186016', name: '晴天', singer: '周杰伦', albumName: '叶惠美', interval: '04:29' },
  tx: { songmid: '0039MnYb0qxYhV', strMediaMid: '0039MnYb0qxYhV', songmid2: '0039MnYb0qxYhV', name: '晴天', singer: '周杰伦', albumName: '叶惠美', interval: '04:29' },
  kw: { songmid: '156483', id: '156483', name: '晴天', singer: '周杰伦', interval: '04:29' },
  kg: {
    hash: '4C1422690F23FBF67EB21DFDF0C4D841', name: '晴天 (Live)', singer: '周杰伦', interval: '04:21',
    _types: { '128k': { hash: '4C1422690F23FBF67EB21DFDF0C4D841' }, '320k': { hash: '25818C3E9080BE22F2997241F28F0D5E' } }
  },
  mg: { copyrightId: '60054702156', songmid: '60054702156', name: '晴天', singer: '周杰伦', interval: '04:29' },
  qs: { trackId: '7399984682362492451', id: '7399984682362492451', name: '晴天', singer: '周杰伦', interval: '04:29' }
}

function makeLxSkeleton() {
  const callbacks = { inited: null }
  const lx = {
    EVENT_NAMES: { request: 'request', inited: 'inited', updateAlert: 'updateAlert' },
    on(ev, fn) { if (ev === 'request') callbacks.request = fn; },
    send(ev, data) { if (ev === 'inited' && callbacks.inited) callbacks.inited(data); },
    request(url, opts, cb) {
      const headers = Object.assign({}, (opts && opts.headers) || {})
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), Math.min((opts && opts.timeout) || 9000, 15000))
      fetch(url, { method: (opts && opts.method) || 'GET', headers, body: opts && opts.body, signal: ctl.signal, redirect: 'follow' })
        .then(async (r) => {
          const text = await r.text()
          clearTimeout(t)
          cb(null, { statusCode: r.status, headers: Object.fromEntries(r.headers), body: text }, text)
        })
        .catch((e) => { clearTimeout(t); cb(e, null, null) })
      return () => ctl.abort()
    },
    currentScriptInfo: { name: '', version: '', author: '', description: '', homepage: '', rawScript: '' },
    env: 'desktop',
    utils: {
      crypto: {
        md5: (s) => crypto.createHash('md5').update(String(s)).digest('hex'),
        randomBytes: (n) => crypto.randomBytes(n),
        aesEncrypt: (b) => Buffer.from(String(b || '')),
        rsaEncrypt: (b) => Buffer.from(String(b || ''))
      },
      buffer: { from: (d, e) => Buffer.from(d, e), bufToString: (b, e) => Buffer.from(b).toString(e) },
      zlib: { inflate: (b) => b, deflate: (b) => b }
    }
  }
  lx.__callbacks = callbacks
  return lx
}

function loadScript(code, filename, timeoutMs = 15000) {
  const lx = makeLxSkeleton()
  let initedData = null
  lx.__callbacks.inited = (d) => { initedData = d }
  const sandbox = {
    lx, console: { log() {}, error() {}, warn() {}, info() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    Buffer, URL, TextEncoder, TextDecoder, AbortController, fetch, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64')
  }
  sandbox.globalThis = sandbox
  sandbox.self = sandbox
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox, { filename, timeout: timeoutMs })
  return { handler: lx.__callbacks.request, sources: (initedData && initedData.sources) || {}, status: !!(initedData && initedData.status) }
}

function normalize(r) {
  if (typeof r === 'string' && r) return r
  if (r && typeof r === 'object' && typeof r.url === 'string' && r.url) return r.url
  return null
}

async function verifyUrl(url) {
  try {
    const ctl = new AbortController()
    const t = setTimeout(() => ctl.abort(), 8000)
    const r = await fetch(url, { headers: { Range: 'bytes=0-2047', 'User-Agent': 'Mozilla/5.0' }, signal: ctl.signal })
    clearTimeout(t)
    const buf = Buffer.from(await r.arrayBuffer())
    if (![200, 206].includes(r.status) || buf.length < 256) return { verified: false, status: r.status, bytes: buf.length }
    const magic = buf.slice(0, 4).toString('latin1')
    const isAudio = magic.startsWith('ID3') || magic.startsWith('fLaC') || magic.startsWith('OggS') || buf.slice(0, 2).toString('latin1') === 'RIFF' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) || buf.slice(4, 8).toString('latin1') === 'ftyp'
    return { verified: isAudio, status: r.status, bytes: buf.length }
  } catch (e) {
    return { verified: false, status: 0, error: e.message }
  }
}

async function testOne(handler, platform, quality) {
  const t0 = Date.now()
  try {
    const r = await Promise.race([
      Promise.resolve().then(() => handler({ source: platform, action: 'musicUrl', info: { type: quality, musicInfo: SAMPLES[platform] } })),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout 30s')), 30000))
    ])
    const url = normalize(r)
    if (!url) throw new Error('empty result')
    return { ok: true, ms: Date.now() - t0, host: safeHost(url), url }
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String((e && e.message) || e).slice(0, 160) }
  }
}

function safeHost(u) {
  try { return new URL(u).host } catch { return '?' }
}

async function runPool(items, limit, worker) {
  const out = new Array(items.length)
  let i = 0
  async function next() {
    while (i < items.length) {
      const idx = i++
      out[idx] = await worker(items[idx], idx)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next))
  return out
}

function nowBeijing() {
  const d = new Date(Date.now() + 8 * 3600 * 1000)
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' (北京时间)'
}

async function main() {
  const started = Date.now()
  // ---------- 1) 子源矩阵 ----------
  const jobs = []
  for (const s of SOURCES) {
    const code = fs.readFileSync(path.join(ROOT, s.file), 'utf8')
    let loaded
    try { loaded = loadScript(code, s.file) } catch (e) { loaded = { handler: null, sources: {}, err: e.message } }
    for (const p of PLATFORMS) {
      const meta = loaded.sources[p]
      if (!loaded.handler || !meta) { jobs.push({ provider: s, platform: p, skip: true }); continue }
      const qs = meta.qualitys || []
      const q = qs.includes(TEST_QUALITY) ? TEST_QUALITY : (qs.includes('128k') ? '128k' : qs[0])
      jobs.push({ provider: s, platform: p, skip: false, handler: loaded.handler, quality: q })
    }
  }
  console.log(`[check] 子源矩阵：${SOURCES.length} 个子源 × ${PLATFORMS.length} 个平台，并发 5 ...`)
  const results = await runPool(jobs, 5, async (j) => {
    if (j.skip) return { ...j, result: null }
    const result = await testOne(j.handler, j.platform, j.quality)
    if (result.ok) {
      const v = await verifyUrl(result.url)
      result.verified = v.verified
      result.httpStatus = v.status
      if (!v.verified) result.error = 'URL 无法通过音频探测(' + (v.status || v.error || '') + ')'
    }
    const tag = result.ok ? (result.verified ? 'OK+ ' : 'URL?') : 'FAIL'
    console.log(`  ${j.provider.key.padEnd(12)} ${j.platform} ${j.quality}  ${tag} ${result.ms}ms ${result.ok ? result.host : result.error}`)
    return { ...j, result }
  })

  const matrix = {}
  for (const s of SOURCES) matrix[s.key] = {}
  for (const r of results) {
    matrix[r.provider.key][r.platform] = r.result ? (r.result.ok ? { ok: true, verified: !!r.result.verified, ms: r.result.ms, host: r.result.host } : { ok: false, error: r.result.error }) : null
  }

  // ---------- 2) 合并源端到端 ----------
  const mergedCode = fs.readFileSync(MERGED_FILE, 'utf8')
  const merged = loadScript(mergedCode, 'merged.js')
  console.log('[check] 合并源端到端：')
  const mergedRes = {}
  for (const p of PLATFORMS) {
    if (!merged.sources[p]) { mergedRes[p] = { ok: false, error: 'not declared' }; continue }
    const r = await testOne(merged.handler, p, TEST_QUALITY)
    let verified = null
    if (r.ok) verified = await verifyUrl(r.url)
    mergedRes[p] = { ok: r.ok, ms: r.ms, host: r.host, verified: verified ? verified.verified : false, httpStatus: verified ? verified.status : 0, error: r.error }
    console.log(`  merged ${p} ${TEST_QUALITY}  ${r.ok ? 'OK ' : 'FAIL'} ${r.ms}ms  ${r.ok ? r.host + ' verified=' + mergedRes[p].verified : r.error}`)
  }

  const status = {
    checkedAt: nowBeijing(),
    checkedAtIso: new Date().toISOString(),
    elapsedSec: Math.round((Date.now() - started) / 1000),
    quality: TEST_QUALITY,
    sample: '周杰伦 - 晴天',
    providers: SOURCES.map((s) => ({ key: s.key, name: s.name, file: s.file })),
    matrix,
    merged: mergedRes
  }
  if (WRITE) {
    fs.writeFileSync(STATUS_FILE, JSON.stringify(status, null, 2))
    updateReadme(status)
    console.log('[check] 已写入 status.json 并更新 README')
  } else {
    console.log(JSON.stringify(status, null, 2))
  }
  const okCount = Object.values(mergedRes).filter((x) => x.ok).length
  console.log(`[check] 完成：合并源 ${okCount}/${PLATFORMS.length} 平台可用，用时 ${status.elapsedSec}s`)
  if (okCount === 0) process.exitCode = 1
}

function updateReadme(status) {
  let md = fs.readFileSync(README_FILE, 'utf8')
  const startMark = '<!-- CHECK:START -->'
  const endMark = '<!-- CHECK:END -->'
  const a = md.indexOf(startMark)
  const b = md.indexOf(endMark)
  if (a < 0 || b < 0) throw new Error('README 缺少 CHECK 标记')

  const plats = PLATFORMS
  const lines = []
  lines.push(startMark)
  lines.push('')
  lines.push(`> 最近检测：**${status.checkedAt}** · 检测曲目：${status.sample} · 音质：${status.quality} · 耗时 ${status.elapsedSec}s`)
  lines.push('')
  lines.push('### 合并源端到端')
  lines.push('')
  lines.push('| 平台 | 结果 | 耗时 | 文件头校验 |')
  lines.push('|---|---|---|---|')
  const pn = { wy: '网易云', tx: 'QQ音乐', kw: '酷我', kg: '酷狗', mg: '咪咕', qs: '汽水' }
  for (const p of plats) {
    const r = status.merged[p]
    if (!r) continue
    lines.push(`| ${pn[p]} (${p}) | ${r.ok ? '✅ 可用' : '❌ 失败'} | ${r.ok ? r.ms + ' ms' : '—'} | ${r.ok ? (r.verified ? '✅ 音频' : '⚠️ 未通过') : '—'} |`)
  }
  lines.push('')
  lines.push('### 子源 × 平台 命中矩阵')
  lines.push('')
  lines.push('| 子源 | ' + plats.map((p) => pn[p]).join(' | ') + ' |')
  lines.push('|---|' + plats.map(() => ':---:').join('|') + '|')
  for (const s of status.providers) {
    const row = plats.map((p) => {
      const c = status.matrix[s.key][p]
      if (c === null) return '—'
      if (!c.ok) return '❌'
      return c.verified ? '✅' : '⚠️'
    })
    lines.push(`| ${s.name} | ${row.join(' | ')} |`)
  }
  lines.push('')
  lines.push('> 图例：✅ 取到链接且音频探测通过；⚠️ 拿到 URL 但探测失败（域名失效/非音频）；❌ 失败；— 该子源不支持此平台。详情见 `status.json`。')
  lines.push('')
  lines.push(endMark)

  md = md.slice(0, a) + lines.join('\n') + md.slice(b + endMark.length)
  fs.writeFileSync(README_FILE, md)
}

main().catch((e) => { console.error(e); process.exit(1) })