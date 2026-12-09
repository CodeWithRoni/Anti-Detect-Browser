(() => {
  type Row = import('./profile').Profile & { running: boolean; authenticated: boolean; runtime: string };
  type API = {
    manage(input: { ids: string[]; action: string; value?: string }): Promise<void>;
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
  let view = 'all';
  let step = 0;
  const checked = new Set<string>();
  const tagFilter = get<HTMLSelectElement>('tagsFilter');
  const pageSelect = get<HTMLInputElement>('selectPage');
  const batchEditor = get<HTMLDialogElement>('batchEditor');
  let batchAction = 'group';
  const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });

  function button(label: string, handler: () => unknown, disabled = false) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.disabled = disabled;
    element.onclick = async event => {
      event.stopPropagation();
      get('notice').textContent = '';
      try { await handler(); }
      catch (error) { get('notice').textContent = message(error); }
    };
    return element;
  }

  function openBatch(action: string) {
    batchAction = action;
    get('batchTitle').textContent = action === 'group' ? 'Move to group' : 'Add tags';
    get('batchLabel').textContent = action === 'group' ? 'Group name (blank to ungroup)' : 'Tags, separated by commas';
    get<HTMLInputElement>('batchValue').value = '';
    get('batchError').textContent = '';
    batchEditor.showModal();
    get('batchValue').focus();
  }
  get('batchGroup').onclick = () => openBatch('group');
  get('batchTags').onclick = () => openBatch('tags');
  get('batchCancel').onclick = () => batchEditor.close();
  get('clearSelection').onclick = () => { checked.clear(); render(); };
  get<HTMLFormElement>('batchForm').onsubmit = async event => {
    event.preventDefault();
    try {
      await api.manage({ ids: [...checked], action: batchAction, value: get<HTMLInputElement>('batchValue').value });
      checked.clear();
      batchEditor.close();
      render();
    } catch (error) { get('batchError').textContent = message(error); }
  };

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
    for (const id of checked) if (!rows.some(row => row.id === id)) checked.delete(id);
    options(tagFilter, [...new Set(rows.flatMap(row => row.tags ?? []))].sort(), 'All tags');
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
      && (!tagFilter.value || row.tags?.includes(tagFilter.value))
      && (view !== 'favorites' || row.favorite)
      && (view !== 'running' || row.running)
      && ([row.name, row.group, ...(row.tags ?? [])].join(' ')).toLowerCase().includes(search.value.trim().toLowerCase()));
    get('count').textContent = rows.length + ' profiles / ' + rows.filter(row => row.running).length + ' running';
    for (const tab of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
      const current = tab.dataset.view === view;
      tab.classList.toggle('selected', current);
      tab.setAttribute('aria-pressed', String(current));
      tab.onclick = () => { view = tab.dataset.view ?? 'all'; checked.clear(); render(); };
    }
    const visibleChecked = shown.filter(row => checked.has(row.id)).length;
    pageSelect.disabled = shown.length === 0;
    pageSelect.checked = shown.length > 0 && visibleChecked === shown.length;
    pageSelect.indeterminate = visibleChecked > 0 && !pageSelect.checked;
    pageSelect.onchange = () => {
      for (const row of shown) if (pageSelect.checked) checked.add(row.id); else checked.delete(row.id);
      render();
    };
    get('batch').hidden = checked.size === 0;
    get('batchCount').textContent = checked.size + ' selected';
    get('empty').hidden = shown.length > 0;
    get('empty').textContent = rows.length ? 'No profiles match these filters.' : 'No profiles yet. Create a profile to start.';
    get('rows').replaceChildren(...shown.map(row => {
      const tr = document.createElement('tr');
      tr.classList.toggle('selected', row.id === selected);
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = checked.has(row.id);
      checkbox.setAttribute('aria-label', 'Select ' + row.name);
      checkbox.onclick = event => event.stopPropagation();
      checkbox.onchange = () => { if (checkbox.checked) checked.add(row.id); else checked.delete(row.id); render(); };
      tr.insertCell().append(checkbox);
      const name = tr.insertCell();
      name.textContent = row.name;
      const metadata = document.createElement('div');
      metadata.className = 'tagline';
      metadata.textContent = [row.group || 'Ungrouped', ...(row.tags ?? [])].join(' / ');
      name.append(metadata);
      for (const value of [row.platform, row.proxy]) tr.insertCell().textContent = value;
      const badge = document.createElement('span');
      badge.className = 'status ' + (row.running ? 'running' : mobile(row) ? '' : 'ready');
      badge.textContent = status(row);
      tr.insertCell().append(badge);
      tr.insertCell().textContent = row.lastOpened ? dateTime.format(new Date(row.lastOpened)) : 'Never';
      const actions = document.createElement('div');
      actions.className = 'row-actions';
      if (!mobile(row)) {
        const launch = button(row.running ? 'Open' : 'Launch', () => api.launch(row.id));
        launch.className = 'primary';
        actions.append(launch);
      }
      const menu = document.createElement('details');
      menu.onclick = event => event.stopPropagation();
      const more = document.createElement('summary');
      more.textContent = 'More';
      more.setAttribute('aria-label', 'More actions for ' + row.name);
      menu.append(more, button('Edit', () => openEditor(row), row.running),
        button(row.favorite ? 'Unfavorite' : 'Favorite', () => api.manage({ ids: [row.id], action: 'favorite' })),
        button('Duplicate', () => api.manage({ ids: [row.id], action: 'duplicate' })));
      if (row.running) menu.append(button('Stop', () => api.stop(row.id)));
      actions.append(menu);
      tr.insertCell().append(actions);
      tr.tabIndex = 0;
      tr.onclick = () => { selected = row.id; render(); };
      tr.onkeydown = event => { if (event.target === tr && event.key === 'Enter') tr.click(); };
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
    for (const [label, value] of Object.entries({ 'Profile OS': row.platform, Runtime: mobile(row) ? 'Requires setup' : row.runtime, Group: row.group || 'Ungrouped', Proxy: row.proxy, Session: status(row) })) {
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = value;
      details.append(term, description);
    }
    detail.append(details);
    if (!mobile(row) && row.platform !== row.runtime) {
      const note = document.createElement('p');
      note.className = 'muted';
      note.textContent = 'Local sessions run on ' + row.runtime + '. Native ' + row.platform + ' testing requires that platform.';
      detail.append(note);
    }
    const actions = document.createElement('footer');
    actions.className = 'actions';
    detail.append(actions);
    const action = (label: string, handler: () => unknown, disabled = false) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.disabled = disabled;
      if (label === 'Launch' || label === 'Open session') button.className = 'primary';
      button.onclick = async () => {
        get('notice').textContent = '';
        try { await handler(); }
        catch (error) { get('notice').textContent = message(error); }
      };
      actions.append(button);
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
  function renderStep() {
    get('stepTitle').textContent = ['1 of 3 / Profile', '2 of 3 / Connection', '3 of 3 / Browser'][step];
    for (const panel of document.querySelectorAll<HTMLElement>('[data-step]')) panel.hidden = Number(panel.dataset.step) !== step;
    get('stepBack').hidden = step === 0;
    get('stepNext').hidden = step === 2;
    get('saveProfile').hidden = step !== 2;
    get('editorRuntime').textContent = 'Profile OS: ' + choice('platform').value
      + '. Native testing depends on the actual browser runtime.';
  }
  get('stepBack').onclick = () => { step--; renderStep(); };
  get('stepNext').onclick = () => {
    if (step === 0) { field('name').value = field('name').value.trim(); if (!field('name').reportValidity()) return; }
    get('formError').textContent = '';
    step++;
    renderStep();
  };

  function openEditor(row?: Row) {
    form.reset();
    editing = row?.id ?? '';
    step = 0;
    get('editorTitle').textContent = row ? 'Edit profile' : 'New profile';
    get('formError').textContent = '';
    for (const key of ['name', 'group', 'host', 'port', 'notes', 'startUrl'] as const) field(key).value = row?.[key] ?? '';
    field('tags').value = (row?.tags ?? []).join(', ');
    choice('platform').value = row?.platform ?? 'Windows';
    choice('proxy').value = row?.proxy ?? 'Direct';
    field('keepCredentials').checked = Boolean(row?.authenticated);
    get('keepLabel').style.display = row?.authenticated ? 'block' : 'none';
    get('keepLabel').hidden = !row?.authenticated;
    updateProxyFields();
    renderStep();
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
    if (step !== 2) { get('stepNext').click(); return; }
    try {
      const values = Object.fromEntries(new FormData(form));
      await api.save({ ...values, id: editing, keepCredentials: field('keepCredentials').checked });
      editor.close();
    } catch (error) {
      const problem = message(error);
      if (/proxy|host and port|credential store/i.test(problem)) { step = 1; renderStep(); }
      get('formError').textContent = problem;
    }
  };
  get('create').onclick = () => openEditor();
  get('cancel').onclick = () => editor.close();
  for (const control of [groups, platforms, proxies, search, tagFilter]) control.oninput = render;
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



