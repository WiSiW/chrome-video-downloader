document.addEventListener('DOMContentLoaded', async () => {
  const contentDiv = document.getElementById('content');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      contentDiv.innerHTML = '<div class="error-box">无法获取当前页面</div>';
      return;
    }

    // 1. 先注入 hook（如果 background 的 registerContentScripts 还没生效）
    await injectHook(tab.id);

    // 2. 扫描页面
    const videos = await scanVideos(tab.id);

    // 3. 构建 UI
    buildUI(videos, tab.id);

  } catch (err) {
    contentDiv.innerHTML = `<div class="error-box">出错了: ${err.message}</div>`;
    console.error(err);
  }
});

// ============ 注入 Hook 到页面主世界 ============
async function injectHook(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['hook.js'],
      world: 'MAIN'
    });
  } catch (e) {
    // 可能已注入或页面限制，忽略
  }
}

// ============ 扫描页面视频 ============
async function scanVideos(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const videos = Array.from(document.querySelectorAll('video'));
      const videoList = videos.map((v, idx) => {
        const src = v.currentSrc || v.src || '';
        return {
          index: idx,
          src: src,
          width: v.videoWidth,
          height: v.videoHeight,
          duration: v.duration && !isNaN(v.duration) ? Math.round(v.duration) : 0,
          readyState: v.readyState
        };
      }).filter(v => v.src && v.src.startsWith('blob:'));

      let hookData = [];
      if (window.__videoDownloaderHook) {
        hookData = window.__videoDownloaderHook.getAllData();
      }

      const result = videoList.map(v => {
        const ms = hookData.find(h => h.url === v.src);
        return {
          ...v,
          msId: ms ? ms.id : null,
          tracks: ms ? ms.tracks.map(t => ({
            id: t.id,
            mimeType: t.mimeType,
            segmentCount: t.segmentCount,
            totalSize: t.totalSize,
            type: detectType(t.mimeType)
          })) : [],
          hasHookData: !!ms && ms.tracks.some(t => t.segmentCount > 0)
        };
      });

      function detectType(mime) {
        if (!mime) return 'other';
        const m = mime.toLowerCase();
        if (m.includes('video')) return 'video';
        if (m.includes('audio')) return 'audio';
        return 'other';
      }

      return result;
    },
    world: 'MAIN'
  });

  return results[0]?.result || [];
}

// ============ 构建 UI ============
function buildUI(videos, tabId) {
  const contentDiv = document.getElementById('content');

  if (videos.length === 0) {
    contentDiv.innerHTML = `
      <div class="empty">
        <div>未检测到 blob 格式的视频</div>
        <div style="margin-top:8px; font-size:12px; color:#999;">
          请确认页面中有 &lt;video src="blob:..."&gt; 标签，<br>或尝试刷新页面后重新打开本面板。
        </div>
      </div>
      <div class="tip">
        💡 提示：某些网站在点击播放后才会创建 blob 视频。
      </div>
    `;
    return;
  }

  const hasMse = videos.some(v => v.hasHookData);

  let html = `<div class="subtitle">检测到 ${videos.length} 个 blob 视频</div>`;

  if (hasMse) {
    html += `<div class="warn">⚠️ 检测到 MSE 分片视频。若包含音视频分离轨道，下载后可能需要 ffmpeg 合并。</div>`;
  }

  html += `
    <div class="actions">
      <button id="downloadAll">📥 下载全部</button>
      <button id="refresh">🔄 刷新</button>
    </div>
  `;

  videos.forEach((video, vidx) => {
    const durationStr = video.duration > 0 ? formatTime(video.duration) : '未知时长';
    const resolutionStr = (video.width && video.height) ? `${video.width}×${video.height}` : '';
    const metaStr = [resolutionStr, durationStr].filter(Boolean).join(' · ');

    html += `<div class="video-card">`;
    html += `<div class="video-header">
      <div>
        <div class="video-title">视频 ${vidx + 1}</div>
        <div class="video-meta">${metaStr}</div>
      </div>
    </div>`;

    if (video.hasHookData && video.tracks.length > 0) {
      video.tracks.forEach(track => {
        const typeClass = track.type === 'video' ? 'badge-video' : track.type === 'audio' ? 'badge-audio' : 'badge-other';
        const typeLabel = track.type === 'video' ? 'VIDEO' : track.type === 'audio' ? 'AUDIO' : 'OTHER';
        const sizeStr = formatBytes(track.totalSize);
        const ext = track.type === 'audio' ? 'm4a' : 'mp4';
        const filename = `video_${vidx + 1}_${track.type}.${ext}`;

        html += `<div class="track-item">
          <div class="track-info">
            <div class="track-type">${escapeHtml(track.mimeType)}<span class="badge ${typeClass}">${typeLabel}</span></div>
            <div class="track-detail">${track.segmentCount} 个分片 · ${sizeStr}</div>
          </div>
          <button class="download-mse-btn small-btn"
            data-msid="${video.msId}"
            data-sbid="${track.id}"
            data-filename="${filename}">下载</button>
        </div>`;
      });

      // 同时提供直接 fetch blob 的备用选项
      html += `<div class="direct-download">
        <button class="download-direct-btn small-btn" data-src="${escapeHtml(video.src)}" data-filename="video_${vidx + 1}_direct_${Date.now()}.mp4" style="background:#fbbc04;color:#333;">备用：直接 fetch blob 下载</button>
      </div>`;
    } else {
      html += `<div class="track-item">
        <div class="track-info">
          <div class="track-type">直接下载（非 MSE）</div>
          <div class="track-detail" title="${escapeHtml(video.src)}">${escapeHtml(video.src).substring(0, 40)}…</div>
        </div>
        <button class="download-direct-btn small-btn" data-src="${escapeHtml(video.src)}" data-filename="video_${vidx + 1}_${Date.now()}.mp4">下载</button>
      </div>`;
    }

    html += `</div>`;
  });

  html += `
    <div class="tip">
      <b>💡 MSE 视频合并教程</b><br>
      若下载后得到 video.mp4 + audio.m4a，可用 ffmpeg 合并：<br>
      <code style="background:#f1f3f4;padding:2px 4px;border-radius:3px;">ffmpeg -i video.mp4 -i audio.m4a -c copy output.mp4</code>
    </div>
  `;

  contentDiv.innerHTML = html;

  // 绑定 MSE 下载按钮
  document.querySelectorAll('.download-mse-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const msId = e.target.dataset.msid;
      const sbId = e.target.dataset.sbid;
      const filename = e.target.dataset.filename;

      e.target.textContent = '合并中...';
      e.target.disabled = true;

      try {
        const result = await downloadMseTrack(tabId, msId, sbId, filename);
        if (result && result.success) {
          e.target.textContent = '✓ 完成';
          e.target.classList.add('success');
        } else {
          throw new Error((result && result.error) || '未知错误');
        }
      } catch (err) {
        e.target.textContent = '✗ 失败';
        e.target.classList.add('error');
        console.error('MSE 下载失败:', err);
      }
    });
  });

  // 绑定直接下载按钮
  document.querySelectorAll('.download-direct-btn').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      const src = e.target.dataset.src;
      const filename = e.target.dataset.filename;

      e.target.textContent = '下载中...';
      e.target.disabled = true;

      try {
        await downloadDirectBlob(tabId, src, filename);
        e.target.textContent = '✓ 完成';
        e.target.classList.add('success');
      } catch (err) {
        e.target.textContent = '✗ 失败';
        e.target.classList.add('error');
        console.error('直接下载失败:', err);
      }
    });
  });

  // 下载全部
  document.getElementById('downloadAll').addEventListener('click', async (e) => {
    const allBtn = e.target;
    allBtn.textContent = '正在下载...';
    allBtn.disabled = true;

    const mseBtns = Array.from(document.querySelectorAll('.download-mse-btn:not(:disabled)'));
    const directBtns = Array.from(document.querySelectorAll('.download-direct-btn:not(:disabled)'));

    // 优先下载 MSE tracks
    for (const btn of mseBtns) {
      btn.click();
      await sleep(800);
    }
    for (const btn of directBtns) {
      btn.click();
      await sleep(800);
    }

    allBtn.textContent = '📥 下载全部';
    allBtn.disabled = false;
  });

  // 刷新
  document.getElementById('refresh').addEventListener('click', () => {
    location.reload();
  });
}

// ============ 下载 MSE Track ============
async function downloadMseTrack(tabId, msId, sbId, filename) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: (msId, sbId, filename) => {
      if (window.__videoDownloaderHook) {
        return window.__videoDownloaderHook.downloadTrack(msId, sbId, filename);
      }
      return { success: false, error: 'Hook 未找到，请刷新页面' };
    },
    args: [msId, sbId, filename],
    world: 'MAIN'
  });
  return results[0]?.result;
}

// ============ 直接下载 Blob URL ============
async function downloadDirectBlob(tabId, src, filename) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (videoSrc, name) => {
      fetch(videoSrc)
        .then(response => {
          if (!response.ok) throw new Error('HTTP ' + response.status);
          return response.blob();
        })
        .then(blob => {
          if (blob.size === 0) throw new Error('视频数据为空');
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = name;
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          setTimeout(() => {
            if (a.parentNode) document.body.removeChild(a);
            URL.revokeObjectURL(url);
          }, 3000);
        })
        .catch(err => {
          console.error('[Blob Video Downloader] 直接下载失败:', err);
        });
    },
    args: [src, filename],
    world: 'MAIN'
  });
}

// ============ 工具函数 ============
function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}分${s}秒`;
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
