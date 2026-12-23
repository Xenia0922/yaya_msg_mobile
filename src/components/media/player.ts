export function getPlayerHtml(
  streamUrl: string,
  posterUrl?: string,
  initialTime?: number,
  showControls = true,
  extraHeaders: Record<string, string> = {},
  volumeBoost = 1,
  coverPortrait = false,
): string {
  const poster = posterUrl || '';
  const startTime =
    Number.isFinite(initialTime) && (initialTime as number) > 0 ? (initialTime as number) : 0;

  const videoControls = showControls ? 'controls' : '';

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
 *{margin:0;padding:0;box-sizing:border-box}
  body{background:#000;display:flex;align-items:center;justify-content:center;width:100vw;height:100vh;overflow:hidden}
  #player-wrapper{position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center}
  video{width:100%;height:auto;max-height:100vh;background:#000}
  #loading{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:#5a5a5a;font-size:14px;font-family:system-ui,-apple-system,sans-serif}
  .spinner{border:2px solid #333;border-top:2px solid #FF6B93;border-radius:50%;width:24px;height:24px;animation:spin 1s linear infinite;margin:0 auto 8px}
  @keyframes spin{0%{transform:rotate(0deg)}100%{transform:rotate(360deg)}}
  #error{display:none;position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);color:#ff4444;font-size:13px;font-family:system-ui,-apple-system,sans-serif;text-align:center;padding:16px;line-height:1.6}
</style>
<script src="https://cdn.jsdelivr.net/npm/mpegts.js@1.7.3/dist/mpegts.js"></script>
<script src="https://cdn.jsdelivr.net/npm/hls.js@1.4.0/dist/hls.min.js"></script>
</head>
<body>
<div id="player-wrapper">
  <video id="video" ${videoControls} autoplay playsinline webkit-playsinline poster="${poster}"></video>
  <div id="loading">
    <div class="spinner"></div>
  </div>
  <div id="error"></div>
</div>
<script>
(function() {
  var video = document.getElementById('video');
  function updateVideoFit() {
    var cover = ${JSON.stringify(coverPortrait)} && video.videoWidth > 0 && video.videoWidth < video.videoHeight && window.innerWidth < window.innerHeight;
    video.style.height = cover ? '100%' : 'auto';
    video.style.objectFit = cover ? 'cover' : 'contain';
  }
  video.addEventListener('loadedmetadata', updateVideoFit);
  video.addEventListener('resize', updateVideoFit);
  window.addEventListener('resize', updateVideoFit);
  var loading = document.getElementById('loading');
  var errorDiv = document.getElementById('error');
  var errorSent = false;

  function showError(msg) {
    loading.style.display = 'none';
    errorDiv.style.display = 'block';
    errorDiv.textContent = msg;
    if (!errorSent && window.ReactNativeWebView) {
      errorSent = true;
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'error', error: String(msg || '网页播放器错误').slice(0, 160) })); } catch (e) {}
    }
  }

  function hideLoading() {
    loading.style.display = 'none';
  }

  var startTime = ${JSON.stringify(startTime)};
  var EXTRA_HEADERS = ${JSON.stringify(extraHeaders || {})};
  var VOLUME_BOOST = ${JSON.stringify(volumeBoost || 1)};
  if (VOLUME_BOOST > 1.0001) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        var actx = new AC();
        var boostNode = actx.createGain();
        boostNode.gain.value = VOLUME_BOOST;
        var medSrc = actx.createMediaElementSource(video);
        medSrc.connect(boostNode);
        boostNode.connect(actx.destination);
        function resumeAudio() { if (actx.state === 'suspended') actx.resume().catch(function(){}); }
        document.addEventListener('touchstart', resumeAudio, { passive: true });
        document.addEventListener('click', resumeAudio);
        video.addEventListener('playing', resumeAudio);
        video.addEventListener('canplay', resumeAudio);
      }
    } catch (e) {}
  }
  function applyHeaders(xhr) {
    try {
      for (var k in EXTRA_HEADERS) {
        if (EXTRA_HEADERS.hasOwnProperty(k)) xhr.setRequestHeader(k, EXTRA_HEADERS[k]);
      }
    } catch (e) {}
  }
  function makeXhrSetup() { return function(xhr) { applyHeaders(xhr); }; }

  var rafProgressId = 0;
  var lastRafPostAt = 0;

  function reportProgress() {
    if (window.ReactNativeWebView && video.currentTime > 0) {
      lastRafPostAt = Date.now();
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'progress', time: video.currentTime }));
      } catch (e) {}
    }
  }
  function stopRafProgress() {
    if (rafProgressId) {
      cancelAnimationFrame(rafProgressId);
      rafProgressId = 0;
    }
  }
  function tickRafProgress() {
    rafProgressId = 0;
    if (video.paused || video.ended || !(video.playbackRate > 1)) return;
    var now = Date.now();
    var minInterval = Math.max(25, Math.round(80 / Math.max(1, video.playbackRate || 1)));
    if (now - lastRafPostAt >= minInterval) {
      reportProgress();
    }
    rafProgressId = requestAnimationFrame(tickRafProgress);
  }
  function syncRafProgress() {
    if (!video.paused && !video.ended && video.playbackRate > 1 && typeof requestAnimationFrame === 'function') {
      if (!rafProgressId) rafProgressId = requestAnimationFrame(tickRafProgress);
    } else {
      stopRafProgress();
    }
  }
  video.addEventListener('play', syncRafProgress);
  video.addEventListener('playing', syncRafProgress);
  video.addEventListener('ratechange', function() {
    reportProgress();
    syncRafProgress();
  });
  video.addEventListener('pause', function() {
    stopRafProgress();
    reportProgress();
  });
  video.addEventListener('emptied', stopRafProgress);
  video.addEventListener('ended', function() {
    stopRafProgress();
    if (window.ReactNativeWebView) {
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'ended' })); } catch (e) {}
    }
  });
  window.addEventListener('pagehide', stopRafProgress);
  window.addEventListener('beforeunload', stopRafProgress);
  setInterval(function() {
    if (!video.paused && !rafProgressId && Date.now() - lastRafPostAt >= 1500) reportProgress();
  }, 2000);

  var startedSent = false;
  function markStarted() {
    hideLoading();
    if (!startedSent && window.ReactNativeWebView) {
      startedSent = true;
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'started' })); } catch (e) {}
    }
  }
  video.addEventListener('playing', markStarted);
  video.addEventListener('canplay', markStarted);
  video.addEventListener('error', function() { showError('视频源错误'); });

  function reportDuration() {
    if (!window.ReactNativeWebView) return;
    var d = video.duration;
    if (isFinite(d) && d > 0) {
      try { window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'duration', duration: d })); } catch (e) {}
    }
  }
  video.addEventListener('loadedmetadata', function() {
    if (startTime && startTime > 0) {
      try { video.currentTime = startTime; } catch (e) {}
    }
    reportVideoSize();
    reportDuration();
  });
  video.addEventListener('durationchange', reportDuration);
  video.addEventListener('resize', reportVideoSize);
  video.addEventListener('playing', reportVideoSize);
  function reportVideoSize() {
    if (!window.ReactNativeWebView) return;
    var w = video.videoWidth, h = video.videoHeight;
    if (w > 0 && h > 0) {
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'videosize', width: w, height: h }));
      } catch (e) {}
    }
  }

  if (window.ReactNativeWebView) {
    window.addEventListener('message', function(ev) {
      var msg = {};
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      try {
        if (msg.type === 'seek' && typeof msg.time === 'number') video.currentTime = msg.time;
        else if (msg.type === 'rate' && msg.rate > 0) video.playbackRate = msg.rate;
        else if (msg.type === 'play') video.play();
        else if (msg.type === 'pause') video.pause();
      } catch (e) {}
    }, true);
  }

  var url = ${JSON.stringify(streamUrl)};
  var ext = url.split('?')[0].split('#')[0].toLowerCase();

  function tryNative() {
    video.src = url;
    video.load();
    video.play().then(function() {
      hideLoading();
    }).catch(function(e) {
      showError('网页原生播放失败: ' + e.message);
    });
  }

  try {
    if (ext.endsWith('.m3u8') || url.indexOf('m3u8') > -1 || url.indexOf('.ts') > -1) {
      if (window.Hls && Hls.isSupported()) {
        var hls = new Hls({ enableWorker: true, lowLatencyMode: false, xhrSetup: makeXhrSetup() });
        hls.loadSource(url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, function() {
          hideLoading();
          video.play().catch(function(){});
        });
        hls.on(Hls.Events.ERROR, function(evt, data) {
          if (data.fatal) {
            showError('HLS 加载失败');
            hls.destroy();
          }
        });
      } else {
        tryNative();
      }
    } else if (ext.endsWith('.flv') || url.indexOf('flv') > -1) {
      if (window.mpegts && mpegts.isSupported()) {
        var flv = mpegts.createPlayer({
          type: 'flv',
          url: url,
          isLive: true,
          hasAudio: true,
          hasVideo: true,
          enableStashBuffer: false,
          stashInitialSize: 128,
          xhrSetup: makeXhrSetup()
        });
        flv.attachMediaElement(video);
        flv.load();
        flv.play().then(function() {
          hideLoading();
        }).catch(function(e) {
          showError('FLV 播放失败: ' + e.message);
        });
        flv.on(mpegts.Events.ERROR, function() {
          showError('FLV 加载失败');
          flv.destroy();
        });
      } else {
        tryNative();
      }
    } else {
      tryNative();
    }
  } catch(e) {
    showError('网页播放器异常: ' + e.message);
  }
})();
</script>
</body>
</html>`;
}

export default { getPlayerHtml };
