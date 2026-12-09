(() => {
  type Row = import('./profile').Profile & { running: boolean; authenticated: boolean };
  type API = {
    list(): Promise<Row[]>;
    save(input: Record<string, unknown>): Promise<void>;
    launch(id: string): Promise<void>;
    stop(id: string): Promise<void>;
    parseProxyPaste: typeof import('./profile').parseProxyPaste;
    onChange(callback: () => void): void;
  };
  const api = (window as unknown as { profiles: API }).profiles;
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const form = get<HTMLFormElement>('form');
  const editor = get<HTMLDialogElement>('editor');
  const groups = get<HTMLSelectElement>('groups');
  const platforms = get<HTMLSelectElement>('platforms');
  const proxies = get<HTMLSelectElement>('proxies');
  const search = get<HTMLInputElement>('search');
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  const choice = (name: string) => form.elements.namedItem(name) as HTMLSelectElement;
  const osList = ['Windows', 'macOS', 'Linux', 'iOS', 'Android'];
  const proxyList = ['Direct', 'HTTP', 'HTTPS', 'SOCKS4', 'SOCKS5'];
  let rows: Row[] = [];
  let selected = '';
  let editing = '';

  function options(select: HTMLSelectElement, values: string[], placeholder?: string) {
    const previous = select.value;
    select.replaceChildren(...(placeholder ? [new Option(placeholder, '')] : []),
      ...values.map(value => new Option(value, value)));
    if (Array.from(select.options).some(item => item.value === previous)) select.value = previous;
  }
  options(platforms, osList, 'All platforms');
  options(proxies, proxyList, 'All proxies');
  options(choice('platform'), osList);
  options(choice('proxy'), proxyList);

  function message(error: unknown) {
    return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(error);
  }
  async function refresh() {
    rows = await api.list();
    options(groups, [...new Set(rows.map(row => row.group).filter(Boolean))].sort(), 'All groups');
    render();
  }
  function mobile(row: Row) { return row.platform === 'iOS' || row.platform === 'Android'; }
  function status(row: Row) {
    if (row.running) return 'Running';
    if (row.platform === 'iOS') return 'Cloud setup required';
    if (row.platform === 'Android') return 'Mobile runtime required';
    return 'Ready';
  }
  function render() {
    const shown = rows.filter(row => (!groups.value || row.group === groups.value)
      && (!platforms.value || row.platform === platforms.value)
      && (!proxies.value || row.proxy === proxies.value)
      && (row.name + ' ' + row.group).toLowerCase().includes(search.value.trim().toLowerCase()));
    get('count').textContent = rows.length + ' profiles � ' + rows.filter(row => row.running).length + ' running';
    get('empty').hidden = shown.length > 0;
    get('empty').textContent = rows.length ? 'No profiles match these filters.' : 'No profiles yet. Create a profile to start.';
    get('rows').replaceChildren(...shown.map(row => {
      const tr = document.createElement('tr');
      tr.classList.toggle('selected', row.id === selected);
      for (const value of [row.name, row.platform, row.proxy, status(row)]) tr.insertCell().textContent = value;
      tr.tabIndex = 0;
      tr.onclick = () => { selected = row.id; render(); };
      tr.onkeydown = event => { if (event.key === 'Enter') tr.click(); };
      return tr;
    }));
    const detail = get('detail');
    detail.replaceChildren();
    const row = shown.find(item => item.id === selected);
    const heading = document.createElement('h2');
    heading.textContent = row?.name ?? 'Profile details';
    detail.append(heading);
    if (!row) {
      detail.append('Select a profile to view its settings.');
      return;
    }
    const details = document.createElement('dl');
    for (const [label, value] of Object.entries({ Platform: row.platform, Group: row.group || 'Ungrouped', Proxy: row.proxy, Session: status(row) })) {
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = value;
      details.append(term, description);
    }
    detail.append(details);
    const action = (label: string, handler: () => unknown, disabled = false) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.disabled = disabled;
      button.style.margin = '0 7px 7px 0';
      button.onclick = async () => {
        get('notice').textContent = '';
        try { await handler(); }
        catch (error) { get('notice').textContent = message(error); }
      };
      detail.append(button);
    };
    if (!mobile(row)) action(row.running ? 'Open session' : 'Launch', () => api.launch(row.id));
    if (row.running) action('Stop', () => api.stop(row.id));
    action('Edit', () => openEditor(row), row.running);
  }
  function updateProxyFields() {
    const disabled = choice('proxy').value === 'Direct';
    get<HTMLFieldSetElement>('proxyFields').disabled = disabled;
    get('proxyFields').hidden = disabled;
  }
  function openEditor(row?: Row) {
    form.reset();
    editing = row?.id ?? '';
    get('editorTitle').textContent = row ? 'Edit profile' : 'New profile';
    get('formError').textContent = '';
    for (const key of ['name', 'group', 'host', 'port'] as const) field(key).value = row?.[key] ?? '';
    choice('platform').value = row?.platform ?? 'Windows';
    choice('proxy').value = row?.proxy ?? 'Direct';
    field('keepCredentials').checked = Boolean(row?.authenticated);
    get('keepLabel').style.display = row?.authenticated ? 'block' : 'none';
    get('keepLabel').hidden = !row?.authenticated;
    updateProxyFields();
    editor.showModal();
  }
  choice('proxy').onchange = updateProxyFields;
  field('username').onpaste = event => {
    const raw = event.clipboardData?.getData('text');
    if (!raw?.includes(':')) return;
    event.preventDefault();
    const parsed = api.parseProxyPaste(raw);
    get('formError').textContent = parsed ? '' : 'Use username:password:host:port.';
    if (!parsed) return;
    for (const [key, value] of Object.entries(parsed)) field(key).value = value;
  };
  form.onsubmit = async event => {
    event.preventDefault();
    try {
      const values = Object.fromEntries(new FormData(form));
      await api.save({ ...values, id: editing, keepCredentials: field('keepCredentials').checked });
      editor.close();
    } catch (error) { get('formError').textContent = message(error); }
  };
  get('create').onclick = () => openEditor();
  get('cancel').onclick = () => editor.close();
  for (const control of [groups, platforms, proxies, search]) control.oninput = render;
  const navigation = ['profilesNav', 'groupsNav', 'proxiesNav'];
  for (const id of navigation) get(id).onclick = () => {
    for (const item of navigation) get(item).classList.toggle('selected', item === id);
    proxies.hidden = id !== 'proxiesNav';
    if (proxies.hidden) proxies.value = '';
    if (id === 'groupsNav') groups.focus();
    if (id === 'proxiesNav') proxies.focus();
    render();
  };
  api.onChange(() => void refresh());
  void refresh();
})();
