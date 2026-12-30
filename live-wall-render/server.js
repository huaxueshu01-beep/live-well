'use strict';
/* 多路直播观看空间 · Render 独立版
 * 零依赖 Node 服务：静态页 + /api/resolve 解析接口。
 * 解析只用游客公开接口，不使用任何账号凭证。 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');

const PORT = process.env.PORT || 3000;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const md5 = (s) => crypto.createHash('md5').update(String(s)).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || 12000);
  try {
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: Object.assign({
        'User-Agent': UA,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Accept': 'text/html,application/json,*/*',
      }, opts.headers || {}),
      body: opts.body,
      redirect: opts.redirect || 'follow',
      signal: ctrl.signal,
    });
    const text = opts.binary ? null : await res.text();
    return { status: res.status, headers: res.headers, text, url: res.url };
  } finally { clearTimeout(timer); }
}
const cookieOf = (headers, name) => {
  const raw = headers.getSetCookie ? headers.getSetCookie().join(';') : (headers.get('set-cookie') || '');
  const m = raw.match(new RegExp(name + '=([^;]+)'));
  return m ? `${name}=${m[1]}` : '';
};
function extractJsonAfter(text, marker) {
  const i = text.indexOf(marker);
  if (i < 0) return null;
  let j = text.indexOf('{', i + marker.length);
  if (j < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let k = j; k < text.length; k++) {
    const c = text[k];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { try { return JSON.parse(text.slice(j, k + 1)); } catch { return null; } } }
  }
  return null;
}

/* ---------------- 抖音 ---------------- */
let ttwidCache = { value: '', at: 0 };
async function douyinTtwid(force) {
  if (!force && ttwidCache.value && Date.now() - ttwidCache.at < 30 * 60 * 1000) return ttwidCache.value;
  // 通道 A：直播首页下发
  try {
    const r = await req('https://live.douyin.com/', { headers: { Referer: 'https://www.douyin.com/' } });
    const c = cookieOf(r.headers, 'ttwid');
    if (c) { ttwidCache = { value: c, at: Date.now() }; return c; }
  } catch {}
  // 通道 B：ttwid 注册接口独立签发
  const r = await req('https://ttwid.bytedance.com/ttwid/union/register/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: 'https://www.douyin.com/' },
    body: JSON.stringify({ region: 'cn', aid: 1768, needFid: false, service: 'www.ixigua.com', migrate_info: { ticket: '', source: 'node' }, cbUrlProtocol: 'https', union: true }),
  });
  const c = cookieOf(r.headers, 'ttwid');
  if (c) ttwidCache = { value: c, at: Date.now() };
  return c;
}
const DY_QUALITY = { origin: '原画', uhd: '原画', hd: '高清', sd: '标清', ld: '流畅', FULL_HD1: '原画', HD1: '高清', SD1: '标清', SD2: '流畅' };
function douyinStreams(streamUrl) {
  const out = [];
  try {
    const sd = JSON.parse(streamUrl.live_core_sdk_data.pull_data.stream_data);
    for (const [key, v] of Object.entries(sd.data || {})) {
      if (!DY_QUALITY[key]) continue; // ao=纯音频、md 等非画质档不进阶梯
      const main = v && v.main;
      if (main && (main.flv || main.hls)) out.push({ label: DY_QUALITY[key], flv: main.flv || '', hls: main.hls || '' });
    }
    const ao = sd.data && sd.data.ao && sd.data.ao.main;
    if (ao && ao.flv) out.audioOnly = ao.flv;
  } catch {}
  if (!out.length && streamUrl.flv_pull_url) {
    for (const [key, flv] of Object.entries(streamUrl.flv_pull_url)) {
      out.push({ label: DY_QUALITY[key] || key, flv, hls: (streamUrl.hls_pull_url_map || {})[key] || '' });
    }
  }
  const order = ['原画', '高清', '标清', '流畅'];
  const seen = new Set();
  const dedup = out.filter((s) => (seen.has(s.label) ? false : seen.add(s.label)));
  dedup.audioOnly = out.audioOnly || '';
  return dedup.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
}
async function douyinEnter(webRid, cookie) {
  const q = new URLSearchParams({
    aid: '6383', app_name: 'douyin_web', live_id: '1', device_platform: 'web', language: 'zh-CN',
    enter_from: 'web_live', cookie_enabled: 'true', screen_width: '1920', screen_height: '1080',
    browser_language: 'zh-CN', browser_platform: 'Win32', browser_name: 'Chrome', browser_version: '131.0.0.0',
    web_rid: String(webRid).length > 13 ? '' : webRid, room_id_str: String(webRid).length > 13 ? String(webRid) : '', enter_source: '', is_need_double_stream: 'false', insert_task_id: '', live_reason: '',
  });
  const r = await req(`https://live.douyin.com/webcast/room/web/enter/?${q}`, {
    headers: { Referer: `https://live.douyin.com/${webRid}`, Cookie: cookie },
  });
  if (r.status !== 200 || !r.text) throw new Error(`enter ${r.status}`);
  const j = JSON.parse(r.text);
  const room = j && j.data && j.data.data && j.data.data[0];
  if (!room) throw new Error('enter empty');
  return room;
}
function douyinResult(room, webRid) {
  const live = room.status === 2;
  const streams = live && room.stream_url ? douyinStreams(room.stream_url) : [];
  return {
    platform: 'douyin', roomId: String(webRid), live,
    anchor: (room.owner && room.owner.nickname) || '抖音主播',
    avatar: (room.owner && room.owner.avatar_thumb && room.owner.avatar_thumb.url_list && room.owner.avatar_thumb.url_list[0]) || '',
    title: room.title || '', popularity: room.user_count_str || '',
    streams, audioOnly: streams.audioOnly || '', pageUrl: `https://live.douyin.com/${webRid}`,
  };
}
async function resolveDouyin(webRid) {
  const errors = [];
  // 五条通道：缓存 cookie enter → 新 ttwid enter → www 页面 → live 页面 → 再换 cookie enter
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const cookie = await douyinTtwid(attempt > 0);
      const room = await douyinEnter(webRid, cookie);
      const out = douyinResult(room, webRid);
      if (!out.live || out.streams.length) return out;
      errors.push('enter 无流地址');
    } catch (e) { errors.push(String(e.message || e)); }
    await sleep(400 * (attempt + 1));
  }
  for (const page of [`https://www.douyin.com/live/${webRid}`, `https://live.douyin.com/${webRid}`]) {
    try {
      const cookie = await douyinTtwid(false);
      const r = await req(page, { headers: { Referer: 'https://www.douyin.com/', Cookie: cookie } });
      if (r.status !== 200) { errors.push(`${page} ${r.status}`); continue; }
      const flvs = [...r.text.matchAll(/https?:\\?\/\\?\/[^"'\\ ]+?\.flv[^"'\\ ]*/g)].map((m) => m[0].replace(/\\\//g, '/'));
      const name = (r.text.match(/"nickname":"([^"]+)"/) || [])[1] || '抖音主播';
      if (flvs.length) return { platform: 'douyin', roomId: String(webRid), live: true, anchor: name, avatar: '', title: '', popularity: '', streams: [{ label: '原画', flv: flvs[0], hls: '' }], pageUrl: `https://live.douyin.com/${webRid}` };
      errors.push(`${page} 无 flv`);
    } catch (e) { errors.push(String(e.message || e)); }
  }
  throw new Error(`抖音解析失败（已换通道重试：${errors.join('；')}）`);
}

/* ---------------- 虎牙 ---------------- */
function huyaAntiCode(antiCode, streamName, ratio, presenterUid) {
  // 网页播放器签名：页面自带 antiCode 只给几秒预览突发，必须按播放器算法重签。
  // 实测：u=主播 uid、wsTime 用 antiCode 原值时各 CDN 线路均可连续拉流；
  // 随机 uid 或自算 wsTime 会被切成预览突发后断开。
  const p = Object.fromEntries(new URLSearchParams(String(antiCode || '').replace(/&amp;/g, '&')));
  const fm = Buffer.from(p.fm || '', 'base64').toString('utf8');
  const prefix = fm.split('_')[0];
  const ctype = (p.ctype || 'huya_live').replace('tars_mp', 'huya_webh5');
  const fs = (p.fs || 'bgct').replace('bhct', 'bgct');
  const t = '100';
  const nowMs = Date.now();
  const uid = presenterUid || 1400000000000 + Math.floor(Math.random() * 9999999);
  const seqid = uid + nowMs;
  const wsTime = p.wsTime || Math.floor(nowMs / 1000).toString(16);
  const ss = md5(`${seqid}|${ctype}|${t}`);
  const wsSecret = md5(`${prefix}_${uid}_${streamName}_${ss}_${wsTime}`);
  const uuid = (nowMs % 10000000000) * 1000 + Math.floor(Math.random() * 1000);
  const q = new URLSearchParams({
    wsSecret, wsTime, seqid: String(seqid), ctype, ver: '1', fs,
    uuid: String(uuid), u: String(uid), t, sv: '2401090219', sdk_sid: String(nowMs), codec: '264',
  });
  if (ratio != null) q.set('ratio', String(ratio));
  return q.toString();
}
const huyaCtx = new Map(); // streamName -> {roomId, antiCode, uid, at}
async function resolveHuya(roomId) {
  const r = await req(`https://www.huya.com/${roomId}`, { headers: { Referer: 'https://www.huya.com/' } });
  if (r.status !== 200) throw new Error(`虎牙页面 ${r.status}`);
  const stream = extractJsonAfter(r.text, 'stream:');
  const info = stream && stream.data && stream.data[0];
  const list = (info && info.gameStreamInfoList) || [];
  const liveInfo = (info && info.tLiveInfo) || {};
  const grab = (k) => { const m = r.text.match(new RegExp(`"${k}":"([^"]*)"`)); return m ? m[1] : ''; };
  const anchor = liveInfo.sNick || grab('nick') || '虎牙主播';
  const hyAvatar = liveInfo.sAvatar180 || grab('avatar');
  const hyTitle = liveInfo.sIntroduction || grab('roomName') || grab('introduction');
  const hyPop = (r.text.match(/"totalCount":(\d+)/) || [])[1] || '';
  if (!list.length) {
    return { platform: 'huya', roomId: String(roomId), live: false, anchor, avatar: hyAvatar, title: hyTitle, popularity: hyPop, streams: [], pageUrl: `https://www.huya.com/${roomId}` };
  }
  const si = list[0];
  huyaCtx.set(si.sStreamName, { roomId: String(roomId), antiCode: si.sHlsAntiCode || si.sFlvAntiCode, uid: si.lPresenterUid, at: Date.now() });
  const multi = (stream.vMultiStreamInfo || []).slice().sort((a, b) => (b.iBitRate || 0) - (a.iBitRate || 0));
  let ladder = (multi.length ? multi : [{ sDisplayName: '原画', iBitRate: 0 }]).filter((m) => !/HDR/i.test(m.sDisplayName || ''));
  const seenLabel = new Set();
  ladder = ladder.filter((m) => { const l = String(m.sDisplayName || '').replace(/\d+M$/i, ''); return seenLabel.has(l) ? false : seenLabel.add(l); });
  const streams = ladder.map((m) => {
    const ratio = m.iBitRate || 0;
    const label = String(m.sDisplayName || '原画').replace(/\d+M$/i, '') || '原画';
    const flv = si.sFlvUrl ? `${si.sFlvUrl}/${si.sStreamName}.${si.sFlvUrlSuffix || 'flv'}?${huyaAntiCode(si.sFlvAntiCode, si.sStreamName, ratio, si.lPresenterUid)}` : '';
    const hls = si.sHlsUrl ? `${si.sHlsUrl}/${si.sStreamName}.${si.sHlsUrlSuffix || 'm3u8'}?${huyaAntiCode(si.sHlsAntiCode || si.sFlvAntiCode, si.sStreamName, ratio, si.lPresenterUid)}` : '';
    return { label, flv, hls, bitrate: ratio };
  });
  return {
    platform: 'huya', roomId: String(roomId), live: true, anchor,
    avatar: hyAvatar, title: hyTitle, popularity: hyPop,
    streams, pageUrl: `https://www.huya.com/${roomId}`,
  };
}

/* ---------------- B站 ---------------- */
async function resolveBilibili(roomId) {
  const head = { Referer: 'https://live.bilibili.com/' };
  const infoR = await req(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${roomId}`, { headers: head });
  const info = JSON.parse(infoR.text || '{}').data || {};
  const realId = info.room_id || roomId;
  const live = info.live_status === 1;
  let anchor = 'B站主播', avatar = '';
  try {
    const u = await req(`https://api.live.bilibili.com/live_user/v1/Master/info?uid=${info.uid}`, { headers: head });
    const ui = (JSON.parse(u.text || '{}').data || {}).info || {};
    anchor = ui.uname || anchor; avatar = ui.face || '';
  } catch {}
  const streams = [];
  if (live) {
    const qnLabel = { 30000: '原画', 20000: '原画', 10000: '原画', 400: '蓝光', 250: '超清', 150: '高清', 80: '流畅' };
    const fetchQn = async (qn) => {
      const url = `https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=${realId}&protocol=0,1&format=0,1,2&codec=0,1&qn=${qn}&platform=web&ptype=8`;
      const r = await req(url, { headers: head });
      const j = JSON.parse(r.text || '{}');
      const play = j.data && j.data.playurl_info && j.data.playurl_info.playurl;
      if (!play) return null;
      let flv = '', hls = '';
      for (const s of play.stream || []) for (const f of s.format || []) for (const c of f.codec || []) {
        const u0 = (c.url_info || [])[0];
        if (!u0) continue;
        const full = u0.host + c.base_url + u0.extra;
        if (f.format_name === 'flv' && !flv) flv = full;
        if (f.format_name === 'ts' && !hls) hls = full;
      }
      return { accept: (play.g_qn_desc || []).map((g) => g.qn), flv, hls };
    };
    const top = await fetchQn(10000);
    if (top) {
      const qns = [...new Set(top.accept.length ? top.accept : [10000])].sort((a, b) => b - a).slice(0, 5);
      for (const qn of qns) {
        const got = qn === 10000 ? top : await fetchQn(qn).catch(() => null);
        if (got && (got.flv || got.hls)) streams.push({ label: qnLabel[qn] || String(qn), flv: got.flv, hls: got.hls });
      }
    }
  }
  return { platform: 'bilibili', roomId: String(realId), live, anchor, avatar, title: info.title || '', popularity: info.online ? String(info.online) : '', streams, pageUrl: `https://live.bilibili.com/${realId}` };
}

/* ---------------- 斗鱼 ---------------- */
async function resolveDouyu(roomId) {
  const head = { Referer: `https://www.douyu.com/${roomId}` };
  const betard = await req(`https://www.douyu.com/betard/${roomId}`, { headers: head, timeout: 20000 });
  const room = (JSON.parse(betard.text || '{}').room) || {};
  const live = room.show_status === 1;
  const base = { platform: 'douyu', roomId: String(room.room_id || roomId), live, anchor: room.nickname || '斗鱼主播', avatar: room.avatar || '', title: room.room_name || '', popularity: room.online ? String(room.online) : '', streams: [], pageUrl: `https://www.douyu.com/${roomId}` };
  if (!live) return base;
  const rid = base.roomId;
  const enc = await req(`https://www.douyu.com/swf_api/homeH5Enc?rids=${rid}`, { headers: head, timeout: 20000 });
  const js = (JSON.parse(enc.text || '{}').data || {})['room' + rid];
  if (!js) throw new Error('斗鱼签名脚本为空');
  const did = md5(String(Date.now()) + Math.random());
  const tt = Math.floor(Date.now() / 1000);
  const sandbox = { CryptoJS: { MD5: (x) => ({ toString: () => md5(String(x)) }) } };
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox, { timeout: 3000 });
  if (typeof sandbox.ub98484234 !== 'function') throw new Error('斗鱼签名函数缺失');
  const signQuery = sandbox.ub98484234(rid, did, tt);
  const play = async (rate) => {
    const r = await req(`https://www.douyu.com/lapi/live/getH5Play/${rid}`, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/x-www-form-urlencoded' }, head),
      body: `${signQuery}&cdn=&rate=${rate}&iar=0&ive=0&hevc=0&fa=0`,
    });
    return (JSON.parse(r.text || '{}').data) || null;
  };
  const top = await play(0);
  if (!top || !top.rtmp_url) throw new Error('斗鱼播放接口无流');
  const rates = (top.multirates || []).slice().sort((a, b) => (b.rate || 0) - (a.rate || 0));
  const ladder = rates.length ? rates : [{ name: '原画', rate: 0 }];
  for (const m of ladder.slice(0, 5)) {
    const d = m.rate === 0 ? top : await play(m.rate).catch(() => null);
    if (d && d.rtmp_url) base.streams.push({ label: m.name || '原画', flv: `${d.rtmp_url}/${d.rtmp_live}`, hls: '' });
  }
  return base;
}

/* ---------------- 快手 ---------------- */
async function resolveKuaishou(id) {
  let r; try { r = await req(`https://live.kuaishou.com/u/${id}`, { headers: { Referer: 'https://live.kuaishou.com/' } }); } catch { await sleep(800); r = await req(`https://live.kuaishou.com/u/${id}`, { headers: { Referer: 'https://live.kuaishou.com/' } }); }
  if (r.status !== 200) throw new Error(`快手页面 ${r.status}（可能限流，稍后再试）`);
  const state = extractJsonAfter(r.text, 'window.__INITIAL_STATE__=');
  const ls = state && state.liveroom && state.liveroom.liveStream;
  const author = (state && state.liveroom && state.liveroom.author) || {};
  const reps = ls && ls.playUrls && ls.playUrls[0] && ls.playUrls[0].adaptationSet && ls.playUrls[0].adaptationSet.representation;
  const streams = (reps || []).slice().sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))
    .map((x) => ({ label: x.name || (x.height ? `${x.height}p` : '原画'), flv: '', hls: x.url || '' })).filter((s) => s.hls);
  return {
    platform: 'kuaishou', roomId: String(id), live: !!streams.length,
    anchor: author.name || '快手主播', avatar: author.avatar || '',
    title: (ls && ls.caption) || '', popularity: '',
    streams, pageUrl: `https://live.kuaishou.com/u/${id}`,
  };
}

/* ---------------- 输入识别 ---------------- */
async function resolveInput(raw) {
  const input = String(raw || '').trim();
  if (!input) throw new Error('空输入');
  const urlMatch = input.match(/https?:\/\/[^\s，。；、"'<>]+/i);
  const url = urlMatch ? urlMatch[0].replace(/[)）\]]+$/, '') : '';
  if (/^\d+$/.test(input)) return resolveDouyin(input); // 纯数字默认抖音
  if (!url) throw new Error('无法识别：粘贴链接、分享文案或房间号');
  const u = new URL(url);
  const host = u.hostname;
  if (/\.(m3u8|flv)(\?|$)/i.test(url)) {
    const isHls = /\.m3u8(\?|$)/i.test(url);
    return { platform: 'direct', roomId: url, live: true, anchor: '直链', avatar: '', title: '', popularity: '', streams: [{ label: '原画', flv: isHls ? '' : url, hls: isHls ? url : '' }], pageUrl: url };
  }
  if (host.includes('v.douyin.com') || host.includes('iesdouyin.com')) {
    const r = await req(url, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' } });
    const loc = r.headers.get('location') || r.url || '';
    const rid = (loc.match(/live\.douyin\.com\/(\d+)/) || loc.match(/reflow\/(\d+)/) || loc.match(/[?&]room_id=(\d+)/) || [])[1];
    if (rid && rid.length <= 13) return resolveDouyin(rid);
    if (rid) {
      // reflow 页内嵌 owner.shortId 即 web_rid
      try {
        const page = await req(loc, { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' } });
        const shortId = (page.text.match(/shortId\\?":(\d+)/) || [])[1];
        if (shortId) return resolveDouyin(shortId);
      } catch {}
    }
    // 长 room_id：走 reflow 接口换 web_rid
    if (rid) {
      const info = await req(`https://webcast.amemv.com/webcast/room/reflow/info/?room_id=${rid}&type_id=0`, { headers: { Referer: 'https://www.douyin.com/' } });
      const j = JSON.parse(info.text || '{}');
      const webRid = j.data && j.data.room && j.data.room.owner && j.data.room.owner.web_rid;
      if (webRid) return resolveDouyin(String(webRid));
    }
    throw new Error('分享短链未找到直播间');
  }
  if (host.includes('douyin.com')) {
    const rid = (u.pathname.match(/\/live\/(\d+)/) || u.pathname.match(/^\/(\d+)\/?$/) || [])[1] || u.searchParams.get('room_id');
    if (rid) return resolveDouyin(rid);
    throw new Error('抖音链接无房间号');
  }
  if (host.includes('huya.com')) {
    const id = u.pathname.split('/').filter(Boolean)[0];
    if (id) return resolveHuya(id);
  }
  if (host.includes('bilibili.com')) {
    const id = (u.pathname.match(/\/(\d+)/) || [])[1];
    if (id) return resolveBilibili(id);
  }
  if (host.includes('douyu.com')) {
    const id = (u.pathname.match(/\/(\d+)/) || [])[1] || u.searchParams.get('rid');
    if (id) return resolveDouyu(id);
  }
  if (host.includes('kuaishou.com')) {
    const id = (u.pathname.match(/\/u\/([^/]+)/) || u.pathname.match(/\/live\/([^/]+)/) || [])[1];
    if (id) return resolveKuaishou(id);
  }
  throw new Error('不支持的链接');
}

/* ---------------- 音频同源代理 ----------------
 * 只代理各平台直播 CDN 的最低档流给前端隐藏音频通道：
 * 同源后 iOS 原生 HLS 可播、WebAudio GainNode 不被 CORS 毒化（跨域无 ACAO 时
 * createMediaElementSource 输出静音）。约 0.5Mbps/路，HLS 重写分片地址递归代理。 */
const PROXY_SUFFIXES = ['douyincdn.com', 'douyinliving.com', 'bytecdn.cn', 'bytedance.com', 'douyin.com', 'amemv.com', 'snssdk.com', 'huya.com', 'huyalive.com', 'bilivideo.com', 'bilibili.com', 'douyucdn.cn', 'douyu.com', 'kuaishou.com', 'gifshow.com', 'ksapisrv.com', 'yximgs.com'];
const REFERER_BY_SUFFIX = [
  ['douyin', 'https://live.douyin.com/'], ['bytecdn', 'https://live.douyin.com/'],
  ['huya', 'https://www.huya.com/'], ['bilibili', 'https://live.bilibili.com/'],
  ['bilivideo', 'https://live.bilibili.com/'], ['douyu', 'https://www.douyu.com/'],
  ['kuaishou', 'https://live.kuaishou.com/'], ['gifshow', 'https://live.kuaishou.com/'],
];
const PROXY_SECRET = crypto.randomBytes(16).toString('hex');
const proxySig = (href) => crypto.createHmac('sha256', PROXY_SECRET).update(href).digest('hex').slice(0, 24);
function proxyAllowed(u, sig) {
  // 播放列表里跳转的 CDN 节点域名五花八门（livehwc4/100ycdn…），逐个加白名单追不上；
  // 服务端重写出的地址带签名，签名对就放行（仍挡 localhost/私网 IP）
  if (sig && sig === proxySig(u.href)) {
    const h = u.hostname.toLowerCase();
    return /^https?:$/.test(u.protocol) && h !== 'localhost' && !h.endsWith('.local') && !/^\d+\.\d+\.\d+\.\d+$/.test(h);
  }
  if (!/^https?:$/.test(u.protocol)) return false;
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || /^\d+\.\d+\.\d+\.\d+$/.test(h)) return false;
  // 抖音主播放列表会跳到华为云 CDN 节点（*.livehwc4.com 等），不在名单会被 403 挡掉音频
  if (/(^|\.)livehwc\d*\.com$/.test(h)) return true;
  return PROXY_SUFFIXES.some((s) => h === s || h.endsWith('.' + s));
}
async function handleProxy(target, res, sig) {
  let u;
  try { u = new URL(target); } catch { res.writeHead(400); return res.end('bad url'); }
  if (!proxyAllowed(u, sig)) { res.writeHead(403); return res.end('host not allowed'); }
  // 平台流地址是 http 开头，Render 拉 http 被卡到超时；同地址换 https 秒通（2026-12-30 实测）
  if (u.protocol === 'http:') u.protocol = 'https:';
  const ref = (REFERER_BY_SUFFIX.find(([k]) => u.hostname.includes(k)) || [])[1] || '';
  if (u.hostname.includes('huya') && /\.m3u8(\?|$)/i.test(u.pathname + u.search)) {
    const streamName = u.pathname.split('/').pop().replace(/\.m3u8$/i, '');
    let ctx = huyaCtx.get(streamName);
    if ((!ctx || Date.now() - ctx.at > 4 * 60 * 1000) && ctx && ctx.roomId) {
      try { await resolveHuya(ctx.roomId); ctx = huyaCtx.get(streamName); } catch {}
    }
    if (ctx) {
      const ratio = u.searchParams.get('ratio');
      const fresh = `${u.origin}${u.pathname}?${huyaAntiCode(ctx.antiCode, streamName, ratio == null ? null : Number(ratio), ctx.uid)}`;
      u = new URL(fresh);
    }
  }
  let upstream;
  try {
    upstream = await fetch(u, { headers: { 'User-Agent': UA, ...(ref ? { Referer: ref } : {}) }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
  } catch { res.writeHead(502); return res.end('upstream timeout'); }
  if (!upstream.ok || !upstream.body) { res.writeHead(upstream.status || 502); return res.end('upstream error'); }
  const ct = upstream.headers.get('content-type') || '';
  const isM3u8 = /\.m3u8(\?|$)/i.test(u.pathname + u.search) || /mpegurl/i.test(ct);
  if (isM3u8) {
    const text = await upstream.text();
    const wrap = (uri) => { const href = new URL(uri, upstream.url).href; return '/api/proxy?u=' + encodeURIComponent(href) + '&s=' + proxySig(href); };
    const out = text.split('\n').map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (m, uri) => `URI="${wrap(uri)}"`);
      return wrap(t);
    }).join('\n');
    res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-cache' });
    return res.end(out);
  }
  res.writeHead(200, { 'Content-Type': ct || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  const { Readable } = require('stream');
  const body = Readable.fromWeb(upstream.body);
  body.on('error', () => res.destroy());
  res.on('close', () => body.destroy());
  body.pipe(res);
}

/* ---------------- HTTP 服务 ---------------- */
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = http.createServer(async (reqRes, res) => {
  const u = new URL(reqRes.url, 'http://localhost');
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
  try {
    if (u.pathname === '/healthz') return json(200, { ok: true });
    if (u.pathname === '/api/proxy') return handleProxy(u.searchParams.get('u') || '', res, u.searchParams.get('s') || '');
    if (u.pathname === '/api/resolve') {
      let input = u.searchParams.get('input') || '';
      if (reqRes.method === 'POST') {
        const chunks = [];
        for await (const c of reqRes) chunks.push(c);
        input = (JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}').input) || input;
      }
      const out = await resolveInput(input);
      return json(200, { ok: true, ...out, resolvedAt: Date.now() });
    }
    const file = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    const full = path.join(PUBLIC, path.normalize(file));
    if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(full).pipe(res);
  } catch (e) {
    json(200, { ok: false, error: String(e.message || e) });
  }
});
server.listen(PORT, () => console.log(`live-wall listening on ${PORT}`));
