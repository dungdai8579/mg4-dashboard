/* 语音能力（carcmd 8091）：听 + 说
 *
 *   VOICE.say('已切换到运动模式')   车机 TTS 播报（即发即忘）
 *   VOICE.sayStop()                停止播报
 *   VOICE.voiceOn(fn)              订阅语音事件；fn({seq,ts,tag,text,verdict,domain,semantic})
 *   VOICE.voiceOff(fn)             取消订阅
 *   VOICE.start()                  开 SSE 长连接（幂等；断线 EventSource 自动重连）
 *   VOICE.state()                  1=已连 / 0=未连
 *
 * 两个接口都直连 http://127.0.0.1:8091（carcmd 已开 CORS：Access-Control-Allow-Origin: *）。
 * 不能走 8090 转发：ov.dash 的 HTTP 是单线程串行，SSE 长连接会把 /json 轮询全堵死。
 */
var VOICE = (function () {
  'use strict';

  var BASE = 'http://127.0.0.1:8091';
  var cbs = [], es = null, conn = 0;

  /** 说一句（即发即忘） */
  function say(text) {
    if (!text) return;
    fetch(BASE + '/say?text=' + encodeURIComponent(text)).catch(function () {});
  }

  function sayStop() {
    fetch(BASE + '/say?stop=1').catch(function () {});
  }

  function voiceOn(fn) {
    if (typeof fn === 'function') cbs.push(fn);
  }

  function voiceOff(fn) {
    cbs = cbs.filter(function (f) { return f !== fn; });
  }

  /** 开 SSE；幂等，没 EventSource 的环境自动跳过 */
  function start() {
    if (es || typeof EventSource === 'undefined') return;
    es = new EventSource(BASE + '/voice/stream');
    es.onopen = function () { conn = 1; };
    es.onerror = function () { conn = 0; };          /* EventSource 自带重连 */
    es.onmessage = function (e) {
      var ev;
      try { ev = JSON.parse(e.data); } catch (x) { return; }
      for (var i = 0; i < cbs.length; i++) {
        try { cbs[i](ev); } catch (x) {}
      }
    };
  }

  function state() { return conn; }

  return { say: say, sayStop: sayStop, voiceOn: voiceOn, voiceOff: voiceOff,
           start: start, state: state };
})();
