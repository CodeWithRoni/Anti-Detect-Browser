<script setup>
import { computed, onMounted, reactive, ref } from 'vue';

const api = window.profiles;
const platforms = ['Windows', 'macOS'];
const proxies = ['Direct', 'HTTP', 'HTTPS', 'SOCKS4', 'SOCKS5'];
const views = ['All profiles', 'Favorites', 'Running', 'Recycle Bin'];
const theme = ref(localStorage.getItem('dashboard-theme') === 'dark' ? 'dark' : 'light');
document.documentElement.dataset.theme = theme.value;
function toggleTheme() {
  theme.value = theme.value === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme.value;
  localStorage.setItem('dashboard-theme', theme.value);
}
const rows = ref([]);
const selected = ref('');
const checked = ref([]);
const view = ref(views[0]);
const navigation = ref('Profiles');
const filters = reactive({ search: '', group: '', tag: '', platform: '', proxy: '' });
const notice = ref('');
const editor = ref(null);
const batchEditor = ref(null);
const step = ref(0);
const editorError = ref('');
const batchError = ref('');
const busy = ref(false);
const batch = reactive({ action: '', value: '' });
const draft = reactive({});
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });

const options = values => [...new Set(values.filter(Boolean))].sort();
const groups = computed(() => options(rows.value.map(row => row.group)));
const tags = computed(() => options(rows.value.flatMap(row => row.tags ?? [])));
const running = computed(() => rows.value.filter(row => row.running).length);
const visible = computed(() => rows.value.filter(row =>
  (Boolean(row.deletedAt) === (view.value === 'Recycle Bin'))
  && (!filters.group || row.group === filters.group)
  && (!filters.tag || row.tags?.includes(filters.tag))
  && (!filters.platform || row.platform === filters.platform)
  && (navigation.value !== 'Proxies' || !filters.proxy || row.proxy === filters.proxy)
  && (view.value !== 'Favorites' || row.favorite)
  && (view.value !== 'Running' || row.running)
  && [row.name, row.group, ...(row.tags ?? [])].join(' ').toLowerCase().includes(filters.search.trim().toLowerCase())));
const current = computed(() => visible.value.find(row => row.id === selected.value));
const visibleSelected = computed(() => visible.value.filter(row => checked.value.includes(row.id)).length);
const allSelected = computed(() => visible.value.length > 0 && visibleSelected.value === visible.value.length);
const canLaunch = row => platforms.includes(row.platform) && row.platform === row.runtime;
const status = row => row.deletedAt ? 'In Recycle Bin' : row.running ? 'Running'
  : canLaunch(row) ? 'Ready' : platforms.includes(row.platform) ? 'Requires ' + row.platform : 'Select Windows or macOS';
const message = error => String(error?.message ?? error).replace(/^Error invoking remote method '[^']+': Error: /, '');

async function refresh() {
  rows.value = await api.list();
  const ids = new Set(rows.value.map(row => row.id));
  checked.value = checked.value.filter(id => ids.has(id));
  if (filters.group && !groups.value.includes(filters.group)) filters.group = '';
  if (filters.tag && !tags.value.includes(filters.tag)) filters.tag = '';
}
async function run(action) {
  notice.value = '';
  try { await action(); }
  catch (error) { notice.value = message(error); }
}
onMounted(() => {
  api.onChange(() => void run(refresh));
  void run(refresh);
});

function selectVisible(event) {
  const ids = new Set(visible.value.map(row => row.id));
  checked.value = event.target.checked
    ? [...new Set([...checked.value, ...ids])]
    : checked.value.filter(id => !ids.has(id));
}
function openEditor(row) {
  Object.assign(draft, {
    id: row?.id ?? '', name: row?.name ?? '', group: row?.group ?? '', platform: row?.platform ?? 'Windows',
    tags: (row?.tags ?? []).join(', '), notes: row?.notes ?? '', startUrl: row?.startUrl ?? '',
    proxy: row?.proxy ?? 'Direct', host: row?.host ?? '', port: row?.port ?? '', username: '', password: '',
    authenticated: Boolean(row?.authenticated), keepCredentials: Boolean(row?.authenticated),
  });
  step.value = 0;
  editorError.value = '';
  editor.value.showModal();
}
function pasteProxy(event) {
  const text = event.clipboardData?.getData('text');
  if (!text?.includes(':')) return;
  event.preventDefault();
  const parsed = api.parseProxyPaste(text);
  editorError.value = parsed ? '' : 'Use username:password:host:port.';
  if (parsed) Object.assign(draft, parsed);
}
async function submitProfile() {
  if (busy.value) return;
  editorError.value = '';
  if (step.value === 0 && !draft.name.trim()) {
    editorError.value = 'Enter a profile name.';
    return;
  }
  if (step.value < 2) { step.value++; return; }
  busy.value = true;
  try {
    await api.save({ ...draft });
    editor.value.close();
  } catch (error) {
    editorError.value = message(error);
    if (/proxy|host and port|credential store/i.test(editorError.value)) step.value = 1;
  } finally { busy.value = false; }
}
function openBatch(action) {
  Object.assign(batch, { action, value: '', platform: navigator.platform.startsWith('Mac') ? 'macOS' : 'Windows' });
  batchError.value = '';
  batchEditor.value.showModal();
}
async function submitBatch() {
  if (busy.value) return;
  busy.value = true;
  batchError.value = '';
  try {
    await api.manage({ ...batch, ids: [...checked.value] });
    checked.value = [];
    batchEditor.value.close();
  } catch (error) { batchError.value = message(error); }
  finally { busy.value = false; }
}
function manage(row, action) { return run(() => api.manage({ ids: [row.id], action })); }
</script>

<template>
  <div class="layout">
    <aside>
      <div class="brand"><span class="brand-mark" aria-hidden="true"></span><span>Anti-Detect<br>Browser</span></div>
      <nav aria-label="Workspace">
        <button v-for="item in ['Profiles', 'Groups', 'Proxies']" :key="item" :class="{ selected: navigation === item }"
          :aria-pressed="navigation === item" @click="navigation = item">{{ item }}</button>
      </nav>
      <div class="workspace"><button @click="toggleTheme">{{ theme === 'dark' ? 'Light mode' : 'Dark mode' }}</button></div>
    </aside>
    <main>
      <header>
        <div><h1>Browser profiles</h1><p>Manage profiles and isolated browsing sessions.</p></div>
        <div class="actions"><button @click="openBatch('create-many')">Bulk create</button><button class="primary" @click="openEditor()">+ New profile</button></div>
      </header>
      <div class="count">{{ rows.filter(row => !row.deletedAt).length }} profiles / {{ running }} running</div>
      <div class="work">
        <section>
          <div class="viewbar" aria-label="Profile views">
            <button v-for="item in views" :key="item" :aria-pressed="view === item"
              :class="{ selected: view === item }" @click="view = item; checked = []">{{ item }}</button>
          </div>
          <div class="toolbar">
            <input v-model="filters.search" placeholder="Search profiles" aria-label="Search profiles">
            <select v-model="filters.group" aria-label="Group"><option value="">All groups</option><option v-for="item in groups" :key="item">{{ item }}</option></select>
            <select v-model="filters.tag" aria-label="Tag"><option value="">All tags</option><option v-for="item in tags" :key="item">{{ item }}</option></select>
            <select v-model="filters.platform" aria-label="Profile OS"><option value="">All platforms</option><option v-for="item in platforms" :key="item">{{ item }}</option></select>
            <select v-if="navigation === 'Proxies'" v-model="filters.proxy" aria-label="Proxy"><option value="">All proxies</option><option v-for="item in proxies" :key="item">{{ item }}</option></select>
          </div>
          <div v-if="checked.length" class="actions batch">
            <strong>{{ checked.length }} selected</strong>
            <template v-if="view !== 'Recycle Bin'"><button @click="openBatch('group')">Move to group</button><button @click="openBatch('tags')">Add tags</button></template>
            <button @click="checked = []">Clear selection</button>
          </div>
          <div class="panel table">
            <table>
              <thead><tr><th><input type="checkbox" aria-label="Select visible profiles" :checked="allSelected"
                :indeterminate.prop="visibleSelected > 0 && !allSelected" :disabled="!visible.length" @change="selectVisible"></th>
                <th>Profile</th><th>Profile OS</th><th>Proxy</th><th>Status</th><th>Last opened</th><th>Actions</th></tr></thead>
              <tbody>
                <tr v-for="row in visible" :key="row.id" :class="{ selected: selected === row.id }" tabindex="0" @click="selected = row.id" @keydown.enter.self="selected = row.id">
                  <td><input v-model="checked" type="checkbox" :value="row.id" :aria-label="'Select ' + row.name" @click.stop></td>
                  <td>{{ row.name }}<div class="tagline">{{ [row.group || 'Ungrouped', ...(row.tags ?? [])].join(' / ') }}</div></td>
                  <td>{{ row.platform }}</td><td>{{ row.proxy }}</td>
                  <td><span class="status" :class="{ running: row.running, ready: canLaunch(row) && !row.running && !row.deletedAt }">{{ status(row) }}</span></td>
                  <td>{{ row.lastOpened ? dateTime.format(new Date(row.lastOpened)) : 'Never' }}</td>
                  <td><div class="row-actions" @click.stop>
                    <button v-if="canLaunch(row) && !row.deletedAt" class="primary" @click="run(() => api.launch(row.id))">{{ row.running ? 'Open' : 'Launch' }}</button>
                    <button v-if="row.deletedAt" @click="manage(row, 'restore')">Restore</button><details v-else><summary :aria-label="'More actions for ' + row.name">More</summary>
                      <button :disabled="row.running" @click="openEditor(row)">Edit</button>
                      <button @click="manage(row, 'favorite')">{{ row.favorite ? 'Unfavorite' : 'Favorite' }}</button>
                      <button @click="manage(row, 'duplicate')">Duplicate</button><button :disabled="row.running" @click="manage(row, 'trash')">Move to Recycle Bin</button>
                      <button v-if="row.running" @click="run(() => api.stop(row.id))">Stop</button>
                    </details>
                  </div></td>
                </tr>
              </tbody>
            </table>
            <div v-if="!visible.length" class="empty">{{ rows.length ? 'No profiles match these filters.' : 'No profiles yet. Create a profile to start.' }}</div>
          </div>
          <p class="error" role="status">{{ notice }}</p>
        </section>
        <section class="panel" aria-label="Selected profile">
          <h2>{{ current?.name ?? 'Profile details' }}</h2>
          <template v-if="current">
            <dl><dt>Profile OS</dt><dd>{{ current.platform }}</dd>
              <dt>Runtime</dt><dd>{{ current.runtime }}</dd>
              <dt>Group</dt><dd>{{ current.group || 'Ungrouped' }}</dd>
              <dt>Proxy</dt><dd>{{ current.proxy }}</dd>
              <dt>Session</dt><dd>{{ status(current) }}</dd></dl>
            <p v-if="platforms.includes(current.platform) && !canLaunch(current)" class="muted">Local sessions run on {{ current.runtime }}. Native testing requires {{ current.platform }}.</p>
            <p v-if="current.notes" class="muted">{{ current.notes }}</p>
            <footer v-if="!current.deletedAt" class="actions">
              <button v-if="canLaunch(current) && !current.deletedAt" class="primary" @click="run(() => api.launch(current.id))">{{ current.running ? 'Open session' : 'Launch' }}</button>
              <button v-if="current.running" @click="run(() => api.stop(current.id))">Stop</button>
              <button :disabled="current.running" @click="openEditor(current)">Edit</button>
            </footer>
          </template>
          <p v-else class="muted">Select a profile to view its settings.</p>
        </section>
      </div>
    </main>
  </div>

  <dialog ref="editor" class="editor-dialog">
    <form @submit.prevent="submitProfile">
      <h2>{{ draft.id ? 'Edit profile' : 'New profile' }}</h2>
      <p class="section-note">{{ ['1 of 3 / Profile', '2 of 3 / Connection', '3 of 3 / Browser'][step] }}</p>
      <section v-if="step === 0" class="step">
        <label>Profile name<input v-model="draft.name" maxlength="120" required autofocus></label>
        <div class="pair"><label>Group<input v-model="draft.group" maxlength="120"></label>
          <label>Profile OS<select v-model="draft.platform"><option v-for="item in platforms" :key="item">{{ item }}</option></select></label></div>
        <label>Tags<input v-model="draft.tags" placeholder="QA, Research"></label>
        <label>Notes<textarea v-model="draft.notes" maxlength="400" rows="2"></textarea></label>
      </section>
      <section v-else-if="step === 1" class="step">
        <label>Proxy type<select v-model="draft.proxy"><option v-for="item in proxies" :key="item">{{ item }}</option></select></label>
        <template v-if="draft.proxy !== 'Direct'">
          <div class="pair"><label>Username<input v-model="draft.username" autocomplete="off" @paste="pasteProxy"></label>
            <label>Password<input v-model="draft.password" type="password" autocomplete="new-password"></label></div>
          <div class="pair"><label>Host<input v-model="draft.host" required></label><label>Port<input v-model="draft.port" inputmode="numeric" required></label></div>
          <label v-if="draft.authenticated"><span><input v-model="draft.keepCredentials" type="checkbox"> Keep saved login</span></label>
        </template>
      </section>
      <section v-else class="step">
        <label>Startup URL<input v-model="draft.startUrl" placeholder="https://example.com"></label>
        <p class="section-note">Profile OS: {{ draft.platform }}. Native testing depends on the actual browser runtime.</p>
      </section>
      <p class="error" role="alert">{{ editorError }}</p>
      <footer class="actions">
        <button v-if="step > 0" type="button" :disabled="busy" @click="step--; editorError = ''">Back</button>
        <button class="primary" :disabled="busy">{{ step < 2 ? 'Next' : 'Save profile' }}</button>
        <button type="button" :disabled="busy" @click="editor.close()">Cancel</button>
      </footer>
    </form>
  </dialog>

  <dialog ref="batchEditor">
    <form @submit.prevent="submitBatch">
      <h2>{{ batch.action === 'create-many' ? 'Bulk create' : batch.action === 'group' ? 'Move to group' : 'Add tags' }}</h2>
      <template v-if="batch.action === 'create-many'"><label>Profile OS<select v-model="batch.platform"><option v-for="item in platforms" :key="item">{{ item }}</option></select></label><label>One profile name per line<textarea v-model="batch.value" rows="8" maxlength="60500" required></textarea></label></template>
      <label v-else>{{ batch.action === 'group' ? 'Group name (blank to ungroup)' : 'Tags, separated by commas' }}
        <input v-model="batch.value" maxlength="860" autofocus></label>
      <p class="error" role="alert">{{ batchError }}</p>
      <footer class="actions"><button class="primary" :disabled="busy">Apply</button>
        <button type="button" :disabled="busy" @click="batchEditor.close()">Cancel</button></footer>
    </form>
  </dialog>
</template>
