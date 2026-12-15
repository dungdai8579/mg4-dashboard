/* ==========================================================================
   桌面宠物：2D 线条脸 / Live2D（可选扩展，Cubism 3/4 的 .model3.json）
   状态量驱动（车速 / 电量 / 档位 / 转向），不会一乍一乍。

   ui-main.html 只通过 window.Pet 的这几个钩子调用：
     Pet.init({W, H, homeX, homeY})   布局常量就绪后调一次
     Pet.data(d)                      onData 里喂状态（含 Live2D 模型路径）
     Pet.draw(ctx, dt)                draw() 末尾画（位置归位也在里面）
     Pet.touchStart(p) / touchMove(p) / touchEnd()   触摸：拖动 + 点击切专注
     Pet.fit(s)                       fitCanvas 里同步 Live2D canvas 尺寸
     Pet.focus                        专注模式（ui-main 的 draw 里判断）
     Pet.on                           Live2D 接管中，2D 就不画了
   ========================================================================== */
(function () {
  'use strict';

  var W = 1280, H = 660;                /* 设计坐标，跟 ui-main 一致 */
  var PET_R = 32;                       /* 宠物命中/绘制半径 */
  var PET_CROPPED = /[?&]cropped=1/.test(location.search);
  var homeX = 0, homeY = 0;             /* 默认位置（罗盘卡左下角），Pet.init 传进来 */

  /* 状态：Pet.data(d) 喂进来 */
  var gear = 0, autoHold = false, steer = 0, soc = 78;
  var speed = 0, targetSpeed = 0;

  var petBreath = 0;
  var petPX = null, petPY = null;
  var petUserMoved = false;             /* 用户拖过就不再自动归位 */
  var petHit = null;                    /* 当前宠物可点区域（相对锚点的矩形），绘制时更新 */
  var l2dCv = null;                     /* Live2D 的 WebGL canvas */

  var Pet = window.Pet = {
    R: PET_R,
    focus: false,                       /* 专注模式：只画宠物 */
    on: false                           /* Live2D 接管中 */
  };

  /* 自定义脸底图：Download 目录的 pet.png（用户可替换） */
  var PET_CUSTOM = new Image();
  var PET_CUSTOM_OK = false;
  PET_CUSTOM.onload = function () { PET_CUSTOM_OK = true; };
  PET_CUSTOM.onerror = function () { PET_CUSTOM_OK = false; };
  PET_CUSTOM.src = 'file:///sdcard/Download/ov.dash/pet.png?v=' + Date.now();


  /* 把宠物中心钳在可见区边界：允许图片一半出界（能拖到边），但整只不会消失 */
  function clampPet() {
    if (petPX === null) return;
    var top = PET_CROPPED ? 46 : 0;
    var bot = PET_CROPPED ? 513 : 660;
    petPX = Math.max(0, Math.min(W, petPX));
    petPY = Math.max(top, Math.min(bot, petPY));
  }

  /* 拖动位置存 localStorage：重启/重载后恢复到用户拖过的位置 */
  function loadPetPos() {
    try {
      var s = localStorage.getItem('petPos');
      if (!s) return;
      var p = JSON.parse(s);
      if (typeof p.x === 'number' && typeof p.y === 'number'
          && isFinite(p.x) && isFinite(p.y)) {
        petPX = p.x; petPY = p.y; petUserMoved = true;
      }
      Pet.focus = localStorage.getItem('petFocus') === '1';
      clampPet();                        /* 旧坐标可能落在当前不可见区，钳回来 */
    } catch (e) { /* file:// 下 localStorage 可能被禁，忽略 */ }
  }
  function savePetPos() {
    try {
      localStorage.setItem('petPos', JSON.stringify({ x: petPX, y: petPY }));
      localStorage.setItem('petFocus', Pet.focus ? '1' : '0');
    } catch (e) { /* 同上 */ }
  }
  loadPetPos();

  function petRGB(pct) {
    if (pct >= 80) return '0,229,180';
    if (pct >= 60) return '0,229,255';
    if (pct >= 40) return '170,225,70';
    if (pct >= 20) return '255,167,38';
    return '255,72,72';
  }

  function drawPet(ctx, x, y, R) {
    /* P 档、或 D 档自动驻车激活时闭眼 */
    var asleep = gear === 2 || (gear === 5 && autoHold), rev = gear === 3, neutral = gear === 4;
    var spd = Math.max(0, speed);
    var col = 'rgba(' + petRGB(soc) + ',';
    var tired = soc < 20, low = soc < 40, half = soc < 60;

    var tilt = steer / 510 * 0.66;
    if (rev) tilt = -0.34;

    var dy = 0;
    if (asleep) dy += R * 0.05;
    if (tired) dy += R * 0.070; else if (low) dy += R * 0.028;

    ctx.save();
    ctx.translate(x, y + dy);
    ctx.rotate(tilt);

    /* 脸 + 耳：自定义 PNG 时头方块显示直径 3.5R，五官跟着头方块缩放；否则画原线条脸。
     * 头方块 = 图片短边见方的区域：竖图在顶部居中、横图在左边居中、方图整张。 */
    var hr = R;                                          /* 五官用的头半径 */
    if (PET_CUSTOM_OK) {
      var iw = PET_CUSTOM.naturalWidth, ih = PET_CUSTOM.naturalHeight;
      var s = Math.min(iw, ih);                          /* 短边 = 头方块边长 */
      hr = R * 1.75;                                     /* 头方块显示半径 */
      var k = 2 * hr / s;                                 /* 图片 -> 画布缩放 */
      /* 头方块中心在图片里的像素位置 */
      var hcx = ih > iw ? iw / 2 : (iw > ih ? s / 2 : iw / 2);
      var hcy = ih > iw ? s / 2 : (iw > ih ? ih / 2 : ih / 2);
      ctx.drawImage(PET_CUSTOM, -hcx * k, -hcy * k, iw * k, ih * k);  /* 完全按图片原样绘制 */
      petHit = { x: -hcx * k, y: -hcy * k, w: iw * k, h: ih * k };
    } else {
      petHit = null;                       /* 回退线条脸用圆形热区 */
      ctx.beginPath();
      ctx.ellipse(0, 0, R, R * 0.94, 0, 0, Math.PI * 2);
      ctx.strokeStyle = col + (asleep ? '.45)' : '.90)');
      ctx.lineWidth = R * 0.026;
      ctx.stroke();
      [-1, 1].forEach(function (d) {
        var eb = d * R * 0.60;
        ctx.beginPath();
        ctx.moveTo(eb - R * 0.20 * d, -R * 0.70);
        ctx.lineTo(eb + R * 0.05 * d, -R * 1.16);
        ctx.lineTo(eb + R * 0.21 * d, -R * 0.66);
        ctx.strokeStyle = col + (asleep ? '.50)' : '.90)');
        ctx.lineWidth = R * 0.034;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
      });
    }

    /* 呼吸缩放只作用于五官，底图不缩放：否则底图边缘在亚像素间抖动，出现闪烁的细线 */
    var br = asleep ? 1 + Math.sin(petBreath * Math.PI) * 0.008 : 1;
    ctx.scale(br, br);

    /* 眼睛 */
    var look = rev ? -hr * 0.34 : steer / 510 * hr * 0.30;
    var ex = Math.min(1, spd / 130);
    var er = hr * (0.112 + ex * 0.098);
    var ey = -hr * 0.10, gap = hr * 0.42;
    var lid = tired ? 0.34 : low ? 0.66 : half ? 0.86 : 1;

    [-1, 1].forEach(function (d) {
      var px = d * gap + look;
      if (asleep || neutral) {
        ctx.beginPath();
        if (asleep) { ctx.moveTo(px - er, ey); ctx.quadraticCurveTo(px, ey + er * 0.72, px + er, ey); }
        else { ctx.moveTo(px - er, ey); ctx.lineTo(px + er, ey); }
        ctx.strokeStyle = col + '.80)';
        ctx.lineWidth = hr * 0.026;
        ctx.lineCap = 'round';
        ctx.stroke();
      } else {
        if (lid < 1) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(px - er * 2, ey - er * 2 + er * 2 * (1 - lid), er * 4, er * 4);
          ctx.clip();
        }
        ctx.beginPath();
        ctx.ellipse(px, ey, er, er * 1.05, 0, 0, Math.PI * 2);
        ctx.fillStyle = col + (tired ? '.78)' : '.92)');
        ctx.fill();
        ctx.beginPath();
        ctx.arc(px - er * 0.32, ey - er * 0.36, er * 0.30, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,.85)';
        ctx.fill();
        if (lid < 1) ctx.restore();
        if (rev) {
          ctx.beginPath();
          ctx.arc(px - er * 0.30, ey, er * 0.42, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(8,24,36,.88)';
          ctx.fill();
        }
      }
    });

    /* 腮红 */
    if (!asleep && !neutral) {
      [-1, 1].forEach(function (d) {
        ctx.beginPath();
        ctx.ellipse(d * hr * 0.60, hr * 0.14, hr * 0.14, hr * 0.085, 0, 0, Math.PI * 2);
        ctx.fillStyle = col + '.38)';
        ctx.fill();
      });
    }

    /* 嘴 */
    var my = hr * 0.40;
    ctx.strokeStyle = col + (asleep ? '.60)' : '.90)');
    ctx.lineWidth = hr * 0.026;
    ctx.lineCap = 'round';
    ctx.beginPath();
    if (asleep) {
      ctx.moveTo(-hr * 0.11, my);
      ctx.quadraticCurveTo(0, my + hr * 0.06, hr * 0.11, my);
      ctx.stroke();
    } else if (neutral) {
      ctx.moveTo(-hr * 0.09, my);
      ctx.lineTo(hr * 0.09, my);
      ctx.stroke();
    } else if (rev) {
      ctx.ellipse(0, my, hr * 0.085, hr * 0.10, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (ex > 0.34) {
      ctx.ellipse(0, my, hr * (0.090 + ex * 0.060), hr * (0.070 + ex * 0.095), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (tired) {
      ctx.moveTo(-hr * 0.15, my + hr * 0.05);
      ctx.quadraticCurveTo(0, my - hr * 0.05, hr * 0.15, my + hr * 0.05);
      ctx.stroke();
    } else if (low) {
      ctx.moveTo(-hr * 0.13, my);
      ctx.lineTo(hr * 0.13, my);
      ctx.stroke();
    } else {
      ctx.arc(0, my - hr * 0.14, hr * 0.20, Math.PI * 0.22, Math.PI * 0.78);
      ctx.stroke();
    }

    /* Zzz */
    if (asleep) {
      ctx.font = '600 ' + (hr * 0.34) + 'px -apple-system, sans-serif';
      ctx.fillStyle = col + '.50)';
      ctx.textAlign = 'left';
      for (var i = 0; i < 3; i++) {
        var a = (petBreath * 0.5 + i * 0.42) % 1;
        ctx.globalAlpha = 0.65 * (1 - a);
        ctx.fillText('z', hr * 0.70 + a * hr * 0.30, -hr * 0.62 - a * hr * 0.55);
      }
      ctx.globalAlpha = 1;
    }

    ctx.restore();
  }

  /* ---- Live2D 宠物（可选扩展）----
     运行时（3 个 js）和模型都在 /sdcard/Download/ov.dash/live2d 下，由设置页「扩展」下载/选择。
     Java 每秒把当前模型 json 的绝对路径塞在 onData 的 l2d 字段里，空串 = 用内置 2D 宠物。
     模型画在独立的 WebGL canvas #l2d 上，位置每帧跟 petPX/petPY，拖动/点击交互不变。 */
  var L2D_H = 260;                     /* 模型显示高度（设计坐标），调大小改这里 */
  var l2dPath = '', l2dLoading = false, l2dApp = null, l2dModel = null;
  var l2dFailed = '';                   /* 加载失败过的路径，不每秒重试（换路径/清空才会重来） */

  function l2dUrl(p) {
    return /^(https?:|file:)/.test(p) ? p : 'file://' + p;
  }

  function l2dFail(e) {
    l2dLoading = false;
    l2dFailed = l2dPath;
    console.error('live2d: ' + e);
  }

  function loadScript(url, ok, fail) {
    var s = document.createElement('script');
    s.src = url;
    s.onload = ok;
    s.onerror = fail;
    document.head.appendChild(s);
  }

  /* 模型路径变了：加载运行时 / 换模型 / 清空则回 2D 宠物 */
  function applyLive2D() {
    if (!l2dPath) {
      Pet.on = false;
      if (l2dModel) { l2dApp.stage.removeChild(l2dModel); l2dModel.destroy(); l2dModel = null; }
      return;
    }
    if (l2dApp) { loadL2dModel(l2dPath); return; }
    if (l2dLoading) return;
    l2dLoading = true;
    /* 运行时跟模型同目录：…/live2d/model/x.json -> …/live2d/lib/ */
    var base = l2dUrl(l2dPath).replace(/\/model\/.*$/, '/lib/');
    loadScript(base + 'live2dcubismcore.min.js', function () {
      loadScript(base + 'pixi.min.js', function () {
        loadScript(base + 'pixi-live2d-display.min.js', function () {
          l2dLoading = false;
          initLive2D();
          loadL2dModel(l2dPath);
        }, function () { l2dFail('pixi-live2d-display 加载失败'); });
      }, function () { l2dFail('pixi 加载失败'); });
    }, function () { l2dFail('live2dcubismcore 加载失败'); });
  }

  function initLive2D() {
    PIXI.live2d.Live2DModel.registerTicker(PIXI.Ticker);   /* 不注册就不眨眼不动 */
    l2dApp = new PIXI.Application({
      view: l2dCv, backgroundAlpha: 0, antialias: true,
      autoDensity: true, resolution: window.devicePixelRatio || 1
    });
    l2dApp.ticker.add(function () {       /* 位置每帧跟 petPX/petPY */
      if (l2dModel && petPX !== null) { l2dModel.x = petPX; l2dModel.y = petPY; }
    });
    Pet.fit(window.innerWidth / W);
  }

  function loadL2dModel(path) {
    if (l2dModel) { l2dApp.stage.removeChild(l2dModel); l2dModel.destroy(); l2dModel = null; }
    PIXI.live2d.Live2DModel.from(l2dUrl(path)).then(function (m) {
      if (l2dPath !== path) { m.destroy(); return; }   /* 加载期间又换了模型 */
      l2dModel = m;
      m.anchor.set(0.5, 0.5);
      m.scale.set(L2D_H / m.height);
      l2dApp.stage.addChild(m);
      m.motion('Idle').catch(function () {});
      Pet.on = true;
    }).catch(function (e) { console.error('live2d load fail: ' + e); Pet.on = false; l2dFailed = path; });
  }

  /* ---- 对外接口 ---- */

  Pet.init = function (o) {
    W = o.W || W;
    H = o.H || H;
    homeX = o.homeX;
    homeY = o.homeY;
    /* Live2D 的 canvas 自己建，z-index 31 压在 #c 上面 */
    l2dCv = document.createElement('canvas');
    l2dCv.id = 'l2d';
    l2dCv.style.cssText = 'position:absolute;left:0;top:0;display:block;'
      + 'pointer-events:none;z-index:31';
    document.getElementById('wrap').appendChild(l2dCv);
    Pet.fit(window.innerWidth / W);    /* 立刻跟 #c 对齐（fitCanvas 比 init 先跑） */
  };

  Pet.data = function (d) {
    targetSpeed = d.SPEED == null ? 0 : d.SPEED;
    if (d.BMS_SOC_PERCENT != null) soc = d.BMS_SOC_PERCENT;
    if (d.GEAR != null) gear = Number(d.GEAR);
    if (d.IAUTOHOLDSYSSTS != null) autoHold = Number(d.IAUTOHOLDSYSSTS) === 1;
    if (d.PILOT_STEERING_ANGLE != null) steer = Number(d.PILOT_STEERING_ANGLE);
    /* Live2D：Java 每秒把当前模型 json 的绝对路径带过来，空串 = 用 2D 宠物。
       加载失败过的路径记在 l2dFailed 里，不会每秒重试；换路径或清空才会重来。 */
    if (d.l2d !== undefined && d.l2d !== l2dPath && d.l2d !== l2dFailed) {
      l2dPath = d.l2d || '';
      l2dFailed = '';
      applyLive2D();
    }
  };

  Pet.draw = function (ctx, dt) {
    /* 位置：没拖过就平滑回到默认点 */
    if (petPX === null) { petPX = homeX; petPY = homeY; }
    if (!petUserMoved) {
      var k = 1 - Math.pow(0.06, dt || 0.033);
      petPX += (homeX - petPX) * Math.min(0.5, k);
      petPY += (homeY - petPY) * Math.min(0.5, k);
    }
    speed += (targetSpeed - speed) * Math.min(1, dt * 2.6);
    petBreath = (petBreath + dt * 0.45) % 2;
    if (Pet.on) return;                 /* Live2D 接管，2D 不画 */
    drawPet(ctx, petPX, petPY, PET_R);
  };

  Pet.fit = function (s) {
    if (!l2dCv) return;
    var c = document.getElementById('c');
    l2dCv.style.width = Math.round(W * s) + 'px';
    l2dCv.style.height = Math.round(H * s) + 'px';
    if (c) l2dCv.style.top = c.style.top;
    if (l2dApp) {
      l2dApp.renderer.resize(W * s, H * s);
      l2dApp.stage.scale.set(s);
    }
  };

  /* ---- 触摸：拖动 + 点击切换专注模式 ----
   * CSS 尺寸和 canvas 内部坐标不一致，触摸点由 ui-main 按缩放比换算好再传进来。
   * 位移/时长都小的算点击，否则算拖动，避免拖完误触发切换。 */

  var dragging = false, moved = false;
  var startX = 0, startY = 0, startT = 0, offX = 0, offY = 0;

  function hitTest(p) {
    var x = p.x - petPX, y = p.y - petPY;
    /* Live2D 时用模型包围盒（anchor 0.5，中心对称） */
    if (Pet.on && l2dModel) {
      return Math.abs(x) <= l2dModel.width / 2 && Math.abs(y) <= l2dModel.height / 2;
    }
    if (petHit) {
      return x >= petHit.x && x <= petHit.x + petHit.w
          && y >= petHit.y && y <= petHit.y + petHit.h;
    }
    return x * x + y * y <= (PET_R * 1.5) * (PET_R * 1.5);
  }

  Pet.touchStart = function (p) {
    if (!hitTest(p)) return false;
    dragging = true;
    moved = false;
    startX = p.x; startY = p.y; startT = Date.now();
    offX = petPX - p.x; offY = petPY - p.y;
    return true;
  };

  Pet.touchMove = function (p) {
    if (!dragging) return false;
    if (Math.abs(p.x - startX) + Math.abs(p.y - startY) > 8) moved = true;
    petPX = p.x + offX;
    petPY = p.y + offY;
    petUserMoved = true;
    clampPet();                         /* 不让拖进不可见区 */
    return true;
  };

  Pet.touchEnd = function () {
    if (!dragging) return false;
    dragging = false;
    if (moved) {
      savePetPos();                     /* 拖动结束持久化位置 */
    } else if (Date.now() - startT < 400) {
      Pet.focus = !Pet.focus;           /* 点击切换专注模式 */
      savePetPos();                     /* 专注状态也持久化 */
      if (Pet.on && l2dModel) l2dModel.motion('Tap').catch(function () {});
    }
    return true;
  };
})();
