(() => {

  const api = (window).browser;
  const get =                        (id) => document.getElementById(id);
  const input = get                  ('address');
  const error = get('error');
  let currentUrl = '';
  let navigating = false;
  const act = async (action, address) => {
    error.textContent = '';
    try { await api.action(action, address); }
    catch (failure) {
      error.textContent = failure instanceof Error
        ? failure.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
        : 'Could not open this address.';
    }
  };
  for (const action of ['back', 'forward', 'reload']) get(action).onclick = () => void act(action);
  get                 ('navigation').onsubmit = event => {
    event.preventDefault();
    navigating = true;
    void act('open', input.value).finally(() => { navigating = false; });
  };
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
      event.preventDefault();
      input.focus();
      input.select();
    }
  });
  api.onState(state => {
    get('profile').textContent = state.name;
    get('runtime').textContent = state.runtime;
    get('chromium').textContent = 'Chromium ' + state.chromium;
    get('proxyMode').textContent = state.proxyMode === 'Direct' ? 'Direct connection' : state.proxyMode + ' proxy configured';
    if (state.url !== currentUrl && (document.activeElement !== input || navigating)) input.value = state.url;
    currentUrl = state.url;
    get                   ('back').disabled = !state.back;
    get                   ('forward').disabled = !state.forward;
    get                   ('reload').disabled = !state.url;
    get('progress').hidden = !state.loading;
  });
  input.focus();
})();
