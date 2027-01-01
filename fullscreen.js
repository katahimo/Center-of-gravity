// The button for the full screen, <button id="fullscreen" type="button" hidden></button>, the same as in weight-ranking.
// It stays hidden where the browser cannot do it (iPhone).
{
  const ICONS = { enter: 'M15 3h6v6M21 3l-7 7M9 21H3v-6M3 21l7-7', leave: 'M4 14h6v6M3 21l7-7M20 10h-6V4M14 10l7-7' };
  const button = document.getElementById('fullscreen');
  const draw = () => {
    const on = Boolean(document.fullscreenElement);
    button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${on ? ICONS.leave : ICONS.enter}" /></svg><span>${on ? 'もどす' : 'ぜんがめん'}</span>`;
    button.setAttribute('aria-label', on ? '全画面をもどす' : '全画面にする');
  };
  button.addEventListener('click', () => {
    const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    change.catch(() => {}); // refused by the browser: the page stays as it is
  });
  document.addEventListener('fullscreenchange', draw);
  draw();
  button.hidden = !document.fullscreenEnabled;
}
