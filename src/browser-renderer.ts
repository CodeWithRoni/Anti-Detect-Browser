(() => {
  type State = {name: string; runtime: string; url: string; loading: boolean; back: boolean; forward: boolean};
  type API = {action(action: string, address?: string): Promise<void>; onState(callback: (state: State) => void): void};
  const api = (window as unknown as { browser: API }).browser;
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const input = get<HTMLInputElement>('address');
  const error = get('error');
  let currentUrl = '';
  let navigating = false;
  const act = async (action: string, address?: string) => {
    error.textContent = '';
    try { await api.action(action, address); }
    catch (failure) {
      error.textContent = failure instanceof Error
        ? failure.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
        : 'Could not open this address.';
    }
  };
  for (const action of ['back', 'forward', 'reload']) get(action).onclick = () => void act(action);
  get<HTMLFormElement>('navigation').onsubmit = event => {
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
    get('runtime').textContent = 'Running on ' + state.runtime;
    if (state.url !== currentUrl && (document.activeElement !== input || navigating)) input.value = state.url;
    currentUrl = state.url;
    get<HTMLButtonElement>('back').disabled = !state.back;
    get<HTMLButtonElement>('forward').disabled = !state.forward;
    get<HTMLButtonElement>('reload').disabled = !state.url;
    get('progress').hidden = !state.loading;
  });
  input.focus();
})();
