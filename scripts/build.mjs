#!/usr/bin/env node
/**
 * 把 vendor/ 里的多个「明源」音源原样内嵌为一个合并音源。
 * 思路与 liuyunss/LX-source 的 juhe.js 相同：给每个子源一个独立的 lx 沙箱，
 * 收集它的 request 处理器与 sources 声明，再在顶层做并发竞速调度。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_FILE = path.join(ROOT, 'source', 'lx-music-merged-v1.js')
const sources = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'sources.json'), 'utf8'))

function metaOf(code, fallbackName) {
  // 读取脚本头部注释块里的 @name / @version / @author / @description
  const head = code.slice(0, 1200)
  const pick = (key) => {
    const m = head.match(new RegExp('@' + key + '\\s+([^\\n\\r\\*]+)'))
    return m ? m[1].trim().replace(/\*\//g, '').trim() : ''
  }
  return {
    name: pick('name') || fallbackName,
    version: pick('version') || '',
    author: pick('author') || '',
    description: pick('description') || ''
  }
}

const chunks = []
chunks.push(`/*!
 * @name 洛雪合并聚合源 (LX Merged Source)
 * @description 8 个明源合一：宇宙音源 / 轻量 / 溯音 / 幻音 / 非常刀 / 全豆要 / HYW / 星澜。同平台任一子源命中即返回。
 * @version 1.0.0
 * @author 本地整合（子源代码原样内嵌，版权归各原作者）
 * @homepage local
 * @license 仅供学习交流，请支持正版音乐
 */
var __realLx = globalThis.lx;
if (!__realLx || !__realLx.on || !__realLx.send) throw new Error('播放器未提供 LX 音源接口');
var __EVENT = __realLx.EVENT_NAMES;
var __loaded = [];
var __ALLOW = ['tx', 'wy', 'kw', 'kg', 'mg', 'qs'];
`)

for (const item of sources) {
  const file = path.join(ROOT, item.file)
  if (!fs.existsSync(file)) throw new Error('vendor 文件不存在: ' + item.file)
  const code = fs.readFileSync(file, 'utf8')
  const meta = metaOf(code, item.name)
  // 注意：vendor code 原样插入，不能放进模板字符串里（可能含反引号）
  chunks.push(`\n// ================= 子源: ${item.key} (原样内嵌, 版权归原作者 ${meta.author || '未知'}) =================\n`)
  chunks.push(';(function () {\n')
  chunks.push('  var __collected = { handler: null, sources: {} };\n')
  chunks.push('  var __saved = globalThis.lx;\n')
  chunks.push('  globalThis.lx = Object.assign({}, __saved, {\n')
  chunks.push('    on: function (n, h) { if (n === __EVENT.request) __collected.handler = h; },\n')
  chunks.push('    send: function (n, p) { if (n === __EVENT.inited && p && p.sources) __collected.sources = p.sources; },\n')
  chunks.push('    currentScriptInfo: ' + JSON.stringify({
    name: meta.name,
    version: meta.version,
    author: meta.author,
    description: meta.description.slice(0, 120),
    homepage: '',
    rawScript: ''
  }) + '\n')
  chunks.push('  });\n')
  chunks.push('  try {\n')
  chunks.push(code)
  chunks.push('\n  } catch (e) {\n')
  chunks.push('    try { console.log("[merged] 子源加载失败: ' + item.key + ' - " + (e && e.message)); } catch (_) {}\n')
  chunks.push('  } finally {\n')
  chunks.push('    globalThis.lx = __saved;\n')
  chunks.push('  }\n')
  chunks.push('  if (__collected.handler && __collected.sources && Object.keys(__collected.sources).length) {\n')
  chunks.push('    __loaded.push({ key: ' + JSON.stringify(item.key) + ', name: ' + JSON.stringify(meta.name) + ', handler: __collected.handler, sources: __collected.sources });\n')
  chunks.push('    try { console.log("[merged] 子源就绪: ' + item.key + ' [" + Object.keys(__collected.sources).join(",") + "]"); } catch (_) {}\n')
  chunks.push('  }\n')
  chunks.push('})();\n')
}

chunks.push(`
// ================= 聚合调度 =================
var __platformSubs = {};
for (var __i = 0; __i < __loaded.length; __i++) {
  var __s = __loaded[__i];
  var __ps = Object.keys(__s.sources);
  for (var __j = 0; __j < __ps.length; __j++) {
    var __p = __ps[__j];
    var __meta = __s.sources[__p] || {};
    if (__ALLOW.indexOf(__p) < 0) continue;
    // 只调度 musicUrl 能力，其余动作（lyric/pic/search）不并入
    if (__meta.actions && __meta.actions.indexOf('musicUrl') < 0) continue;
    if (!__platformSubs[__p]) __platformSubs[__p] = [];
    __platformSubs[__p].push(__s);
  }
}

function __mergeSources() {
  var merged = {};
  for (var __i = 0; __i < __loaded.length; __i++) {
    var __s = __loaded[__i];
    var __entries = Object.entries(__s.sources);
    for (var __j = 0; __j < __entries.length; __j++) {
      var __p = __entries[__j][0];
      var __meta = __entries[__j][1] || {};
      if (__ALLOW.indexOf(__p) < 0) continue;
      if (__meta.actions && __meta.actions.indexOf('musicUrl') < 0) continue;
      if (!merged[__p]) merged[__p] = { name: __meta.name || __p, type: 'music', actions: ['musicUrl'], qualitys: [] };
      var __qs = __meta.qualitys || [];
      for (var __k = 0; __k < __qs.length; __k++) {
        if (merged[__p].qualitys.indexOf(__qs[__k]) < 0) merged[__p].qualitys.push(__qs[__k]);
      }
    }
  }
  return merged;
}

function __probe(__url) {
  return new Promise(function (resolve) {
    var __done = false;
    var __t = setTimeout(function () { if (!__done) { __done = true; resolve(false); } }, 6000);
    try {
      __realLx.request(__url, { method: 'GET', headers: { Range: 'bytes=0-2047', 'User-Agent': 'Mozilla/5.0' }, timeout: 6000 }, function (__err, __resp) {
        if (__done) return;
        __done = true;
        clearTimeout(__t);
        if (__err || !__resp) return resolve(false);
        var __sc = __resp.statusCode || 0;
        if (__sc !== 200 && __sc !== 206) return resolve(false);
        var __h = __resp.headers || {};
        var __ct = String(__h['content-type'] || __h['Content-Type'] || '').toLowerCase();
        if (__ct && (__ct.indexOf('text/html') >= 0 || __ct.indexOf('application/json') >= 0 || __ct.indexOf('text/plain') >= 0)) return resolve(false);
        resolve(true);
      });
    } catch (e) { if (!__done) { __done = true; clearTimeout(__t); resolve(false); } }
  });
}

function __normalizeResult(__r) {
  if (typeof __r === 'string' && __r) return __r;
  if (__r && typeof __r === 'object' && typeof __r.url === 'string' && __r.url) return __r;
  return null;
}

function __handleRequest(__req) {
  var __action = __req && __req.action;
  var __source = __req && __req.source;
  var __info = __req && __req.info;
  if (__action !== 'musicUrl') return Promise.reject(new Error('action not support'));
  var __subs = __platformSubs[__source] || [];
  if (!__subs.length) return Promise.reject(new Error('合并源不支持的音源: ' + __source));
  return new Promise(function (resolve, reject) {
    var __settled = false;
    var __failures = 0;
    var __errors = [];
    var __timer = setTimeout(function () {
      if (!__settled) { __settled = true; reject(new Error('合并取链超时(25s)')); }
    }, 25000);
    for (var __i = 0; __i < __subs.length; __i++) {
      (function (__s) {
        Promise.resolve()
          .then(function () { return __s.handler({ action: __action, source: __source, info: __info }); })
          .then(function (__r) {
            var __ok = __normalizeResult(__r);
            if (!__ok) throw new Error('empty result');
            var __u = typeof __ok === 'string' ? __ok : __ok.url;
            return __probe(__u).then(function (__good) {
              if (!__good) throw new Error('probe failed: ' + String(__u).slice(0, 90));
              if (!__settled) {
                __settled = true;
                clearTimeout(__timer);
                try { console.log('[merged] ' + __source + ' 命中子源: ' + __s.key); } catch (_) {}
                resolve(__ok);
              }
            });
          })
          .catch(function (__e) {
            __failures++;
            __errors.push(__s.key + ':' + (__e && __e.message ? __e.message : 'fail'));
            if (__failures >= __subs.length && !__settled) {
              __settled = true;
              clearTimeout(__timer);
              reject(new Error('合并取链失败: ' + __source + ' 全部 ' + __subs.length + ' 个子源均失败 [' + __errors.join(' | ') + ']'));
            }
          });
      })(__subs[__i]);
    }
  });
}
__realLx.on(__EVENT.request, __handleRequest);

__realLx.send(__EVENT.inited, {
  status: true,
  openDevTools: false,
  sources: __mergeSources(),
});
`)

const out = chunks.join('')
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true })
fs.writeFileSync(OUT_FILE, out)
console.log('built', path.relative(ROOT, OUT_FILE), (out.length / 1024).toFixed(1) + ' KB', 'providers:', sources.length)