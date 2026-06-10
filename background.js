chrome.runtime.onInstalled.addListener(() => {
  chrome.scripting.registerContentScripts([
    {
      id: 'video-downloader-hook',
      matches: ['<all_urls>'],
      js: ['hook.js'],
      runAt: 'document_start',
      world: 'MAIN',
      allFrames: false
    }
  ]).then(() => {
    console.log('[Video Downloader] Hook registered');
  }).catch(err => {
    console.log('[Video Downloader] Hook registration failed (maybe already exists):', err.message);
  });
});
