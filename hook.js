(() => {
  if (window.__videoDownloaderHook) return;

  const hook = {
    mediaSources: new Map(), // msId -> { ms, url, sourceBuffers: Map(sbId -> { mimeType, buffers, totalSize }) }
    msCounter: 0,
    sbCounter: 0,

    install() {
      const self = this;
      const OriginalMediaSource = window.MediaSource;
      if (!OriginalMediaSource) return;

      function HookedMediaSource() {
        const ms = new OriginalMediaSource();
        const msId = 'ms_' + (++self.msCounter);
        const msData = {
          ms: ms,
          url: null,
          sourceBuffers: new Map(),
          readyState: 'closed'
        };
        self.mediaSources.set(msId, msData);

        // Hook addSourceBuffer
        const origAddSourceBuffer = ms.addSourceBuffer.bind(ms);
        ms.addSourceBuffer = function(mimeType) {
          const sb = origAddSourceBuffer(mimeType);
          const sbId = 'sb_' + (++self.sbCounter);
          const sbData = {
            mimeType: mimeType,
            buffers: [],
            totalSize: 0
          };
          msData.sourceBuffers.set(sbId, sbData);

          // Hook appendBuffer(ArrayBuffer)
          const origAppendBuffer = sb.appendBuffer.bind(sb);
          sb.appendBuffer = function(data) {
            try {
              const sbData = msData.sourceBuffers.get(sbId);
              if (sbData && data && data.byteLength > 0) {
                const copy = new Uint8Array(data.byteLength);
                copy.set(new Uint8Array(data));
                sbData.buffers.push(copy.buffer);
                sbData.totalSize += data.byteLength;
              }
            } catch (e) {}
            return origAppendBuffer(data);
          };

          // Hook appendBuffer with Uint8Array (some sites pass this)
          // Already handled since Uint8Array has byteLength and can be viewed as ArrayBuffer

          return sb;
        };

        // Track state
        ms.addEventListener('sourceopen', () => { msData.readyState = 'open'; });
        ms.addEventListener('sourceended', () => { msData.readyState = 'ended'; });
        ms.addEventListener('sourceclose', () => { msData.readyState = 'closed'; });

        return ms;
      }

      // Copy static properties
      HookedMediaSource.prototype = OriginalMediaSource.prototype;
      Object.setPrototypeOf(HookedMediaSource, OriginalMediaSource);
      HookedMediaSource.isTypeSupported = OriginalMediaSource.isTypeSupported.bind(OriginalMediaSource);
      if (OriginalMediaSource.supportsType) {
        HookedMediaSource.supportsType = OriginalMediaSource.supportsType.bind(OriginalMediaSource);
      }

      window.MediaSource = HookedMediaSource;

      // Hook URL.createObjectURL to capture blob URL for MediaSource
      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;

      URL.createObjectURL = function(obj) {
        const url = origCreateObjectURL(obj);
        try {
          if (obj instanceof OriginalMediaSource || (obj && typeof obj.addSourceBuffer === 'function')) {
            for (const [, data] of self.mediaSources) {
              if (data.ms === obj && !data.url) {
                data.url = url;
                break;
              }
            }
          }
        } catch (e) {}
        return url;
      };

      URL.revokeObjectURL = function(url) {
        return origRevokeObjectURL(url);
      };
    },

    getAllData() {
      const result = [];
      for (const [msId, data] of this.mediaSources) {
        const tracks = [];
        for (const [sbId, sbData] of data.sourceBuffers) {
          tracks.push({
            id: sbId,
            mimeType: sbData.mimeType,
            segmentCount: sbData.buffers.length,
            totalSize: sbData.totalSize
          });
        }
        result.push({
          id: msId,
          url: data.url,
          readyState: data.readyState,
          tracks: tracks
        });
      }
      return result;
    },

    getTrackData(msId, sbId) {
      const msData = this.mediaSources.get(msId);
      if (!msData) return null;
      return msData.sourceBuffers.get(sbId) || null;
    },

    downloadTrack(msId, sbId, filename) {
      const msData = this.mediaSources.get(msId);
      if (!msData) return { success: false, error: 'MediaSource not found' };
      const sbData = msData.sourceBuffers.get(sbId);
      if (!sbData) return { success: false, error: 'SourceBuffer not found' };
      if (sbData.buffers.length === 0) return { success: false, error: 'No data captured' };

      try {
        const totalSize = sbData.totalSize;
        const merged = new Uint8Array(totalSize);
        let offset = 0;
        for (const buf of sbData.buffers) {
          merged.set(new Uint8Array(buf), offset);
          offset += buf.byteLength;
        }

        const mimeType = sbData.mimeType || 'video/mp4';
        const blob = new Blob([merged], { type: mimeType });
        const blobUrl = URL.createObjectURL(blob);

        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();

        setTimeout(() => {
          if (a.parentNode) document.body.removeChild(a);
          URL.revokeObjectURL(blobUrl);
        }, 5000);

        return { success: true, filename, size: totalSize };
      } catch (err) {
        return { success: false, error: err.message };
      }
    },

    clearData() {
      for (const [, data] of this.mediaSources) {
        for (const [, sbData] of data.sourceBuffers) {
          sbData.buffers = [];
          sbData.totalSize = 0;
        }
      }
    }
  };

  hook.install();
  window.__videoDownloaderHook = hook;
  console.log('[Blob Video Downloader] Hook installed');
})();
