// Cyclo Rush v1 — pedal a cyclo through Saigon traffic, dodge scooters,
// deliver hot pho before it cools. Original code, art and sounds: everything
// is drawn on canvas and every sound is synthesized with WebAudio. No
// network requests, no external assets, no libraries.
(function () {
  'use strict';

  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var W = 960, H = 640;
  var statusEl = document.getElementById('status');

  window.__cycloErrors = [];
  window.addEventListener('error', function (e) {
    window.__cycloErrors.push(String(e.message || e.error || 'error'));
  });

  // ---------------------------------------------------------------- utils
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function randi(a, b) { return Math.floor(rand(a, b + 1)); }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function overlap(a, b) {
    return a.x - a.w / 2 < b.x + b.w / 2 && a.x + a.w / 2 > b.x - b.w / 2 &&
      a.y - a.h / 2 < b.y + b.h / 2 && a.y + a.h / 2 > b.y - b.h / 2;
  }

  // Road geometry: the road runs from x=170 to x=750, three lanes centred
  // at 280 / 450 / 620. The right shoulder (x 760..930) is the delivery
  // strip where customers wait on the sidewalk.
  var ROAD_LEFT = 170, ROAD_RIGHT = 750;
  var LANES = [280, 450, 620];
  var SHOULDER = 845;
  var PLAYER_Y = 500;

  var DISTRICTS = [
    { name: 'District 1', sub: 'morning streets' },
    { name: 'Ben Thanh', sub: 'market crowds' },
    { name: 'Cho Lon', sub: 'lantern lanes' },
    { name: 'Phu Nhuan', sub: 'school rush' },
    { name: 'Thu Thiem', sub: 'RUSH HOUR BOSS' },
  ];

  var POWER_KINDS = ['coffee', 'bell', 'raincoat', 'rice'];

  // ---------------------------------------------------------------- audio
  // All sounds are synthesized with WebAudio; nothing is fetched.
  var audio = null, muted = false, engineOsc = null, engineGain = null, rainGain = null;
  function ensureAudio() {
    if (audio) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      audio = new AC();
      engineGain = audio.createGain();
      engineGain.gain.value = 0.0;
      engineOsc = audio.createOscillator();
      engineOsc.type = 'sawtooth';
      engineOsc.frequency.value = 55;
      var lp = audio.createBiquadFilter();
      lp.type = 'lowpass'; lp.frequency.value = 320;
      engineOsc.connect(lp); lp.connect(engineGain); engineGain.connect(audio.destination);
      engineOsc.start();
      // Rain: looped filtered noise, gain 0 until it rains.
      var len = audio.sampleRate * 2;
      var buf = audio.createBuffer(1, len, audio.sampleRate);
      var d = buf.getChannelData(0);
      for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      var src = audio.createBufferSource();
      src.buffer = buf; src.loop = true;
      var bp = audio.createBiquadFilter();
      bp.type = 'bandpass'; bp.frequency.value = 1400; bp.Q.value = 0.6;
      rainGain = audio.createGain(); rainGain.gain.value = 0;
      src.connect(bp); bp.connect(rainGain); rainGain.connect(audio.destination);
      src.start();
    } catch (e) { audio = null; }
  }
  function beep(freq, dur, type, vol, when) {
    if (!audio || muted) return;
    try {
      var t = audio.currentTime + (when || 0);
      var o = audio.createOscillator(), g = audio.createGain();
      o.type = type || 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(vol || 0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g); g.connect(audio.destination);
      o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* sound is best-effort */ }
  }
  function noiseBurst(dur, vol) {
    if (!audio || muted) return;
    try {
      var len = Math.floor(audio.sampleRate * dur);
      var buf = audio.createBuffer(1, len, audio.sampleRate);
      var d = buf.getChannelData(0);
      for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      var s = audio.createBufferSource(); s.buffer = buf;
      var g = audio.createGain(); g.gain.value = vol || 0.3;
      s.connect(g); g.connect(audio.destination); s.start();
    } catch (e) { /* best-effort */ }
  }
  var sfx = {
    bell: function () { beep(1568, 0.35, 'sine', 0.22); beep(2093, 0.3, 'sine', 0.14, 0.02); },
    ding: function () { beep(880, 0.18, 'triangle', 0.2); beep(1318, 0.3, 'triangle', 0.2, 0.1); },
    crash: function () { noiseBurst(0.35, 0.35); beep(90, 0.3, 'square', 0.15); },
    pickup: function () { beep(660, 0.12, 'sine', 0.16); beep(990, 0.18, 'sine', 0.16, 0.08); },
    lost: function () { beep(392, 0.25, 'sine', 0.14); beep(311, 0.4, 'sine', 0.14, 0.18); },
    wave: function () { beep(523, 0.15, 'triangle', 0.16); beep(784, 0.2, 'triangle', 0.16, 0.12); },
  };

  // ---------------------------------------------------------------- state
  var state = 'title'; // title | playing | paused | over
  var mode = 'rush';   // rush | night
  var score = 0, lives = 3, wave = 1, combo = 0, bestCombo = 0;
  var deliveries = 0, crashes = 0, bells = 3, distance = 0;
  var speed = 1, boostT = 0, raincoatT = 0, invulnT = 0, shakeT = 0;
  var waveTime = 0, waveDeliveries = 0, modeTime = 0, timeLeft = 120;
  var rainT = 0, rainNext = 14, spawnT = 0, orderT = 0, powerT = 9;
  var scroll = 0, elapsed = 0, frames = 0, fps = 60;
  var best = 0;
  try { best = Number(localStorage.getItem('cyclorush-best') || 0) || 0; } catch (e) { best = 0; }

  var player = { x: 450, y: PLAYER_Y, w: 58, h: 80, pedal: 0, vx: 0 };
  var obstacles = []; // scooters, buses, potholes, stalls, dogs, puddles
  var powerups = [];
  var orders = [];    // customers waiting on the sidewalk
  var particles = [];
  var floats = [];    // floating score text
  var rainDrops = [];

  function resetGame(m) {
    mode = m;
    score = 0; lives = 3; wave = 1; combo = 0; bestCombo = 0;
    deliveries = 0; crashes = 0; bells = 3; distance = 0;
    speed = 1; boostT = 0; raincoatT = 0; invulnT = 0; shakeT = 0;
    waveTime = 0; waveDeliveries = 0; modeTime = 0;
    timeLeft = mode === 'rush' ? 120 : 0;
    rainT = 0; rainNext = 12; spawnT = 0.4; orderT = 1.2; powerT = 8;
    scroll = 0; elapsed = 0;
    player.x = 450; player.vx = 0;
    obstacles = []; powerups = []; orders = []; particles = []; floats = [];
    state = 'playing';
    announce('Game started. ' + (mode === 'night' ? 'Night Shift.' : 'Rush Hour.'));
  }
  function announce(msg) { if (statusEl) statusEl.textContent = msg; }
  function addFloat(x, y, text, color) {
    floats.push({ x: x, y: y, text: text, color: color || '#fff', t: 0 });
  }
  function burst(x, y, color, n) {
    for (var i = 0; i < (n || 12); i++) {
      particles.push({
        x: x, y: y, vx: rand(-140, 140), vy: rand(-180, 40),
        t: 0, life: rand(0.4, 0.9), color: color, r: rand(2, 5),
      });
    }
  }

  // ------------------------------------------------------------- spawning
  function waveSpeed() { return 150 + wave * 28 + (mode === 'night' ? 20 : 0); }
  function spawnInterval() {
    return clamp(1.0 - wave * 0.12, 0.4, 1.0) * (mode === 'night' ? 0.9 : 1);
  }

  function spawnObstacle() {
    // Wave 5 is the Rush Hour Boss: walls of buses with a single gap lane.
    if (wave >= 5) {
      var gap = Math.floor(Math.random() * 3);
      for (var li = 0; li < 3; li++) {
        if (li === gap) continue;
        obstacles.push({
          kind: 'bus', x: LANES[li], y: -90, w: 118, h: 150,
          vy: 0.55, wob: 0, hue: randi(0, 360),
        });
      }
      if (Math.random() < 0.4) {
        obstacles.push({
          kind: 'scooter', x: LANES[gap], y: -220, w: 52, h: 74,
          vy: 1.35, wob: rand(0, 6.28), hue: randi(0, 360),
        });
      }
      return;
    }
    var roll = Math.random();
    var lane = pick(LANES);
    var y = -90;
    if (roll < 0.38) {
      obstacles.push({ kind: 'scooter', x: lane + rand(-14, 14), y: y, w: 52, h: 76, vy: rand(1.15, 1.5), wob: rand(0, 6.28), hue: randi(0, 360) });
    } else if (roll < 0.52) {
      obstacles.push({ kind: 'bus', x: lane, y: y - 40, w: 118, h: 150, vy: 0.55, wob: 0, hue: randi(0, 360) });
    } else if (roll < 0.66) {
      obstacles.push({ kind: 'pothole', x: lane + rand(-20, 20), y: y, w: 64, h: 34, vy: 1.0, wob: 0, hue: 0 });
    } else if (roll < 0.78) {
      // Market stall: wide, sits half on the shoulder, blocks the right lane.
      obstacles.push({ kind: 'stall', x: 660, y: y, w: 150, h: 84, vy: 0.85, wob: 0, hue: randi(0, 360) });
    } else if (roll < 0.90) {
      // Street dog: runs across the road sideways.
      obstacles.push({ kind: 'dog', x: rand(200, 700), y: y, w: 56, h: 30, vy: 1.0, vx: pick([-1, 1]) * rand(90, 150), wob: rand(0, 6.28), hue: 0 });
    } else {
      // Rain puddle: only a hazard while it is raining, otherwise a shine.
      obstacles.push({ kind: 'puddle', x: lane + rand(-20, 20), y: y, w: 96, h: 30, vy: 1.0, wob: 0, hue: 0 });
    }
  }

  function spawnOrder() {
    if (orders.length >= 2) return;
    var names = ['Co Hai', 'Chu Ba', 'Anh Tam', 'Co Ut', 'Ong Sau', 'Chi Lan'];
    var name = pick(names);
    // Avoid repeating the name of a waiting customer.
    for (var i = 0; i < orders.length; i++) if (orders[i].name === name) name = pick(names);
    orders.push({
      name: name, x: SHOULDER, y: -40,
      timer: 14, max: 14, dwell: 0, vy: 1.0, hue: randi(0, 360),
    });
  }

  function spawnPowerup() {
    var kind = 'coffee';
    var r = Math.random();
    if (r < 0.30) kind = 'coffee';
    else if (r < 0.58) kind = 'bell';
    else if (r < 0.85) kind = 'raincoat';
    else kind = 'rice'; // rare: an extra life
    powerups.push({
      kind: kind, x: pick(LANES), y: -40, w: 44, h: 44, vy: 1.0, t: 0,
    });
  }

  function applyPowerup(kind) {
    if (kind === 'coffee') { boostT = 6; addFloat(player.x, player.y - 60, 'ICED COFFEE! +SPEED', '#ffb347'); }
    else if (kind === 'bell') { bells = Math.min(5, bells + 1); addFloat(player.x, player.y - 60, '+1 BELL', '#ffd94d'); }
    else if (kind === 'raincoat') { raincoatT = 10; addFloat(player.x, player.y - 60, 'RAINCOAT 10s', '#7fd4ff'); }
    else if (kind === 'rice') { lives = Math.min(5, lives + 1); addFloat(player.x, player.y - 60, '+1 LIFE! STICKY RICE', '#ff9db0'); }
    sfx.pickup();
  }

  function ringBell() {
    if (state !== 'playing' || bells <= 0) return;
    bells--;
    sfx.bell();
    burst(player.x, player.y - 20, '#ffd94d', 16);
    // Scooters nearby scatter off the road; buses are too big to move.
    for (var i = 0; i < obstacles.length; i++) {
      var o = obstacles[i];
      if (o.kind !== 'scooter') continue;
      var dx = o.x - player.x, dy = o.y - player.y;
      if (dx * dx + dy * dy < 260 * 260) {
        o.scattered = true;
        o.vx = (dx >= 0 ? 1 : -1) * rand(160, 260);
        o.vy = 1.9;
      }
    }
  }

  function deliver(order) {
    var pts = 100 * (1 + combo);
    if (mode === 'night') pts = Math.round(pts * 1.5);
    score += pts;
    combo++;
    bestCombo = Math.max(bestCombo, combo);
    deliveries++;
    waveDeliveries++;
    sfx.ding();
    burst(order.x - 20, order.y - 10, '#ffe08a', 18);
    addFloat(order.x - 70, order.y - 46, '+' + pts + ' PHO DELIVERED!', '#ffe08a');
    if (combo >= 2) addFloat(player.x, player.y - 80, 'COMBO x' + (1 + combo), '#ff8a5c');
    orders.splice(orders.indexOf(order), 1);
    if (waveDeliveries >= 4) advanceWave();
  }

  function advanceWave() {
    waveDeliveries = 0;
    waveTime = 0;
    if (wave < 5) {
      wave++;
      sfx.wave();
      addFloat(W / 2, 220, 'WAVE ' + wave + ' — ' + DISTRICTS[wave - 1].name.toUpperCase(), '#7CFC9A');
      announce('Wave ' + wave + ', ' + DISTRICTS[wave - 1].name + '. Traffic gets faster.');
    } else {
      // Already at the boss wave: surviving the wall earns a bonus.
      score += 250;
      addFloat(W / 2, 220, 'GRIDLOCK SURVIVED! +250', '#7CFC9A');
    }
  }

  function crash(o) {
    if (invulnT > 0) return;
    lives--;
    crashes++;
    combo = 0;
    invulnT = 2;
    shakeT = 0.45;
    sfx.crash();
    burst(player.x, player.y, '#ff5c5c', 22);
    addFloat(player.x, player.y - 70, 'CRASH! -1 LIFE', '#ff6b6b');
    obstacles.splice(obstacles.indexOf(o), 1);
    if (lives <= 0) gameOver();
  }

  function gameOver() {
    state = 'over';
    if (score > best) {
      best = score;
      try { localStorage.setItem('cyclorush-best', String(best)); } catch (e) {}
    }
    if (engineGain) engineGain.gain.value = 0;
    if (rainGain) rainGain.gain.value = 0;
    announce('Game over. Final score ' + score + '. Press R to play again.');
  }

  // ---------------------------------------------------------------- update
  var keys = {};
  function update(dt) {
    elapsed += dt;
    frames++;
    // Frame-rate estimate, refreshed every second.
    if (!update._t) update._t = 0;
    update._t += dt;
    if (update._t >= 1) { fps = Math.round(frames / update._t); frames = 0; update._t = 0; }

    if (state !== 'playing') return;

    modeTime += dt;
    waveTime += dt;
    if (mode === 'rush') {
      timeLeft -= dt;
      if (timeLeft <= 0) { timeLeft = 0; gameOver(); return; }
    }
    if (waveTime >= 45 && wave < 5) advanceWave();

    // --- player speed: pedal up/down, boost, rain slowdown
    var target = 1;
    if (keys['arrowup'] || keys['w']) target = 1.55;
    if (keys['arrowdown'] || keys['s']) target = 0.55;
    if (boostT > 0) { target *= 1.4; boostT -= dt; }
    if (rainT > 0 && raincoatT <= 0) target *= 0.75;
    if (raincoatT > 0) raincoatT -= dt;
    speed += (target - speed) * Math.min(1, dt * 4);

    // --- steering: left/right (or A/D) with smooth velocity
    var steer = 0;
    if (keys['arrowleft'] || keys['a']) steer -= 1;
    if (keys['arrowright'] || keys['d']) steer += 1;
    player.vx += (steer * 520 - player.vx) * Math.min(1, dt * 8);
    player.x = clamp(player.x + player.vx * dt, ROAD_LEFT + 22, 930);
    player.pedal += dt * (6 + speed * 10);

    // --- rain cycle (from wave 2 on): 8s of rain every ~14s
    if (wave >= 2) {
      rainNext -= dt;
      if (rainNext <= 0 && rainT <= 0) {
        rainT = 8;
        rainNext = rand(12, 18);
        for (var ri = 0; ri < 90; ri++) {
          rainDrops.push({ x: rand(0, W), y: rand(-H, 0), s: rand(500, 800) });
        }
      }
    }
    if (rainT > 0) {
      rainT -= dt;
      if (Math.random() < 0.35) {
        rainDrops.push({ x: rand(0, W), y: -10, s: rand(500, 800) });
      }
    }
    for (var rd = rainDrops.length - 1; rd >= 0; rd--) {
      rainDrops[rd].y += rainDrops[rd].s * dt;
      rainDrops[rd].x -= 60 * dt;
      if (rainDrops[rd].y > H) rainDrops.splice(rd, 1);
    }

    // --- world scroll + distance trickle
    var worldSpeed = waveSpeed() * speed;
    scroll += worldSpeed * dt;
    distance += worldSpeed * dt;
    if (distance > 400) { score += 1; distance -= 400; }

    // --- spawns
    spawnT -= dt;
    if (spawnT <= 0) { spawnObstacle(); spawnT = spawnInterval() * rand(0.75, 1.25); }
    orderT -= dt;
    if (orderT <= 0) { spawnOrder(); orderT = rand(6, 9); }
    powerT -= dt;
    if (powerT <= 0) { spawnPowerup(); powerT = rand(10, 15); }

    // --- obstacles move down; dogs run sideways; scattered scooters flee
    for (var i = obstacles.length - 1; i >= 0; i--) {
      var o = obstacles[i];
      o.y += worldSpeed * o.vy * dt;
      o.wob += dt * 6;
      if (o.kind === 'scooter' && !o.scattered) o.x += Math.sin(o.wob) * 22 * dt;
      if (o.kind === 'dog' && o.vx) {
        o.x += o.vx * dt;
        if (o.x < ROAD_LEFT + 10 || o.x > ROAD_RIGHT - 10) o.vx *= -1;
      }
      if (o.scattered && o.vx) {
        o.x += o.vx * dt;
        if (o.x < ROAD_LEFT - 40 || o.x > ROAD_RIGHT + 60) { obstacles.splice(i, 1); continue; }
      }
      if (o.y > H + 120) { obstacles.splice(i, 1); continue; }
      // Puddles only hurt while it rains (and never with a raincoat).
      if (o.kind === 'puddle' && rainT <= 0) continue;
      if (o.kind === 'puddle' && raincoatT > 0) continue;
      if (invulnT <= 0 && overlap(player, o)) crash(o);
    }
    if (invulnT > 0) invulnT -= dt;
    if (shakeT > 0) shakeT -= dt;

    // --- power-ups drift down and get collected
    for (var p = powerups.length - 1; p >= 0; p--) {
      var pu = powerups[p];
      pu.y += worldSpeed * pu.vy * dt;
      pu.t += dt;
      if (pu.y > H + 40) { powerups.splice(p, 1); continue; }
      if (overlap(player, pu)) {
        applyPowerup(pu.kind);
        powerups.splice(p, 1);
      }
    }

    // --- orders: customers ride down the sidewalk with the world; the
    // cyclo pulls into the shoulder beside one to deliver.
    for (var q = orders.length - 1; q >= 0; q--) {
      var od = orders[q];
      od.timer -= dt;
      od.y += worldSpeed * od.vy * dt;
      if (od.y > H + 60) {
        orders.splice(q, 1);
        combo = 0;
        addFloat(od.x - 90, H - 90, od.name.toUpperCase() + ' GAVE UP...', '#9fb3c8');
        continue;
      }
      if (od.timer <= 0) {
        orders.splice(q, 1);
        combo = 0;
        sfx.lost();
        addFloat(od.x - 90, od.y - 50, 'PHO WENT COLD...', '#9fb3c8');
        continue;
      }
      // Delivery: cyclo in the shoulder strip, near the customer's height.
      if (player.x > 745 && Math.abs(player.y - od.y) < 78) {
        od.dwell += dt;
        if (od.dwell > 0.45) deliver(od);
      } else {
        od.dwell = 0;
      }
    }

    // --- particles and floating text
    for (var pt = particles.length - 1; pt >= 0; pt--) {
      var pa = particles[pt];
      pa.t += dt;
      pa.x += pa.vx * dt; pa.y += pa.vy * dt; pa.vy += 300 * dt;
      if (pa.t >= pa.life) particles.splice(pt, 1);
    }
    for (var f = floats.length - 1; f >= 0; f--) {
      floats[f].t += dt;
      floats[f].y -= 34 * dt;
      if (floats[f].t > 1.4) floats.splice(f, 1);
    }

    // --- engine hum follows speed
    if (engineOsc && audio && !muted) {
      engineOsc.frequency.value = 45 + speed * 55;
      engineGain.gain.value = 0.035 + speed * 0.02;
    }
    if (rainGain && audio) rainGain.gain.value = (!muted && rainT > 0) ? 0.05 : 0;
  }

  // ---------------------------------------------------------------- input
  function startMode(m) {
    ensureAudio();
    if (audio && audio.resume) audio.resume();
    resetGame(m);
  }
  function keyHandler(e) {
    var k = (e.key || '').toLowerCase();
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].indexOf(k) >= 0) e.preventDefault();
    if (e.type === 'keydown') {
      if (k === 'm') { muted = !muted; if (engineGain) engineGain.gain.value = 0; return; }
      if (k === 'p' && state === 'playing') { state = 'paused'; announce('Paused. Press P to resume.'); return; }
      if (k === 'p' && state === 'paused') { state = 'playing'; announce('Resumed.'); return; }
      if (k === 'r' && (state === 'over' || state === 'paused')) { startMode(mode); return; }
      if (state === 'title' && (k === '1' || k === 'enter')) { startMode('rush'); return; }
      if (state === 'title' && k === '2') { startMode('night'); return; }
      if (k === ' ' && state === 'playing') { ringBell(); return; }
      if (k === 'e' && state === 'playing') {
        for (var oi = 0; oi < orders.length; oi++) {
          var od = orders[oi];
          if (player.x > 745 && Math.abs(player.y - od.y) < 130) { deliver(od); break; }
        }
        return;
      }
      if ((k === 'e' || k === 'enter') && state === 'over') { startMode(mode); return; }
      keys[k] = true;
    } else {
      keys[k] = false;
    }
  }
  window.addEventListener('keydown', keyHandler);
  window.addEventListener('keyup', keyHandler);

  // Mouse: title-screen buttons + click-to-steer toward the pointer.
  canvas.addEventListener('click', function (e) {
    ensureAudio();
    if (state === 'title') {
      var r = canvas.getBoundingClientRect();
      var mx = (e.clientX - r.left) * (W / r.width);
      var my = (e.clientY - r.top) * (H / r.height);
      if (my >= 380 && my <= 440) {
        if (mx >= 230 && mx <= 460) startMode('rush');
        else if (mx >= 500 && mx <= 730) startMode('night');
      }
      return;
    }
    if (state === 'over') { startMode(mode); return; }
    if (state === 'playing') {
      var rr = canvas.getBoundingClientRect();
      var px = (e.clientX - rr.left) * (W / rr.width);
      player.x = clamp(px, ROAD_LEFT + 22, 930);
    }
  });
  canvas.addEventListener('mousemove', function (e) {
    if (state !== 'playing') return;
    var r = canvas.getBoundingClientRect();
    var px = (e.clientX - r.left) * (W / r.width);
    // Gentle mouse steering: the cyclo drifts toward the pointer.
    player.x = clamp(player.x + (px - player.x) * 0.08, ROAD_LEFT + 22, 930);
  });

  // --------------------------------------------------------------- render
  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawBackground() {
    var night = mode === 'night' && state !== 'title';
    // Ground base so no strip of the canvas is ever left unpainted.
    ctx.fillStyle = night ? '#0d0f1a' : '#241a12';
    ctx.fillRect(0, 0, W, H);
    // Sky
    var sky = ctx.createLinearGradient(0, 0, 0, 180);
    if (night) { sky.addColorStop(0, '#0b1026'); sky.addColorStop(1, '#1d2340'); }
    else { sky.addColorStop(0, '#ffd98a'); sky.addColorStop(1, '#ff9d5c'); }
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, 120);
    // Sun / moon
    ctx.fillStyle = night ? '#f4f1de' : '#fff3c4';
    ctx.beginPath(); ctx.arc(night ? 830 : 120, 52, night ? 26 : 32, 0, 6.2832); ctx.fill();
    if (!night) {
      ctx.fillStyle = 'rgba(255,243,196,0.35)';
      ctx.beginPath(); ctx.arc(120, 52, 46, 0, 6.2832); ctx.fill();
    }
    // Buildings on both sides of the road
    drawBuildings(0, 170);
    drawBuildings(760, 200);
    // Road
    ctx.fillStyle = night ? '#23262e' : '#3a3f47';
    ctx.fillRect(ROAD_LEFT, 0, ROAD_RIGHT - ROAD_LEFT, H);
    ctx.fillStyle = night ? '#2e323b' : '#464c56';
    ctx.fillRect(ROAD_LEFT, 0, 8, H);
    ctx.fillRect(ROAD_RIGHT - 8, 0, 8, H);
    // Lane dashes, scrolling with the world
    ctx.fillStyle = night ? '#8a8f7a' : '#f5d76e';
    var off = scroll % 56;
    for (var li = 0; li < 2; li++) {
      var lx = li === 0 ? 365 : 535;
      for (var y = -56 + off; y < H; y += 56) ctx.fillRect(lx - 3, y, 6, 30);
    }
    // Sidewalk (delivery strip) with shop awnings
    ctx.fillStyle = night ? '#2b2f3a' : '#c9a06a';
    ctx.fillRect(760, 0, 200, H);
    ctx.fillStyle = night ? '#343947' : '#d9b47e';
    ctx.fillRect(760, 0, 10, H);
    drawShops();
    // Centre line of the shoulder
    ctx.strokeStyle = night ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.18)';
    ctx.setLineDash([10, 12]);
    ctx.beginPath(); ctx.moveTo(758, 0); ctx.lineTo(758, H); ctx.stroke();
    ctx.setLineDash([]);
  }

  function drawBuildings(x0, w) {
    var night = mode === 'night' && state !== 'title';
    var palette = night
      ? ['#1a1e30', '#232842', '#171a2a']
      : ['#e2703a', '#d95f4b', '#c94f6d', '#e8a13c', '#7fae7a'];
    for (var i = 0; i < 5; i++) {
      var bx = x0 + i * (w / 5) + 4;
      var bh = 90 + ((i * 37) % 70);
      ctx.fillStyle = palette[i % palette.length];
      ctx.fillRect(bx, 0, w / 5 - 8, bh);
      // Windows
      ctx.fillStyle = night ? 'rgba(255,214,120,0.85)' : 'rgba(255,255,255,0.75)';
      for (var wy = 14; wy < bh - 12; wy += 24) {
        for (var wx = bx + 8; wx < bx + w / 5 - 18; wx += 20) {
          if ((wx + wy) % 3 !== 0) ctx.fillRect(wx, wy, 10, 12);
        }
      }
      // Roof trim
      ctx.fillStyle = night ? '#12142a' : '#8a2f2f';
      ctx.fillRect(bx, bh - 6, w / 5 - 8, 6);
    }
    // Street trees along the left edge
    ctx.fillStyle = night ? '#14261a' : '#3e7d44';
    for (var ty = 40 + (scroll * 0.4 % 160); ty < H + 80; ty += 160) {
      ctx.beginPath(); ctx.arc(150, ty, 22, 0, 6.2832); ctx.fill();
      ctx.fillStyle = night ? '#0e1a12' : '#6b4a2b';
      ctx.fillRect(146, ty + 10, 8, 26);
      ctx.fillStyle = night ? '#14261a' : '#3e7d44';
    }
  }

  function drawShops() {
    var night = mode === 'night' && state !== 'title';
    var awnings = ['#e2574c', '#f5b942', '#4fae8a', '#7a6fd0'];
    for (var i = 0; i < 4; i++) {
      var sy = 60 + i * 150 + ((scroll * 0.5) % 150) - 150;
      if (sy < -60 || sy > H + 40) continue;
      ctx.fillStyle = awnings[i % awnings.length];
      ctx.fillRect(782, sy, 150, 26);
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      for (var s = 0; s < 5; s++) ctx.fillRect(790 + s * 30, sy, 12, 26);
      ctx.fillStyle = night ? '#3a3f52' : '#8a6a44';
      ctx.fillRect(800, sy + 26, 120, 8);
      ctx.fillStyle = night ? '#d8c9a8' : '#5b4632';
      ctx.font = 'bold 13px Trebuchet MS, sans-serif';
      ctx.fillText(['PHO 24', 'BANH MI', 'CA PHE', 'COM TAM'][i], 806, sy + 52);
    }
  }

  function drawCyclo(x, y, pedal, invuln) {
    if (invuln && Math.floor(elapsed * 12) % 2 === 0) return; // blink
    ctx.save();
    ctx.translate(x, y);
    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.ellipse(0, 38, 34, 8, 0, 0, 6.2832); ctx.fill();
    // Rear wheel + front wheel
    ctx.strokeStyle = '#2b2b2b'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(-16, 22, 15, 0, 6.2832); ctx.stroke();
    ctx.beginPath(); ctx.arc(18, 22, 15, 0, 6.2832); ctx.stroke();
    ctx.strokeStyle = '#c9c9c9'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(-16, 7); ctx.lineTo(-16, 37); ctx.moveTo(-31, 22); ctx.lineTo(-1, 22); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(18, 7); ctx.lineTo(18, 37); ctx.moveTo(3, 22); ctx.lineTo(33, 22); ctx.stroke();
    // Passenger seat with a steaming pho bowl
    ctx.fillStyle = '#c0392b';
    roundRect(-30, -18, 34, 26, 5); ctx.fill();
    ctx.fillStyle = '#f5e6c8';
    roundRect(-28, -20, 30, 8, 3); ctx.fill();
    ctx.fillStyle = '#fff8e6';
    ctx.beginPath(); ctx.arc(-12, -24, 9, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#e2574c';
    ctx.beginPath(); ctx.arc(-12, -24, 6, 0, 6.2832); ctx.fill();
    // Steam curls
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2;
    var s = Math.sin(pedal * 2) * 2;
    ctx.beginPath(); ctx.moveTo(-14 + s, -32); ctx.quadraticCurveTo(-10 + s, -40, -14 + s, -47); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-8 + s, -32); ctx.quadraticCurveTo(-4 + s, -40, -8 + s, -47); ctx.stroke();
    // Driver: pedalling figure
    var legSwing = Math.sin(pedal) * 7;
    ctx.strokeStyle = '#2f6db3'; ctx.lineWidth = 5; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(8, -2); ctx.lineTo(14 + legSwing, 16); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(8, -2); ctx.lineTo(12 - legSwing, 16); ctx.stroke();
    ctx.fillStyle = '#2f6db3';
    roundRect(2, -22, 20, 22, 6); ctx.fill(); // torso
    ctx.fillStyle = '#f2c89b';
    ctx.beginPath(); ctx.arc(12, -28, 8, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#f5d76e'; // conical hat (non la)
    ctx.beginPath(); ctx.moveTo(2, -30); ctx.quadraticCurveTo(12, -44, 22, -30); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#8a6a44'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(12, -14); ctx.lineTo(26, -6); ctx.stroke(); // arm to handlebar
    ctx.fillStyle = '#2b2b2b';
    ctx.fillRect(24, -10, 10, 3);
    ctx.restore();
  }

  function drawScooter(o) {
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath(); ctx.ellipse(0, 34, 26, 6, 0, 0, 6.2832); ctx.fill();
    ctx.strokeStyle = '#222'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(-14, 20, 12, 0, 6.2832); ctx.stroke();
    ctx.beginPath(); ctx.arc(16, 20, 12, 0, 6.2832); ctx.stroke();
    ctx.fillStyle = 'hsl(' + o.hue + ',70%,55%)';
    roundRect(-20, -8, 42, 22, 8); ctx.fill();
    ctx.fillStyle = '#f2c89b';
    ctx.beginPath(); ctx.arc(2, -22, 8, 0, 6.2832); ctx.fill();
    ctx.fillStyle = 'hsl(' + o.hue + ',70%,45%)';
    ctx.beginPath(); ctx.arc(2, -23, 9, Math.PI, 0); ctx.fill(); // helmet
    ctx.fillStyle = '#333';
    ctx.fillRect(-14, -30, 10, 6); // rider's bag
    ctx.restore();
  }

  function drawBus(o) {
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.ellipse(0, 76, 56, 9, 0, 0, 6.2832); ctx.fill();
    ctx.fillStyle = 'hsl(' + o.hue + ',55%,52%)';
    roundRect(-59, -75, 118, 150, 12); ctx.fill();
    ctx.fillStyle = '#f5d76e';
    ctx.fillRect(-59, 20, 118, 10);
    ctx.fillStyle = '#bfe3ff';
    for (var i = 0; i < 3; i++) ctx.fillRect(-50 + i * 36, -58, 28, 34);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 15px Trebuchet MS, sans-serif';
    ctx.fillText('XE BUYT', -38, 58);
    ctx.fillStyle = '#2b2b2b';
    ctx.beginPath(); ctx.arc(-34, 74, 13, 0, 6.2832); ctx.fill();
    ctx.beginPath(); ctx.arc(34, 74, 13, 0, 6.2832); ctx.fill();
    ctx.restore();
  }

  function drawPothole(o) {
    ctx.fillStyle = '#1c1a18';
    ctx.beginPath(); ctx.ellipse(o.x, o.y, 32, 15, 0, 0, 6.2832); ctx.fill();
    ctx.strokeStyle = '#555'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(o.x - 34, o.y + 4); ctx.lineTo(o.x - 20, o.y - 2); ctx.lineTo(o.x - 8, o.y + 6); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(o.x + 10, o.y - 6); ctx.lineTo(o.x + 22, o.y + 2); ctx.lineTo(o.x + 34, o.y - 2); ctx.stroke();
  }

  function drawStall(o) {
    ctx.save();
    ctx.translate(o.x, o.y);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.ellipse(0, 40, 70, 8, 0, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#8a5a2b';
    ctx.fillRect(-70, 0, 140, 40);
    ctx.fillStyle = 'hsl(' + o.hue + ',65%,55%)';
    ctx.fillRect(-76, -26, 152, 28);
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    for (var i = 0; i < 6; i++) ctx.fillRect(-70 + i * 25, -26, 12, 28);
    ctx.fillStyle = '#e8a13c';
    ctx.beginPath(); ctx.arc(-40, 12, 9, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#7fae7a';
    ctx.beginPath(); ctx.arc(-8, 12, 9, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#e2574c';
    ctx.beginPath(); ctx.arc(24, 12, 9, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 13px Trebuchet MS, sans-serif';
    ctx.fillText('CHO', 48, 18);
    ctx.restore();
  }

  function drawDog(o) {
    ctx.save();
    ctx.translate(o.x, o.y);
    var run = Math.sin(o.wob * 2) * 4;
    ctx.fillStyle = '#a8763e';
    ctx.beginPath(); ctx.ellipse(0, 0, 26, 11, 0, 0, 6.2832); ctx.fill();
    ctx.beginPath(); ctx.arc(24, -8, 9, 0, 6.2832); ctx.fill();
    ctx.beginPath(); ctx.moveTo(18, -16); ctx.lineTo(20, -24); ctx.lineTo(24, -16); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#a8763e'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(-24, -2); ctx.quadraticCurveTo(-34, -12, -30, -18); ctx.stroke();
    ctx.strokeStyle = '#7a5228'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(-14, 8); ctx.lineTo(-14 + run, 15); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(14, 8); ctx.lineTo(14 - run, 15); ctx.stroke();
    ctx.fillStyle = '#222';
    ctx.beginPath(); ctx.arc(27, -10, 2, 0, 6.2832); ctx.fill();
    ctx.restore();
  }

  function drawPuddle(o) {
    ctx.fillStyle = rainT > 0 ? 'rgba(90,160,220,0.85)' : 'rgba(120,180,230,0.5)';
    ctx.beginPath(); ctx.ellipse(o.x, o.y, 48, 14, 0, 0, 6.2832); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.beginPath(); ctx.ellipse(o.x - 14, o.y - 3, 16, 4, 0, 0, 6.2832); ctx.fill();
  }

  function drawPowerup(pu) {
    var bob = Math.sin(pu.t * 4) * 4;
    ctx.save();
    ctx.translate(pu.x, pu.y + bob);
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.beginPath(); ctx.arc(0, 0, 24, 0, 6.2832); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(0, 0, 24, 0, 6.2832); ctx.stroke();
    ctx.font = '22px Trebuchet MS, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    var icon = { coffee: '☕', bell: '🔔', raincoat: '🧥', rice: '🍚' }[pu.kind] || '?';
    ctx.fillText(icon, 0, 1);
    ctx.font = 'bold 10px Trebuchet MS, sans-serif';
    ctx.fillStyle = '#fff';
    ctx.fillText(pu.kind.toUpperCase(), 0, 34);
    ctx.restore();
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  }

  function drawCustomer(od) {
    ctx.save();
    ctx.translate(od.x, od.y);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath(); ctx.ellipse(0, 30, 20, 5, 0, 0, 6.2832); ctx.fill();
    // Body in ao dai colours
    ctx.fillStyle = 'hsl(' + od.hue + ',65%,60%)';
    roundRect(-13, -8, 26, 38, 8); ctx.fill();
    ctx.fillStyle = '#f2c89b';
    ctx.beginPath(); ctx.arc(0, -16, 9, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#f5d76e';
    ctx.beginPath(); ctx.moveTo(-12, -18); ctx.quadraticCurveTo(0, -34, 12, -18); ctx.closePath(); ctx.fill();
    // Waving arm when the cyclo is near
    ctx.strokeStyle = '#f2c89b'; ctx.lineWidth = 4; ctx.lineCap = 'round';
    var wave = player.x > 700 ? Math.sin(elapsed * 10) * 8 : 0;
    ctx.beginPath(); ctx.moveTo(-12, 2); ctx.lineTo(-26, -12 + wave); ctx.stroke();
    // Steaming pho bowl in hand
    ctx.fillStyle = '#fff8e6';
    ctx.beginPath(); ctx.arc(14, 2, 9, 0, 6.2832); ctx.fill();
    ctx.fillStyle = '#e2574c';
    ctx.beginPath(); ctx.arc(14, 2, 6, 0, 6.2832); ctx.fill();
    // Cooling timer ring above the customer
    var frac = od.timer / od.max;
    ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(0, -44, 14, 0, 6.2832); ctx.stroke();
    ctx.strokeStyle = frac > 0.5 ? '#7CFC9A' : frac > 0.25 ? '#ffd94d' : '#ff5c5c';
    ctx.beginPath(); ctx.arc(0, -44, 14, -Math.PI / 2, -Math.PI / 2 + frac * 6.2832); ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px Trebuchet MS, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(Math.ceil(od.timer) + 's', 0, -40);
    ctx.fillText(od.name, 0, 48);
    ctx.textAlign = 'left';
    ctx.restore();
    // Delivery prompt when in range
    if (player.x > 745 && Math.abs(player.y - od.y) < 78) {
      ctx.fillStyle = '#ffe08a';
      ctx.font = 'bold 18px Trebuchet MS, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('DELIVERING...', od.x - 90, od.y - 62);
      ctx.textAlign = 'left';
    }
  }

  // ------------------------------------------------------------------ HUD
  function drawHUD() {
    var night = mode === 'night' && state !== 'title';
    // Top bar
    ctx.fillStyle = night ? 'rgba(8,10,24,0.72)' : 'rgba(20,12,6,0.72)';
    ctx.fillRect(0, 0, W, 64);
    // Lives, top-left: little cyclo icons
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 15px Trebuchet MS, sans-serif';
    ctx.fillText('LIVES', 16, 26);
    for (var i = 0; i < 5; i++) {
      var lx = 20 + i * 30, ly = 44;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.globalAlpha = i < lives ? 1 : 0.25;
      ctx.fillStyle = '#f5b942';
      ctx.beginPath(); ctx.arc(-6, 0, 6, 0, 6.2832); ctx.fill();
      ctx.beginPath(); ctx.arc(7, 0, 6, 0, 6.2832); ctx.fill();
      ctx.fillStyle = '#c0392b';
      ctx.fillRect(-10, -10, 20, 8);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    // Score, top centre
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd94d';
    ctx.font = 'bold 30px Trebuchet MS, sans-serif';
    ctx.fillText(String(score), W / 2, 34);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 12px Trebuchet MS, sans-serif';
    ctx.fillText('SCORE', W / 2, 52);
    if (combo >= 2) {
      ctx.fillStyle = '#ff8a5c';
      ctx.font = 'bold 16px Trebuchet MS, sans-serif';
      ctx.fillText('COMBO x' + combo, W / 2, 62 - 2);
    }
    ctx.textAlign = 'left';
    // Wave / district, top-right
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 17px Trebuchet MS, sans-serif';
    ctx.fillText('WAVE ' + wave + ' / 5', W - 16, 26);
    ctx.fillStyle = '#ffd94d';
    ctx.font = 'bold 13px Trebuchet MS, sans-serif';
    ctx.fillText(DISTRICTS[wave - 1].name.toUpperCase(), W - 16, 46);
    ctx.textAlign = 'left';
    // Order cooling bar under the score (when an order is waiting)
    if (orders.length > 0) {
      var od = orders[0];
      var bw = 220, bx = W / 2 - bw / 2, by = 70;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      roundRect(bx - 6, by - 4, bw + 12, 22, 8); ctx.fill();
      var frac = od.timer / od.max;
      ctx.fillStyle = frac > 0.5 ? '#7CFC9A' : frac > 0.25 ? '#ffd94d' : '#ff5c5c';
      ctx.fillRect(bx, by, bw * frac, 14);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 12px Trebuchet MS, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('PHO FOR ' + od.name.toUpperCase() + ' — ' + Math.ceil(od.timer) + 's', W / 2, by + 12);
      ctx.textAlign = 'left';
    }
    // Rush Hour countdown
    if (mode === 'rush' && state === 'playing') {
      ctx.fillStyle = timeLeft <= 15 ? '#ff6b6b' : '#fff';
      ctx.font = 'bold 20px Trebuchet MS, sans-serif';
      ctx.textAlign = 'center';
      var mm = Math.floor(timeLeft / 60), ss = Math.floor(timeLeft % 60);
      ctx.fillText((mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss, W / 2, 100);
      ctx.textAlign = 'left';
    }
    // Bell charges + active power-ups, bottom-left
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    roundRect(12, H - 44, 250, 32, 8); ctx.fill();
    ctx.fillStyle = '#ffd94d';
    ctx.font = 'bold 15px Trebuchet MS, sans-serif';
    var bellStr = '';
    for (var b = 0; b < bells; b++) bellStr += '🔔';
    ctx.fillText('BELL ' + bellStr + '  (SPACE)', 22, H - 22);
    var pw = '';
    if (boostT > 0) pw += ' ☕' + Math.ceil(boostT) + 's';
    if (raincoatT > 0) pw += ' 🧥' + Math.ceil(raincoatT) + 's';
    if (pw) {
      ctx.fillStyle = '#7fd4ff';
      ctx.fillText(pw, 22, H - 52);
    }
    // Mode tag, bottom-right
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    roundRect(W - 178, H - 44, 166, 32, 8); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 14px Trebuchet MS, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(mode === 'night' ? '🌙 NIGHT SHIFT x1.5' : '☀️ RUSH HOUR', W - 24, H - 22);
    ctx.textAlign = 'left';
    if (muted) {
      ctx.fillStyle = '#ff9db0';
      ctx.font = 'bold 14px Trebuchet MS, sans-serif';
      ctx.fillText('MUTED (M)', W - 120, H - 56);
    }
  }

  function drawTitle() {
    ctx.fillStyle = 'rgba(20,10,4,0.55)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd94d';
    ctx.font = 'bold 64px Trebuchet MS, sans-serif';
    ctx.fillText('CYCLO RUSH', W / 2, 130);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 22px Trebuchet MS, sans-serif';
    ctx.fillText('Pedal a cyclo through Saigon traffic.', W / 2, 170);
    ctx.fillText('Dodge scooters. Deliver pho before it cools.', W / 2, 200);
    // Mode buttons
    ctx.fillStyle = '#e2574c';
    roundRect(230, 380, 230, 60, 12); ctx.fill();
    ctx.fillStyle = '#2f6db3';
    roundRect(500, 380, 230, 60, 12); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 22px Trebuchet MS, sans-serif';
    ctx.fillText('1 · RUSH HOUR', 345, 406);
    ctx.fillText('2 · NIGHT SHIFT', 615, 406);
    ctx.font = '13px Trebuchet MS, sans-serif';
    ctx.fillStyle = '#ffe08a';
    ctx.fillText('120 seconds of timed deliveries', 345, 428);
    ctx.fillText('dark streets, headlight, x1.5 score', 615, 428);
    // How to play
    ctx.fillStyle = '#fff';
    ctx.font = '16px Trebuchet MS, sans-serif';
    ctx.fillText('HOW TO PLAY', W / 2, 480);
    ctx.font = '15px Trebuchet MS, sans-serif';
    ctx.fillStyle = '#e8ddc0';
    ctx.fillText('← → steer  ·  ↑ pedal faster  ·  ↓ slow down  ·  SPACE ring the bell to scatter scooters', W / 2, 506);
    ctx.fillText('Pull into the right shoulder beside a waiting customer to deliver their pho', W / 2, 530);
    ctx.fillText('3 lives. 5 districts. Wave 5 is the 5:30 PM gridlock wall.  P pause · M mute', W / 2, 554);
    if (best > 0) {
      ctx.fillStyle = '#ffd94d';
      ctx.font = 'bold 16px Trebuchet MS, sans-serif';
      ctx.fillText('BEST SCORE: ' + best, W / 2, 596);
    }
    ctx.textAlign = 'left';
  }

  function drawPaused() {
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 44px Trebuchet MS, sans-serif';
    ctx.fillText('PAUSED', W / 2, H / 2 - 10);
    ctx.font = '18px Trebuchet MS, sans-serif';
    ctx.fillText('Press P to resume · R to restart', W / 2, H / 2 + 30);
    ctx.textAlign = 'left';
  }

  function drawGameOver() {
    ctx.fillStyle = 'rgba(20,6,6,0.72)';
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ff6b6b';
    ctx.font = 'bold 56px Trebuchet MS, sans-serif';
    ctx.fillText('GAME OVER', W / 2, 190);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 26px Trebuchet MS, sans-serif';
    ctx.fillText('FINAL SCORE: ' + score, W / 2, 250);
    ctx.font = '19px Trebuchet MS, sans-serif';
    ctx.fillStyle = '#ffe08a';
    ctx.fillText('Deliveries: ' + deliveries + '   ·   Best combo: x' + bestCombo +
      '   ·   Crashes: ' + crashes + '   ·   Wave reached: ' + wave, W / 2, 292);
    ctx.fillText('District reached: ' + DISTRICTS[wave - 1].name, W / 2, 322);
    if (score >= best && score > 0) {
      ctx.fillStyle = '#7CFC9A';
      ctx.font = 'bold 22px Trebuchet MS, sans-serif';
      ctx.fillText('★ NEW BEST SCORE! ★', W / 2, 366);
    }
    ctx.fillStyle = '#fff';
    ctx.font = '18px Trebuchet MS, sans-serif';
    ctx.fillText('Press R or click to ride again', W / 2, 420);
    ctx.textAlign = 'left';
  }

  function drawNightMask() {
    // Darkness with a headlight pool around the cyclo: a radial gradient
    // that is clear near the rider and opaque at the edges, plus a soft
    // light cone reaching up the road. Source-over only — nothing is erased.
    var g = ctx.createRadialGradient(player.x, player.y - 40, 60, player.x, player.y - 40, 430);
    g.addColorStop(0, 'rgba(4,6,18,0)');
    g.addColorStop(0.45, 'rgba(4,6,18,0.5)');
    g.addColorStop(1, 'rgba(4,6,18,0.88)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    var cg = ctx.createLinearGradient(0, player.y, 0, player.y - 420);
    cg.addColorStop(0, 'rgba(255,240,180,0.10)');
    cg.addColorStop(1, 'rgba(255,240,180,0)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.moveTo(player.x - 50, player.y);
    ctx.lineTo(player.x - 210, player.y - 420);
    ctx.lineTo(player.x + 210, player.y - 420);
    ctx.lineTo(player.x + 50, player.y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function render() {
    ctx.save();
    if (shakeT > 0) ctx.translate(rand(-6, 6), rand(-6, 6));
    drawBackground();
    if (state === 'title') {
      // A parked cyclo and a couple of scooters cruise behind the title.
      drawCyclo(450, 330, elapsed * 6, false);
      drawTitle();
      ctx.restore();
      return;
    }
    // Entities, sorted so nearer things draw later.
    var drawables = [];
    for (var i = 0; i < obstacles.length; i++) drawables.push({ y: obstacles[i].y, f: obstacles[i] });
    for (var j = 0; j < powerups.length; j++) drawables.push({ y: powerups[j].y, f: powerups[j], pu: true });
    drawables.sort(function (a, b) { return a.y - b.y; });
    for (var k = 0; k < drawables.length; k++) {
      var d = drawables[k];
      if (d.pu) { drawPowerup(d.f); continue; }
      var o = d.f;
      if (o.kind === 'scooter') drawScooter(o);
      else if (o.kind === 'bus') drawBus(o);
      else if (o.kind === 'pothole') drawPothole(o);
      else if (o.kind === 'stall') drawStall(o);
      else if (o.kind === 'dog') drawDog(o);
      else if (o.kind === 'puddle') drawPuddle(o);
    }
    for (var q = 0; q < orders.length; q++) drawCustomer(orders[q]);
    drawCyclo(player.x, player.y, player.pedal, invulnT > 0);
    // Particles
    for (var p = 0; p < particles.length; p++) {
      var pa = particles[p];
      ctx.globalAlpha = 1 - pa.t / pa.life;
      ctx.fillStyle = pa.color;
      ctx.beginPath(); ctx.arc(pa.x, pa.y, pa.r, 0, 6.2832); ctx.fill();
    }
    ctx.globalAlpha = 1;
    // Rain streaks
    if (rainT > 0) {
      ctx.strokeStyle = 'rgba(180,210,255,0.5)';
      ctx.lineWidth = 1.5;
      for (var r = 0; r < rainDrops.length; r++) {
        var rd = rainDrops[r];
        ctx.beginPath(); ctx.moveTo(rd.x, rd.y); ctx.lineTo(rd.x - 8, rd.y + 18); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(140,180,230,0.12)';
      ctx.fillRect(0, 0, W, H);
    }
    // Floating score text
    ctx.textAlign = 'center';
    for (var f = 0; f < floats.length; f++) {
      var fl = floats[f];
      ctx.globalAlpha = 1 - fl.t / 1.4;
      ctx.fillStyle = fl.color;
      ctx.font = 'bold 18px Trebuchet MS, sans-serif';
      ctx.fillText(fl.text, fl.x, fl.y);
    }
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
    // Night headlight cone
    if (mode === 'night') drawNightMask();
    drawHUD();
    if (state === 'paused') drawPaused();
    if (state === 'over') drawGameOver();
    ctx.restore();
  }

  // ------------------------------------------------------------------ loop
  var last = 0;
  function frame(ts) {
    var dt = Math.min(0.05, (ts - last) / 1000 || 0.016);
    last = ts;
    update(dt);
    render();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // ------------------------------------------------------- test/debug hooks
  // Playwright playtests drive the game through these; they read state only.
  window.CYCLO = {
    get state() { return state; },
    get mode() { return mode; },
    get score() { return score; },
    get lives() { return lives; },
    get wave() { return wave; },
    get deliveries() { return deliveries; },
    get crashes() { return crashes; },
    get bells() { return bells; },
    get orders() { return orders.length; },
    get fps() { return fps; },
    get errors() { return window.__cycloErrors.slice(); },
    start: function (m) { startMode(m || 'rush'); },
    ringBell: ringBell,
    playerX: function () { return player.x; },
    playerY: function () { return player.y; },
    debug: function () {
      return {
        player: { x: player.x, y: player.y },
        obstacles: obstacles.map(function (o) { return { kind: o.kind, x: o.x, y: o.y, w: o.w, h: o.h }; }),
        orders: orders.map(function (o) { return { name: o.name, x: o.x, y: o.y, timer: o.timer }; }),
        powerups: powerups.map(function (p) { return { kind: p.kind, x: p.x, y: p.y }; }),
      };
    },
  };

  // Query param autostart, used only by the screenshot / playtest scripts:
  //   game/index.html?mode=night&autostart=1
  try {
    var qs = new URLSearchParams(window.location.search);
    if (qs.get('autostart') === '1') {
      startMode(qs.get('mode') === 'night' ? 'night' : 'rush');
    }
  } catch (e) { /* no query support: title screen stays */ }
})();
