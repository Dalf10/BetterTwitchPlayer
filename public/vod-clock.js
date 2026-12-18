// Twitch reads currentTime in the page world, isolated from extension properties.
document.addEventListener('timeupdate', event => {
  const video = event.target;
  if (!(video instanceof HTMLVideoElement) || !video.hasAttribute('data-btp-suppressed') ||
      !video.hasAttribute('data-btp-vod-time') || Object.hasOwn(video, 'currentTime')) return;

  const native = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  if (!native || !Object.isExtensible(video)) return;
  const getTime = () => Number(video.getAttribute('data-btp-vod-time'));
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: getTime,
    set: native.set,
  });
  video.addEventListener('btp-restore-time', () => {
    if (Object.getOwnPropertyDescriptor(video, 'currentTime')?.get === getTime) {
      delete video.currentTime;
    }
  }, { once: true });
}, true);
